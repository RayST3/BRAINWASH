"""Tools and curated animation skill briefs for the reel-generation agents."""

import re
from pathlib import Path

from agno.skills import LocalSkills, Skills
from agno.tools import Toolkit

from . import narration

BACKEND = Path(__file__).resolve().parent
ROOT = BACKEND.parent
SKILLS_DIR = BACKEND / "skills"
VENDOR_DIR = BACKEND / "vendor"
EXCLUDED_SKILLS = {"zach-3d-films"}

FONT_ALIASES = {
    "Inter-Regular.woff2": "inter-500-normal.woff2",
    "Inter-Medium.woff2": "inter-500-normal.woff2",
    "Inter-SemiBold.woff2": "inter-600-normal.woff2",
    "Inter-Bold.woff2": "inter-700-normal.woff2",
    "Poppins-Regular.woff2": "poppins-latin-400-normal.woff2",
    "Poppins-Medium.woff2": "poppins-latin-500-normal.woff2",
    "Poppins-SemiBold.woff2": "poppins-latin-600-normal.woff2",
    "JetBrainsMono-Medium.woff2": "jetbrains-mono-latin-500-normal.woff2",
    "Newsreader-Regular.woff2": "Newsreader-500-normal.woff2",
    "ArchivoBlack-Regular.woff2": "archivo-black-400-normal.woff2",
}


def available_skills() -> list[str]:
    return sorted(
        entry.name for entry in SKILLS_DIR.iterdir()
        if entry.is_dir()
        and entry.name not in EXCLUDED_SKILLS
        and (entry / "SKILL.md").is_file()
    )


def animation_skills() -> Skills:
    return Skills(loaders=[LocalSkills(str(SKILLS_DIR))])


def _vendor_asset(filename: str, fallback: Path) -> Path:
    vendored = VENDOR_DIR / filename
    return vendored if vendored.is_file() else fallback


def animation_assets() -> dict[str, Path]:
    fonts = [
        * (SKILLS_DIR / "kit" / "fonts").glob("*.woff2"),
        * (SKILLS_DIR / "stick-figure" / "engine" / "template" / "web" / "fonts").glob("*.ttf"),
    ]
    assets = {path.name: path for path in fonts}
    for alias, target in FONT_ALIASES.items():
        if target in assets and alias not in assets:
            assets[alias] = assets[target]
    assets["gsap.min.js"] = _vendor_asset("gsap.min.js", ROOT / "frontend" / "node_modules" / "gsap" / "dist" / "gsap.min.js")
    assets["three.min.js"] = _vendor_asset("three.min.js", ROOT / "frontend" / "node_modules" / "three" / "build" / "three.min.js")
    assets["three.module.js"] = _vendor_asset("three.module.js", ROOT / "frontend" / "node_modules" / "three" / "build" / "three.module.js")
    return assets


def _strip_frontmatter(markdown: str) -> str:
    if markdown.startswith("---"):
        parts = markdown.split("---", 2)
        if len(parts) == 3:
            return parts[2].strip()
    return markdown.strip()


SKILL_DIRECTIONS: dict[str, str] = {
    "anthropic": "Medium: Canvas 2D or Three.js. Editorial dark horizon (#000 sky to warm amber/terracotta ground), tiny lone traveler silhouette, Newsreader serif center label, film grain, calm slow push-in.",
    "breakdown": "Medium: Three.js or layered 2.5D SVG. Dark studio (#0b0c0e radial vignette), crisp exploded layers lifting apart in 3D/isometric stack, thin leader lines + JetBrains Mono numbered labels (01..06) with warm coral accent #F08A5D.",
    "dan-koe": "Medium: Canvas 2D. Pure black (#000) background, crisp hairline white strokes (#f2f2f2) and glowing white dots that branch or split cleanly, gentle sway + pulse ring, minimal lowercase Poppins center labels.",
    "graph": "Medium: GSAP + SVG. High-contrast minimalist editorial (pure white #fff or black #000), bold Inter Tight tabular counter ticking up live along a smooth animated curve with glowing tip halo and clean axis labels.",
    "kurzgesagt": "Medium: GSAP + SVG. Deep cosmic navy-purple gradient (#140c3f to #0c0830), twinkling 4-point stars, flat vector geometric orbs/diagrams with soft glow halos, bold rounded colored pill tags (#ff3d6e, #ffc93b, #4f8cff) in Poppins.",
    "low-poly": "Medium: Three.js (flatShading: true) or pixelated Canvas 2D. Retro PS1/N64 chunky aesthetic, warm golden/twilight palette, low-poly geometric props, crisp Pixelify Sans 2-4 word center label with thin black outline.",
    "map-route": "Medium: Three.js or isometric Canvas 2D. Clean bright white architectural city blocks, soft sage parks, sky-blue river, vivid #2f7cf6 animated route line with moving dot, dropping red pin, and compact floating ETA/location cards.",
    "minecraft": "Medium: Three.js (BoxGeometry + procedural 16x16 nearest-neighbor CanvasTextures). Bright sky (#86b3f5), terraced grass/oak/stone blocks dropping in with bounce and dust puffs, glowing warm windows, Pixelify Sans center badge with drop shadow.",
    "minimalistic-graphics": "Medium: GSAP + SVG. Stark black (#000) and white (#f4f4f4), rising hairline geometric steps/bars, hopping solid white dot, dotted orbit reveal and burst sparks, calm lowercase Poppins center label.",
    "ps2": "Medium: Three.js or retro-shaded Canvas 2D. Early-2000s midnight street mood (#0d0c1d), wet asphalt reflections, scanlines, wanted-star & mini-radar tucked inside the safe center stage (23%..75% top, 6%..80% left), bold gold 'MISSION PASSED' center payoff.",
    "roblox": "Medium: Three.js. Bright colorful classroom/studio lighting, rounded blocky plastic characters and props, floating comic impact words ('oof', 'wait'), bold white Poppins callout with thick dark outline inside safe center stage.",
    "sims": "Medium: Three.js or isometric Canvas 2D. Cutaway bright room from above, teal/mustard striped walls, floating spinning green-to-red plumbob diamond, glossy blue need bars crashing, compact blue pop-up card inside safe center stage.",
    "stick-figure": "Medium: Canvas 2D. Bright saturated cartoon world, thick ink outlines (#221c22), expressive stick people with big white round heads, fast whip-pan transitions, motion bursts, and punchy 2-4 word Poppins Bold callouts in center stage.",
    "vox": "Medium: Canvas 2D or GSAP + SVG. Tactile paper-collage desk aesthetic (#e8dfd1 paper texture), halftone black-and-white cutouts with white scissor borders and drop shadows, red yarn connection lines, yellow highlighter swipe (#ffd800), and compact serif cutout label.",
    "zach-d-films": "Medium: Three.js. Bright blue studio sky (#5b9fea), expressive stylized 3D figures/props, dramatic slow-motion impact beat with red force-ripple overlay and sparks, bold white 1-3 word emphasis inside safe center stage.",
}


def skill_brief(skill: str) -> str:
    """Return concise browser-native visual direction for a skill."""
    resolved = "zach-d-films" if skill == "zach-3d-films" else skill
    if resolved in SKILL_DIRECTIONS:
        return SKILL_DIRECTIONS[resolved]
    skill_md = SKILLS_DIR / resolved / "SKILL.md"
    if not skill_md.is_file():
        return f"Visual style: {skill}"
    raw = _strip_frontmatter(skill_md.read_text(encoding="utf-8", errors="replace"))
    return re.sub(r"\n{3,}", "\n\n", raw).strip()[:600]


class VideoTools(Toolkit):
    """Tools a video agent uses while writing a scene bundle."""

    def __init__(self, chapter_id: str, voice: str | None = None, **kwargs):
        self.chapter_id = chapter_id
        self.voice = voice
        super().__init__(
            name="video_tools",
            tools=[self.list_animation_assets, self.narrate],
            **kwargs,
        )

    def list_animation_assets(self) -> str:
        """List the local fonts and libraries a scene may load from /api/animation-assets/."""
        return ", ".join(sorted(animation_assets()))

    def narrate(self, text: str) -> str:
        """Synthesize narration with Pocket TTS and return its duration in seconds.

        Use this to time a scene to its narration. The audio is cached and served
        with the saved bundle.

        Args:
            text: The narration script for one scene.

        Returns:
            A short string with duration_seconds and the estimated word count.
        """
        wav = narration.synthesize(text, voice=self.voice)
        return f"duration_seconds={narration.wav_duration(wav):.2f} words={len(text.split())}"
