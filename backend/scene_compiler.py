"""Compile compact Savant Scene-Graph manifests into deterministic GSAP + SVG HTML scenes."""

from __future__ import annotations

import html
import json

PALETTES = {
    "kurzgesagt": {"bg1": "#090d1f", "bg2": "#131b3a", "accent": "#38bdf8", "accent2": "#f472b6", "emerald": "#34d399"},
    "graph": {"bg1": "#05070d", "bg2": "#0d1324", "accent": "#60a5fa", "accent2": "#a78bfa", "emerald": "#34d399"},
    "anthropic": {"bg1": "#0e0c0a", "bg2": "#1c1714", "accent": "#f59e0b", "accent2": "#fb923c", "emerald": "#34d399"},
    "minimal": {"bg1": "#07080c", "bg2": "#11131a", "accent": "#e2e8f0", "accent2": "#60a5fa", "emerald": "#34d399"},
    "ps2": {"bg1": "#040814", "bg2": "#0b1a36", "accent": "#38bdf8", "accent2": "#818cf8", "emerald": "#22d3ee"},
}
DEFAULT_PALETTE = {"bg1": "#05070c", "bg2": "#0f1526", "accent": "#60a5fa", "accent2": "#a78bfa", "emerald": "#34d399"}


def _esc(text: str, limit: int = 180) -> str:
    return html.escape((text or "").strip()[:limit], quote=True)


def _node_positions(visual_type: str, count: int) -> list[tuple[int, int, int, int]]:
    count = max(1, min(6, count))
    if visual_type == "compare" and count >= 2:
        cols = 2
        rows = (count + 1) // 2
        w, h = 470, 132 if rows <= 2 else 104
        gap_x, gap_y = 70, 26
        start_x = 135
        start_y = 210 if rows <= 2 else 185
        return [
            (start_x + (i % cols) * (w + gap_x), start_y + (i // cols) * (h + gap_y), w, h)
            for i in range(count)
        ]

    if visual_type == "formula":
        w, h = 290, 118
        total_w = count * w + max(0, count - 1) * 28
        start_x = max(60, (1280 - total_w) // 2)
        return [(start_x + i * (w + 28), 385, w, h) for i in range(count)]

    if visual_type == "timeline":
        w, h = min(260, int(1060 / count)), 165
        gap = 24
        total_w = count * w + max(0, count - 1) * gap
        start_x = max(60, (1280 - total_w) // 2)
        return [(start_x + i * (w + gap), 300, w, h) for i in range(count)]

    # Default "flow" layout (1-row up to 4, or 2-row grid for 5-6)
    if count <= 4:
        w = min(265, int(1040 / count))
        gap = 38
        total_w = count * w + max(0, count - 1) * gap
        start_x = max(56, (1280 - total_w) // 2)
        return [(start_x + i * (w + gap), 275, w, 170) for i in range(count)]

    cols = 3
    w, h = 330, 146
    gap_x, gap_y = 45, 42
    start_x = 100
    return [
        (start_x + (i % cols) * (w + gap_x), 215 + (i // cols) * (h + gap_y), w, h)
        for i in range(count)
    ]


def _wrap_lines(text: str, width: int = 30, max_lines: int = 3) -> list[str]:
    words = (text or "").split()
    if not words:
        return []
    lines: list[str] = []
    cur = ""
    for word in words:
        cand = f"{cur} {word}".strip()
        if len(cand) <= width:
            cur = cand
        else:
            if cur:
                lines.append(cur)
            cur = word[:width]
            if len(lines) >= max_lines - 1:
                break
    if cur and len(lines) < max_lines:
        lines.append(cur)
    return lines


def compile_scene_html(scene: dict, style: str = "graph") -> str:
    pal = PALETTES.get(style, DEFAULT_PALETTE)
    visual_type = scene.get("visual_type") or "flow"
    if visual_type not in {"flow", "compare", "formula", "timeline"}:
        visual_type = "flow"

    headline = _esc(scene.get("headline") or "Concept Breakdown", 90)
    highlight = _esc(scene.get("highlight") or "", 160)
    duration = float(scene.get("duration") or 10)
    nodes = (scene.get("nodes") or [])[:6]
    links = (scene.get("links") or [])[:8]

    positions = _node_positions(visual_type, len(nodes))
    id_to_box: dict[str, tuple[int, int, int, int]] = {}
    node_svg_parts: list[str] = []

    for idx, node in enumerate(nodes):
        x, y, w, h = positions[idx]
        nid = str(node.get("id") or f"n{idx}")
        id_to_box[nid] = (x, y, w, h)
        label = _esc(node.get("label") or f"Step {idx + 1}", 42)
        detail_lines = _wrap_lines(node.get("detail") or "", width=32 if w > 300 else 24, max_lines=3)
        detail_tspans = "".join(
            f'<tspan x="{x + 20}" dy="{0 if li == 0 else 20}">{_esc(line, 44)}</tspan>'
            for li, line in enumerate(detail_lines)
        )
        badge_color = pal["accent"] if idx % 2 == 0 else pal["accent2"]
        node_svg_parts.append(
            f'<g class="sg-node" data-idx="{idx}">'
            f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="16" fill="rgba(13,17,28,0.9)" '
            f'stroke="{badge_color}" stroke-opacity="0.55" stroke-width="1.6"/>'
            f'<circle cx="{x + 24}" cy="{y + 26}" r="11" fill="{badge_color}" fill-opacity="0.22" stroke="{badge_color}" stroke-width="1.2"/>'
            f'<text x="{x + 24}" y="{y + 30}" text-anchor="middle" fill="#f8fafc" font-size="11" font-weight="700">{idx + 1}</text>'
            f'<text x="{x + 44}" y="{y + 31}" fill="#f8fafc" font-size="16" font-weight="600">{label}</text>'
            f'<text x="{x + 20}" y="{y + 62}" fill="#94a3b8" font-size="13">{detail_tspans}</text>'
            f"</g>"
        )

    link_svg_parts: list[str] = []
    for lidx, link in enumerate(links):
        src = id_to_box.get(str(link.get("from_id") or ""))
        dst = id_to_box.get(str(link.get("to_id") or ""))
        if not src or not dst:
            continue
        x1, y1 = src[0] + src[2], src[1] + src[3] // 2
        x2, y2 = dst[0], dst[1] + dst[3] // 2
        if x2 < x1:
            x1, y1 = src[0] + src[2] // 2, src[1] + src[3]
            x2, y2 = dst[0] + dst[2] // 2, dst[1]
        mx = (x1 + x2) // 2
        my = min(y1, y2) - 34
        lbl = _esc(link.get("label") or "", 28)
        link_svg_parts.append(
            f'<g class="sg-link" data-idx="{lidx}">'
            f'<path d="M {x1} {y1} Q {mx} {my} {x2} {y2}" fill="none" stroke="{pal["emerald"]}" '
            f'stroke-width="2.4" stroke-linecap="round" marker-end="url(#arrow)" class="sg-edge-path"/>'
            + (
                f'<rect x="{mx - 58}" y="{my - 12}" width="116" height="22" rx="11" fill="rgba(5,7,12,0.92)" stroke="rgba(52,211,153,0.4)"/>'
                f'<text x="{mx}" y="{my + 3}" text-anchor="middle" fill="#a7f3d0" font-size="11">{lbl}</text>'
                if lbl
                else ""
            )
            + "</g>"
        )

    timeline_rail = ""
    if visual_type == "timeline" and nodes:
        timeline_rail = (
            f'<line x1="90" y1="255" x2="1190" y2="255" stroke="rgba(148,163,184,0.22)" stroke-width="4" stroke-linecap="round"/>'
            f'<line id="tl-progress" x1="90" y1="255" x2="1190" y2="255" stroke="{pal["accent"]}" stroke-width="4" stroke-linecap="round"/>'
        )

    highlight_svg = ""
    if highlight:
        hy = 205 if visual_type == "formula" else 565
        hw = 780 if visual_type == "formula" else 920
        hx = (1280 - hw) // 2
        hh = 112 if visual_type == "formula" else 68
        highlight_svg = (
            f'<g class="sg-highlight">'
            f'<rect x="{hx}" y="{hy}" width="{hw}" height="{hh}" rx="16" fill="rgba(15,23,42,0.92)" '
            f'stroke="{pal["accent2"]}" stroke-width="1.6"/>'
            f'<text x="640" y="{hy + hh // 2 + 6}" text-anchor="middle" fill="#f8fafc" '
            f'font-family="JetBrains Mono, monospace" font-size="{22 if visual_type == "formula" else 16}">{highlight}</text>'
            f"</g>"
        )

    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<style>
@font-face{{font-family:"Poppins";src:url("/api/animation-assets/poppins-latin-500-normal.woff2") format("woff2");font-weight:500}}
@font-face{{font-family:"Poppins";src:url("/api/animation-assets/poppins-latin-600-normal.woff2") format("woff2");font-weight:600}}
@font-face{{font-family:"JetBrains Mono";src:url("/api/animation-assets/jetbrains-mono-latin-500-normal.woff2") format("woff2");font-weight:500}}
html,body{{margin:0;width:100%;height:100%;overflow:hidden;background:{pal["bg1"]};font-family:"Poppins",sans-serif}}
svg{{width:100%;height:100%;display:block}}
</style>
<script src="/api/animation-assets/gsap.min.js"></script>
</head>
<body>
<svg viewBox="0 0 1280 720" preserveAspectRatio="xMidYMid meet">
  <defs>
    <radialGradient id="bg-glow" cx="50%" cy="35%" r="70%">
      <stop offset="0%" stop-color="{pal["bg2"]}"/>
      <stop offset="100%" stop-color="{pal["bg1"]}"/>
    </radialGradient>
    <marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="{pal["emerald"]}"/>
    </marker>
  </defs>
  <rect width="1280" height="720" fill="url(#bg-glow)"/>
  <g opacity="0.14" stroke="#94a3b8" stroke-width="0.6">
    <line x1="0" y1="180" x2="1280" y2="180"/><line x1="0" y1="360" x2="1280" y2="360"/><line x1="0" y1="540" x2="1280" y2="540"/>
    <line x1="320" y1="0" x2="320" y2="720"/><line x1="640" y1="0" x2="640" y2="720"/><line x1="960" y1="0" x2="960" y2="720"/>
  </g>
  <g class="sg-header">
    <rect x="64" y="48" width="12" height="36" rx="6" fill="{pal["accent"]}"/>
    <text x="92" y="75" fill="#f8fafc" font-size="30" font-weight="600">{headline}</text>
  </g>
  {timeline_rail}
  {"".join(link_svg_parts)}
  {"".join(node_svg_parts)}
  {highlight_svg}
</svg>
<script>
const DURATION = {json.dumps(duration)};
const tl = window.gsap ? gsap.timeline({{ paused: true }}) : null;
if (tl) {{
  tl.from(".sg-header", {{ opacity: 0, y: -16, duration: 0.5, ease: "power2.out" }}, 0);
  const nodes = gsap.utils.toArray(".sg-node");
  if (nodes.length) {{
    const span = Math.max(0.4, (DURATION * 0.55) / nodes.length);
    tl.from(nodes, {{ opacity: 0, y: 24, scale: 0.94, duration: 0.55, stagger: span, ease: "power3.out" }}, 0.25);
  }}
  document.querySelectorAll(".sg-edge-path").forEach((p, idx) => {{
    const len = p.getTotalLength ? p.getTotalLength() : 200;
    gsap.set(p, {{ strokeDasharray: len, strokeDashoffset: len }});
    tl.to(p, {{ strokeDashoffset: 0, duration: 0.65, ease: "power2.inOut" }}, 0.5 + idx * 0.35);
  }});
  tl.from(".sg-link rect, .sg-link text", {{ opacity: 0, duration: 0.35, stagger: 0.25 }}, 0.7);
  const rail = document.getElementById("tl-progress");
  if (rail) {{
    const rlen = rail.getTotalLength ? rail.getTotalLength() : 1100;
    gsap.set(rail, {{ strokeDasharray: rlen, strokeDashoffset: rlen }});
    tl.to(rail, {{ strokeDashoffset: 0, duration: Math.max(1, DURATION * 0.75), ease: "none" }}, 0.3);
  }}
  if (document.querySelector(".sg-highlight")) {{
    tl.from(".sg-highlight", {{ opacity: 0, scale: 0.96, y: 14, duration: 0.55, ease: "back.out(1.4)" }}, Math.max(0.6, DURATION * 0.35));
  }}
  tl.to({{}}, {{ duration: 0.01 }}, DURATION);
  tl.seek(0);
}}
window.renderAt = function(t) {{
  if (tl) tl.seek(Math.max(0, Math.min(DURATION, Number(t) || 0)));
}};
window.addEventListener("message", function(event) {{
  if (event.data && event.data.type === "seek") window.renderAt(event.data.time);
}});
</script>
</body>
</html>"""


def compile_scene_graph(graph: dict, style: str = "graph") -> dict:
    if not isinstance(graph, dict) or not isinstance(graph.get("title"), str) or not graph["title"].strip():
        raise ValueError("Invalid scene graph title")
    raw_scenes = graph.get("scenes")
    if not isinstance(raw_scenes, list) or not 1 <= len(raw_scenes) <= 8:
        raise ValueError("Invalid scene count")
    compiled_scenes = []
    for sc in raw_scenes:
        if not isinstance(sc, dict) or not isinstance(sc.get("narration"), str) or not sc["narration"].strip():
            raise ValueError("Invalid scene narration")
        dur = sc.get("duration")
        if isinstance(dur, bool) or not isinstance(dur, (int, float)):
            dur = 10
        dur = max(1, min(120, float(dur)))
        compiled_scenes.append({
            "narration": sc["narration"].strip()[:1500],
            "html": compile_scene_html({**sc, "duration": dur}, style=style),
            "duration": dur,
        })
    return {"version": 1, "title": graph["title"].strip()[:200], "scenes": compiled_scenes}
