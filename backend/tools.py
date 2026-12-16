"""Tools available to the video-generation agents."""

from pathlib import Path

from agno.skills import LocalSkills, Skills
from agno.tools import Toolkit

from . import narration

BACKEND = Path(__file__).resolve().parent
ROOT = BACKEND.parent
SKILLS_DIR = BACKEND / "skills"


def available_skills() -> list[str]:
    return sorted(
        entry.name for entry in SKILLS_DIR.iterdir()
        if entry.is_dir() and (entry / "SKILL.md").is_file()
    )


def animation_skills() -> Skills:
    return Skills(loaders=[LocalSkills(str(SKILLS_DIR))])


def animation_assets() -> dict[str, Path]:
    fonts = [
        * (SKILLS_DIR / "kit" / "fonts").glob("*.woff2"),
        * (SKILLS_DIR / "stick-figure" / "engine" / "template" / "web" / "fonts").glob("*.ttf"),
    ]
    assets = {path.name: path for path in fonts}
    assets["gsap.min.js"] = ROOT / "frontend" / "node_modules" / "gsap" / "dist" / "gsap.min.js"
    assets["three.min.js"] = ROOT / "frontend" / "node_modules" / "three" / "build" / "three.min.js"
    return assets


class VideoTools(Toolkit):
    """Tools a video agent uses while writing a scene bundle."""

    def __init__(self, chapter_id: str, **kwargs):
        self.chapter_id = chapter_id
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
        wav = narration.synthesize(text)
        return f"duration_seconds={narration.wav_duration(wav):.2f} words={len(text.split())}"
