"""Reel bundle files on disk: save, read, likes, seeded faux comments, doubts, and feed ranking."""

import json
from datetime import datetime, timezone
from pathlib import Path

from . import agents
from .records import now


def bundles_dir() -> Path:
    return agents.database_path().parent / "bundles"


def bundle_path(topic_id: str) -> Path:
    return bundles_dir() / f"{topic_id}.json"


def save_bundle(
    library_meta: dict,
    library_stats: dict,
    topic: dict,
    title: str,
    scenes: list[dict],
    usage: dict | None = None,
    html: str | None = None,
    verified: bool = False,
    script_usage: dict | None = None,
) -> dict:
    record = {
        "id": topic["id"],
        "topic_id": topic["id"],
        "chapter_ref": topic.get("chapter_ref") or "Library",
        "library_title": library_meta.get("title") or "Study Library",
        "library_tokens": (
            (library_meta.get("curriculum_usage") or {}).get("input_tokens")
            or library_stats.get("tokens", 0)
        ),
        "library_sources": library_stats.get("sources", 0),
        "title": title,
        "topic_title": topic["title"],
        "concept_summary": topic.get("concept_summary", ""),
        "faux_comments": topic.get("faux_comments") or [],
        "skill": topic["skill"],
        "voice": topic.get("voice") or "",
        "html": html,
        "verified": verified,
        "scenes": scenes,
        "usage": usage,
        "script_usage": script_usage,
        "liked": False,
        "comments": [],
        "created_at": now(),
    }
    path = bundle_path(topic["id"])
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(record), encoding="utf-8")
    return record


def get_bundle(topic_id: str) -> dict | None:
    path = bundle_path(topic_id)
    if not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def delete_bundle(topic_id: str) -> None:
    bundle_path(topic_id).unlink(missing_ok=True)


def _write_bundle(bundle: dict) -> None:
    bundle_path(bundle["id"]).write_text(json.dumps(bundle), encoding="utf-8")


def mark_verified(topic_id: str) -> None:
    bundle = get_bundle(topic_id)
    if bundle is None or bundle.get("verified"):
        return
    bundle["verified"] = True
    _write_bundle(bundle)


def toggle_like(topic_id: str) -> bool:
    bundle = get_bundle(topic_id)
    if bundle is None:
        return False
    bundle["liked"] = not bundle.get("liked", False)
    _write_bundle(bundle)
    return bundle["liked"]


def add_comment(topic_id: str, question: str, answer: str, usage: dict | None = None) -> dict:
    bundle = get_bundle(topic_id)
    if bundle is None:
        raise ValueError("Bundle not found")
    comment = {"question": question, "answer": answer, "usage": usage, "created_at": now()}
    bundle.setdefault("comments", []).append(comment)
    _write_bundle(bundle)
    return comment


def _all_bundles() -> list[dict]:
    if not bundles_dir().is_dir():
        return []
    items = []
    for path in bundles_dir().glob("*.json"):
        try:
            items.append(json.loads(path.read_text(encoding="utf-8")))
        except (OSError, ValueError):
            continue
    return items


def feed_items() -> list[dict]:
    bundles = _all_bundles()
    skill_likes: dict[str, int] = {}
    for bundle in bundles:
        if bundle.get("liked"):
            skill_likes[bundle["skill"]] = skill_likes.get(bundle["skill"], 0) + 1
    current = datetime.now(timezone.utc)
    items = []
    for bundle in bundles:
        scenes = bundle.get("scenes") or []
        created = datetime.fromisoformat(bundle["created_at"])
        if created.tzinfo is None:
            created = created.replace(tzinfo=timezone.utc)
        age_hours = max(0.0, (current - created).total_seconds() / 3600)
        likes = 1 if bundle.get("liked") else 0
        score = 5 * skill_likes.get(bundle["skill"], 0) + 2 * likes - 0.05 * age_hours
        faux_count = len(bundle.get("faux_comments") or [])
        user_count = len(bundle.get("comments") or [])
        items.append({
            "bundle_id": bundle["id"],
            "topic_id": bundle.get("topic_id", bundle["id"]),
            "chapter_ref": bundle.get("chapter_ref", "Library"),
            "library_title": bundle.get("library_title", "Study Library"),
            "library_tokens": bundle.get("library_tokens", 0),
            "library_sources": bundle.get("library_sources", 0),
            "title": bundle["title"],
            "topic_title": bundle.get("topic_title"),
            "concept_summary": bundle.get("concept_summary"),
            "faux_comments": bundle.get("faux_comments") or [],
            "faux_comment_count": faux_count,
            "comment_count": faux_count + user_count,
            "skill": bundle["skill"],
            "voice": bundle.get("voice") or "",
            "scene_count": len(scenes),
            "duration": round(sum(float(scene.get("duration") or 0) for scene in scenes), 2),
            "likes": likes,
            "usage": bundle.get("usage"),
            "score": round(score, 3),
            "created_at": bundle["created_at"],
        })
    items.sort(key=lambda item: (item["created_at"], item["bundle_id"]))
    return items
