"""Self-contained standalone HTML reel exporter (inlined assets, audio, captions, and receipts)."""

import base64
import html
import json
import re
from pathlib import Path

from . import narration, tools

ASSET_PATTERN = re.compile(r"""(["'])/api/animation-assets/([A-Za-z0-9._-]+)\1""")


def _inline_assets(scene_html: str) -> str:
    assets = tools.animation_assets()

    # Inline <script src="/api/animation-assets/foo.js"></script>
    def replace_script(match: re.Match[str]) -> str:
        name = match.group(2)
        path = assets.get(name)
        if path and path.is_file():
            js = path.read_text(encoding="utf-8", errors="replace").replace("</script", "<\\/script")
            return f"<script>{js}</script>"
        return match.group(0)

    out = re.sub(
        r"""<script\s+[^>]*src\s*=\s*(["'])/api/animation-assets/([A-Za-z0-9._-]+)\1[^>]*>\s*</script>""",
        replace_script,
        scene_html,
        flags=re.IGNORECASE,
    )

    # Inline remaining asset URLs (fonts, etc.) as base64 data URIs
    def replace_url(match: re.Match[str]) -> str:
        quote, name = match.group(1), match.group(2)
        path = assets.get(name)
        if not path or not path.is_file():
            return match.group(0)
        suffix = path.suffix.lower()
        mime = (
            "font/woff2" if suffix == ".woff2"
            else "font/ttf" if suffix == ".ttf"
            else "application/javascript" if suffix == ".js"
            else "application/octet-stream"
        )
        encoded = base64.b64encode(path.read_bytes()).decode("ascii")
        return f"{quote}data:{mime};base64,{encoded}{quote}"

    return ASSET_PATTERN.sub(replace_url, out)


def _scene_audio_uri(text: str, voice: str | None = None) -> str | None:
    try:
        wav = narration.synthesize(text, voice=voice)
    except Exception:
        return None
    if not wav:
        return None
    return "data:audio/wav;base64," + base64.b64encode(wav).decode("ascii")


def _safe_json(value) -> str:
    return json.dumps(value, ensure_ascii=False).replace("</", "<\\/")


def export_filename(title: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", (title or "brainwash-reel").lower()).strip("-")[:60]
    return f"{slug or 'brainwash-reel'}.html"


_FIT_STAGE_SCRIPT = (
    "<script>(function(){function fit(){if(!document.body)return;var vw=window.innerWidth,vh=window.innerHeight;"
    "if(!vw||!vh)return;for(var i=0;i<document.body.children.length;i++){var el=document.body.children[i];"
    "if(el.tagName===\"SCRIPT\"||el.tagName===\"STYLE\"||el.tagName===\"SVG\"||el.tagName===\"CANVAS\")continue;"
    "var w=el.offsetWidth,h=el.offsetHeight;if(w>vw+4||h>vh+4){var s=Math.min(vw/w,vh/h);"
    "el.dataset.savantScaled=\"1\";el.style.position=\"fixed\";el.style.top=\"50%\";el.style.left=\"50%\";"
    "el.style.transformOrigin=\"center center\";el.style.transform=\"translate(-50%,-50%) scale(\"+s+\")\";}"
    "else if(el.dataset.savantScaled){delete el.dataset.savantScaled;el.style.position=\"\";el.style.top=\"\";"
    "el.style.left=\"\";el.style.transformOrigin=\"\";el.style.transform=\"\";}}}"
    "if(document.readyState===\"loading\")document.addEventListener(\"DOMContentLoaded\",fit);else fit();"
    "window.addEventListener(\"load\",fit);window.addEventListener(\"resize\",fit);})();</script>"
)


def _inject_fit_stage(scene_html: str) -> str:
    if not scene_html:
        return scene_html
    if "</body>" in scene_html:
        return scene_html.replace("</body>", f"{_FIT_STAGE_SCRIPT}</body>", 1)
    return f"{scene_html}{_FIT_STAGE_SCRIPT}"


def build_standalone_html(bundle: dict) -> str:
    scene_html = _inject_fit_stage(_inline_assets(bundle.get("html") or ""))
    scenes_payload = []
    voice = bundle.get("voice") or None
    for scene in bundle.get("scenes") or []:
        text = str(scene.get("narration") or "")
        scenes_payload.append({
            "narration": text,
            "start": float(scene.get("start") or 0),
            "duration": max(1.0, float(scene.get("duration") or 5.0)),
            "audio": _scene_audio_uri(text, voice=voice),
        })

    title = html.escape(bundle.get("title") or "BRAINWASH Reel")
    chapter_ref = html.escape(bundle.get("chapter_ref") or "Library")
    skill = html.escape((bundle.get("skill") or "").replace("-", " ").title())
    library_title = html.escape(bundle.get("library_title") or "Study Library")
    tokens = int(bundle.get("library_tokens") or 0)
    sources = int(bundle.get("library_sources") or 0)
    token_str = f"{tokens / 1000:.1f}k".replace(".0k", "k") if tokens >= 1000 else str(tokens)

    meta = {
        "title": bundle.get("title") or "BRAINWASH Reel",
        "concept_summary": bundle.get("concept_summary") or "",
        "faux_comments": bundle.get("faux_comments") or [],
        "scenes": scenes_payload,
    }

    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
<title>{title} · BRAINWASH Reel</title>
<style>
  * {{ box-sizing: border-box; }}
  html, body {{ margin: 0; height: 100%; background: #020308; color: #f5f7fb; font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }}
  body {{ display: grid; place-items: center; }}
  .shell {{ position: relative; width: min(430px, 100vw); height: min(880px, 100dvh); background: #000; border-radius: 24px; overflow: hidden; border: 1px solid rgba(255,255,255,0.12); box-shadow: 0 28px 80px rgba(0,0,0,0.65); }}
  @media (max-width: 500px) {{ .shell {{ width: 100vw; height: 100dvh; border-radius: 0; border: 0; }} }}
  .shell::before {{ content: ""; position: absolute; inset: 0; background: linear-gradient(180deg, rgba(0,0,0,0.45), transparent 22%, transparent 56%, rgba(0,0,0,0.78)); pointer-events: none; z-index: 2; }}
  iframe {{ position: absolute; inset: 0; width: 100%; height: 100%; border: 0; pointer-events: none; }}
  .bars {{ position: absolute; top: 10px; left: 12px; right: 12px; display: flex; gap: 4px; z-index: 5; }}
  .seg {{ flex: 1; height: 3px; border-radius: 999px; background: rgba(255,255,255,0.25); overflow: hidden; position: relative; }}
  .seg.done {{ background: #fff; }}
  .fill {{ position: absolute; inset: 0 auto 0 0; width: 0; background: #fff; border-radius: inherit; }}
  .top {{ position: absolute; top: 24px; left: 16px; right: 64px; display: flex; gap: 8px; align-items: center; z-index: 4; }}
  .badge {{ font-size: 10px; text-transform: uppercase; letter-spacing: .08em; padding: 4px 9px; border-radius: 999px; background: rgba(79,140,255,.22); border: 1px solid rgba(79,140,255,.45); color: #cfe0ff; white-space: nowrap; }}
  .chip {{ font-size: 11px; color: rgba(255,255,255,0.78); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}
  .title {{ position: absolute; top: 64px; left: 16px; right: 70px; z-index: 4; text-shadow: 0 2px 12px rgba(0,0,0,0.65); }}
  .title h1 {{ margin: 0 0 4px; font-size: 18px; line-height: 1.2; }}
  .title p {{ margin: 0; font-size: 10.5px; color: rgba(255,255,255,0.65); }}
  .caption {{ position: absolute; left: 16px; right: 76px; bottom: 20px; z-index: 4; font-size: 13px; line-height: 1.45; color: rgba(255,255,255,0.94); text-shadow: 0 2px 10px rgba(0,0,0,0.85); margin: 0; }}
  .rail {{ position: absolute; right: 10px; bottom: 24px; z-index: 6; display: flex; flex-direction: column; gap: 12px; }}
  .btn {{ background: rgba(13,18,32,0.75); border: 1px solid rgba(255,255,255,0.16); color: #fff; border-radius: 12px; padding: 8px 10px; font-size: 11px; cursor: pointer; backdrop-filter: blur(8px); }}
  .panel {{ position: absolute; left: 12px; right: 12px; bottom: 12px; max-height: 58%; overflow: auto; z-index: 10; background: rgba(9,13,22,0.96); border: 1px solid rgba(255,255,255,0.12); border-radius: 18px; padding: 14px; display: none; }}
  .panel.open {{ display: block; }}
  .panel header {{ display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }}
  .panel h2 {{ margin: 0; font-size: 13px; text-transform: uppercase; letter-spacing: .06em; color: #8b94a7; }}
  .receipt {{ margin: 0 0 12px; font-size: 12px; line-height: 1.45; }}
  .receipt blockquote {{ margin: 4px 0 0; border-left: 2px solid rgba(255,255,255,0.15); padding-left: 10px; color: rgba(255,255,255,0.84); }}
  .paused {{ position: absolute; inset: 0; display: none; place-items: center; z-index: 3; font-size: 40px; color: rgba(255,255,255,0.85); pointer-events: none; }}
  .paused.show {{ display: grid; }}
</style>
</head>
<body>
<div class="shell" id="shell">
  <div class="bars" id="bars"></div>
  <iframe id="frame" sandbox="allow-scripts" title="{title}"></iframe>
  <div class="top"><span class="badge">{chapter_ref}</span><span class="chip">{skill} · {library_title}</span></div>
  <div class="title"><h1>{title}</h1><p>{token_str} tokens · {sources} sources · 0 RAG · Exported BRAINWASH Reel</p></div>
  <div class="paused" id="paused">▶</div>
  <p class="caption" id="caption"></p>
  <div class="rail">
    <button class="btn" id="soundBtn" type="button">Sound: Off</button>
    <button class="btn" id="notesBtn" type="button">Receipts</button>
  </div>
  <div class="panel" id="panel">
    <header><h2>Notes &amp; Receipts</h2><button class="btn" id="closePanel" type="button">Close</button></header>
    <div id="notesBody"></div>
  </div>
  <audio id="audio" preload="auto"></audio>
</div>
<script>
const SCENE_HTML = {_safe_json(scene_html)};
const META = {_safe_json(meta)};
const frame = document.getElementById("frame");
const bars = document.getElementById("bars");
const caption = document.getElementById("caption");
const audio = document.getElementById("audio");
const soundBtn = document.getElementById("soundBtn");
const notesBtn = document.getElementById("notesBtn");
const panel = document.getElementById("panel");
const closePanel = document.getElementById("closePanel");
const notesBody = document.getElementById("notesBody");
const pausedBadge = document.getElementById("paused");

frame.srcdoc = SCENE_HTML;

let sceneIdx = 0;
let elapsed = 0;
let playing = true;
let muted = true;
let lastTs = performance.now();

META.scenes.forEach((_, i) => {{
  const seg = document.createElement("span");
  seg.className = "seg";
  const fill = document.createElement("span");
  fill.className = "fill";
  seg.appendChild(fill);
  bars.appendChild(seg);
}});

if (META.concept_summary) {{
  const p = document.createElement("p");
  p.style.cssText = "margin:0 0 12px;color:#8b94a7;font-size:12.5px;line-height:1.45;";
  p.textContent = META.concept_summary;
  notesBody.appendChild(p);
}}
for (const fc of META.faux_comments) {{
  const div = document.createElement("div");
  div.className = "receipt";
  const head = document.createElement("div");
  head.innerHTML = `<strong>${{fc.author || ""}}</strong> · <span style="color:#4f8cff">${{(fc.kind || "").toUpperCase()}}</span>`;
  const txt = document.createElement("p");
  txt.style.margin = "4px 0";
  txt.textContent = fc.text || "";
  div.appendChild(head);
  div.appendChild(txt);
  for (const r of (fc.receipts || [])) {{
    const cap = document.createElement("div");
    cap.style.cssText = "color:#4f8cff;font-size:11px;";
    cap.textContent = `${{r.source}} · ${{r.location}}`;
    const bq = document.createElement("blockquote");
    bq.textContent = r.quote || "";
    div.appendChild(cap);
    div.appendChild(bq);
  }}
  notesBody.appendChild(div);
}}

function loadScene(idx) {{
  sceneIdx = idx;
  elapsed = 0;
  const sc = META.scenes[sceneIdx];
  caption.textContent = sc ? sc.narration : "";
  if (sc && sc.audio) {{
    audio.src = sc.audio;
    if (playing && !muted) audio.play().catch(() => {{}});
  }} else {{
    audio.removeAttribute("src");
  }}
}}

function updateBars() {{
  const segs = bars.children;
  const sc = META.scenes[sceneIdx];
  const dur = sc ? sc.duration : 1;
  for (let i = 0; i < segs.length; i++) {{
    segs[i].className = i < sceneIdx ? "seg done" : "seg";
    segs[i].firstChild.style.width = i === sceneIdx ? `${{Math.min(100, (elapsed / dur) * 100)}}%` : "0%";
  }}
}}

function seek() {{
  const sc = META.scenes[sceneIdx];
  if (!sc || !frame.contentWindow) return;
  frame.contentWindow.postMessage({{ type: "seek", time: sc.start + elapsed }}, "*");
}}

frame.addEventListener("load", () => {{
  seek();
  requestAnimationFrame(seek);
}});

document.getElementById("shell").addEventListener("click", (e) => {{
  if (e.target.closest(".rail") || e.target.closest(".panel")) return;
  playing = !playing;
  pausedBadge.className = playing ? "paused" : "paused show";
  if (playing && !muted && audio.src) audio.play().catch(() => {{}});
  else audio.pause();
}});

soundBtn.addEventListener("click", () => {{
  muted = !muted;
  soundBtn.textContent = muted ? "Sound: Off" : "Sound: On";
  if (!muted && playing && audio.src) audio.play().catch(() => {{}});
  else audio.pause();
}});

notesBtn.addEventListener("click", () => panel.classList.toggle("open"));
closePanel.addEventListener("click", () => panel.classList.remove("open"));

loadScene(0);
function loop(now) {{
  const dt = Math.min(0.1, (now - lastTs) / 1000);
  lastTs = now;
  if (playing && META.scenes.length) {{
    elapsed += dt;
    const sc = META.scenes[sceneIdx];
    if (elapsed >= sc.duration) {{
      loadScene((sceneIdx + 1) % META.scenes.length);
    }}
    seek();
    updateBars();
  }}
  requestAnimationFrame(loop);
}}
requestAnimationFrame(loop);
</script>
</body>
</html>"""
