from typing import Literal

from pydantic import BaseModel, Field


class SourceRef(BaseModel):
    source: str = Field(description="Source file name exactly as given in the corpus")
    location: str = Field(description="Exact location: page, slide, lecture, question number")
    quote: str = Field(description="Verbatim quote from that location, long enough to stand alone")


class Insight(BaseModel):
    kind: Literal["contradiction", "recurrence", "gap", "connection"] = Field(
        description="contradiction: sources disagree; recurrence: one detail resurfaces across distant material; gap: an expected topic is missing; connection: a link only visible across the whole pack"
    )
    title: str = Field(description="Short punchy title")
    summary: str = Field(description="Two or three sentences explaining the cross-source finding")
    receipts: list[SourceRef] = Field(description="Evidence, each with source, location and verbatim quote")


class InsightList(BaseModel):
    pack_title: str = Field(description="Short descriptive title for the whole pack")
    insights: list[Insight] = Field(description="Eight to twelve cross-examination insights")


class Scene(BaseModel):
    narration: str = Field(description="Spoken script, also shown as the caption")
    html: str = Field(description="Complete HTML document with CSS and JavaScript for this scene")
    duration: float = Field(description="Scene length in seconds")


class Reel(BaseModel):
    title: str = Field(description="Short title for this reel")
    scenes: list[Scene] = Field(description="One to four scenes for this reel")


class Beat(BaseModel):
    narration: str = Field(description="Concise spoken voiceover line for this beat (1-2 sentences, also shown as caption)")
    visual_cue: str = Field(description="What animates on screen during this beat, including exact source/location labels")


class ReelScript(BaseModel):
    title: str = Field(description="Short punchy title for this reel")
    beats: list[Beat] = Field(description="Two to four story beats: finding, evidence with receipts, and study payoff")
