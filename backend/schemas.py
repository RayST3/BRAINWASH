from typing import Literal

from pydantic import BaseModel, Field


class SourceRef(BaseModel):
    source: str = Field(description="Source file name exactly as given in the library")
    location: str = Field(description="Exact location: chapter, page, slide, lecture, or question number")
    quote: str = Field(description="Verbatim quote from that location, long enough to stand alone")


class FauxComment(BaseModel):
    author: str = Field(description="Casual student or TA handle, e.g. @maya_notes or @exam_watch")
    kind: Literal["contradiction", "recurrence", "gap", "connection"] = Field(
        description="contradiction: sources disagree; recurrence: concept/trap resurfaces across chapters/exams; gap: textbook or slides skip a step; connection: cross-chapter link"
    )
    text: str = Field(description="Conversational 1-2 sentence pinned comment pointing out this cross-library insight")
    receipts: list[SourceRef] = Field(description="One to two verbatim receipts backing this comment")


class Topic(BaseModel):
    chapter_ref: str = Field(description="Short chapter or source scope, e.g. 'Ch. 4 · Digital Signals'")
    title: str = Field(description="Catchy, curiosity-driven title for a short teaching reel")
    concept_summary: str = Field(description="Two sentences explaining what concept this reel teaches and the intuition behind it")
    key_facts: list[str] = Field(description="Three to six concrete facts, formulas, mechanisms, or examples from the library to teach accurately")
    faux_comments: list[FauxComment] = Field(description="One to three cross-library faux comments (contradictions, recurrences, gaps, connections) for the comment section")


class CurriculumPlan(BaseModel):
    library_title: str = Field(description="Short descriptive title for the user's current study library")
    topics: list[Topic] = Field(description="Ordered curriculum of 15 to 45 concrete teachable topics spanning the whole library")


class Beat(BaseModel):
    narration: str = Field(description="Engaging spoken voiceover line for this beat (1-2 sentences, also shown as caption)")
    visual_cue: str = Field(description="What visually animates on screen during this beat, using vivid metaphors, diagrams, or scenes")


class ReelScript(BaseModel):
    title: str = Field(description="Short scroll-stopping hook title for this reel")
    beats: list[Beat] = Field(description="Three to four story beats: hook, metaphor/mechanism, example, and aha payoff")
