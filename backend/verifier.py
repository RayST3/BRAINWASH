"""Headless browser visual verifier: ensures every beat in a generated reel renders visible, animated frames."""

import asyncio
import base64
import http.server
import json
import logging
import os
import shutil
import socket
import socketserver
import subprocess
import tempfile
import threading
from pathlib import Path

from . import tools

logger = logging.getLogger(__name__)

_verify_semaphore = asyncio.Semaphore(2)

BROWSER_CANDIDATES = [
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
]


def find_browser() -> str | None:
    custom = (os.environ.get("SAVANT_BROWSER_PATH") or "").strip()
    if custom and Path(custom).is_file():
        return custom
    for name in ("google-chrome", "chromium", "chromium-browser", "chrome", "msedge"):
        found = shutil.which(name)
        if found:
            return found
    for candidate in BROWSER_CANDIDATES:
        if Path(candidate).is_file():
            return candidate
    return None


def _skip_enabled() -> bool:
    return os.environ.get("SAVANT_SKIP_VISUAL_VERIFY", "").strip().lower() in {"1", "true", "yes", "on"}


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def analyze_beat_frames(frames: list[bytes]) -> tuple[int, int]:
    """Return (min_visible_pixels, max_motion_pixels) in the safe center zone across sampled PNG frames."""
    import numpy as np
    import pymupdf

    crops = []
    for png in frames:
        pix = pymupdf.Pixmap(png)
        arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)[:, :, :3]
        y0, y1 = int(pix.height * 0.15), int(pix.height * 0.78)
        x0, x1 = int(pix.width * 0.06), int(pix.width * 0.86)
        crops.append(arr[y0:y1, x0:x1].astype(np.int16))

    bg = np.median(crops[1].reshape(-1, 3), axis=0) if len(crops) > 1 else np.median(crops[0].reshape(-1, 3), axis=0)
    vis_counts = [int(np.sum(np.max(np.abs(crop - bg), axis=2) > 20)) for crop in crops[1:]]
    if not vis_counts:
        vis_counts = [int(np.sum(np.max(np.abs(crops[0] - bg), axis=2) > 20))]

    motion = 0
    for i in range(len(crops)):
        for j in range(i + 1, len(crops)):
            diff = int(np.sum(np.max(np.abs(crops[i] - crops[j]), axis=2) > 15))
            if diff > motion:
                motion = diff
    return min(vis_counts), motion


async def verify_scenes(html: str, scenes: list[dict], min_visible: int = 250, min_motion: int = 80) -> None:
    """Render every scene in headless Chromium and raise ValueError if any beat is blank, static, or throws JS errors."""
    if _skip_enabled() or not scenes:
        return
    browser = find_browser()
    if browser is None:
        logger.debug("No Chrome/Edge binary found; skipping visual scene verification")
        return

    import httpx
    import websockets

    assets = tools.animation_assets()
    html_bytes = html.encode("utf-8")

    class AssetHandler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            path = self.path.split("?")[0]
            if path == "/scene.html":
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.end_headers()
                self.wfile.write(html_bytes)
                return
            if path.startswith("/api/animation-assets/"):
                name = path.split("/api/animation-assets/", 1)[1]
                asset_path = assets.get(name)
                if asset_path and asset_path.is_file():
                    self.send_response(200)
                    ctype = (
                        "application/javascript" if name.endswith(".js")
                        else "font/woff2" if name.endswith(".woff2")
                        else "application/octet-stream"
                    )
                    self.send_header("Content-Type", ctype)
                    self.send_header("Access-Control-Allow-Origin", "*")
                    self.end_headers()
                    self.wfile.write(asset_path.read_bytes())
                    return
            self.send_response(404)
            self.end_headers()

        def log_message(self, *args):
            pass

    async with _verify_semaphore:
        httpd = None
        user_data = None
        proc = None
        errors: list[str] = []
        try:
            httpd = socketserver.ThreadingTCPServer(("127.0.0.1", 0), AssetHandler)
            http_port = httpd.server_address[1]
            server_thread = threading.Thread(target=httpd.serve_forever, daemon=True)
            server_thread.start()

            dbg_port = _free_port()
            user_data = tempfile.mkdtemp(prefix="savant_verify_")
            proc = subprocess.Popen(
                [
                    browser,
                    "--headless=new",
                    "--enable-webgl",
                    "--use-gl=angle",
                    "--use-angle=swiftshader",
                    f"--remote-debugging-port={dbg_port}",
                    f"--user-data-dir={user_data}",
                    "--window-size=390,710",
                    "about:blank",
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            page_ws = None
            async with httpx.AsyncClient() as client:
                for _ in range(40):
                    try:
                        resp = await client.get(f"http://127.0.0.1:{dbg_port}/json/list", timeout=1.0)
                        if resp.status_code == 200:
                            page = next((t for t in resp.json() if t.get("type") == "page"), None)
                            if page and page.get("webSocketDebuggerUrl"):
                                page_ws = page["webSocketDebuggerUrl"]
                                break
                    except Exception:
                        pass
                    await asyncio.sleep(0.2)

            if not page_ws:
                logger.warning("Could not connect to headless browser for visual verification; skipping")
                return

            js_exceptions: list[str] = []
            async with websockets.connect(page_ws, max_size=2**24) as ws:
                msg_id = 0

                async def cdp(method: str, params: dict | None = None):
                    nonlocal msg_id
                    msg_id += 1
                    cid = msg_id
                    await ws.send(json.dumps({"id": cid, "method": method, "params": params or {}}))
                    while True:
                        raw = await asyncio.wait_for(ws.recv(), timeout=15.0)
                        data = json.loads(raw)
                        if data.get("id") == cid:
                            return data
                        if data.get("method") == "Runtime.exceptionThrown":
                            desc = (
                                data.get("params", {})
                                .get("exceptionDetails", {})
                                .get("exception", {})
                                .get("description")
                                or data.get("params", {}).get("exceptionDetails", {}).get("text")
                                or "Uncaught JS exception"
                            )
                            js_exceptions.append(str(desc).splitlines()[0][:180])

                await cdp("Page.enable")
                await cdp("Runtime.enable")
                await cdp("Page.navigate", {"url": f"http://127.0.0.1:{http_port}/scene.html"})
                await asyncio.sleep(0.45)

                has_fn = await cdp(
                    "Runtime.evaluate",
                    {"expression": "typeof window.renderAt === 'function'", "returnByValue": True},
                )
                if not has_fn.get("result", {}).get("result", {}).get("value"):
                    raise ValueError("window.renderAt is not defined at runtime")

                overflow_check = await cdp(
                    "Runtime.evaluate",
                    {
                        "expression": """(() => {
                            const vw = window.innerWidth, vh = window.innerHeight;
                            for (const el of document.body ? document.body.children : []) {
                                if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE') continue;
                                const r = el.getBoundingClientRect();
                                if (r.width > vw + 8 || r.height > vh + 8) {
                                    return `Stage element <${el.tagName.toLowerCase()}> (${Math.round(r.width)}x${Math.round(r.height)}) overflows viewport (${vw}x${vh})`;
                                }
                            }
                            return null;
                        })()""",
                        "returnByValue": True,
                    },
                )
                overflow_msg = overflow_check.get("result", {}).get("result", {}).get("value")
                if overflow_msg:
                    errors.append(overflow_msg)

                for idx, scene in enumerate(scenes):
                    start = float(scene.get("start") or 0.0)
                    dur = max(0.5, float(scene.get("duration") or 1.0))
                    samples = [round(start + dur * frac, 3) for frac in (0.01, 0.38, 0.78)]
                    frames: list[bytes] = []
                    for ts in samples:
                        await cdp("Runtime.evaluate", {"expression": f"window.renderAt({ts})"})
                        await cdp(
                            "Runtime.evaluate",
                            {
                                "expression": "new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))",
                                "awaitPromise": True,
                            },
                        )
                        shot = await cdp("Page.captureScreenshot", {"format": "png"})
                        frames.append(base64.b64decode(shot["result"]["data"]))

                    vis, motion = await asyncio.to_thread(analyze_beat_frames, frames)
                    if vis < min_visible:
                        errors.append(
                            f"Beat {idx + 1} [{start:.2f}s->{start + dur:.2f}s] rendered blank/invisible "
                            f"(visible_pixels={vis})"
                        )
                    elif motion < min_motion:
                        errors.append(
                            f"Beat {idx + 1} [{start:.2f}s->{start + dur:.2f}s] had no visible animation motion "
                            f"(changed_pixels={motion})"
                        )

            if js_exceptions:
                errors.insert(0, f"JavaScript runtime error: {js_exceptions[0]}")
            if errors:
                raise ValueError("; ".join(errors))
        finally:
            if proc is not None:
                try:
                    proc.terminate()
                    proc.wait(timeout=3)
                except Exception:
                    try:
                        proc.kill()
                    except Exception:
                        pass
            if httpd is not None:
                httpd.shutdown()
                httpd.server_close()
            if user_data:
                shutil.rmtree(user_data, ignore_errors=True)
