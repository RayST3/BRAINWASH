"""Reel bundle files on disk: save, read, likes, comments and feed ranking."""

import json
from datetime import datetime, timezone
from pathlib import Path

from . import agents
from .records import now


def bundles_dir() -> Path:
    return agents.database_path().parent / "bundles"


def bundle_path(insight_id: str) -> Path:
    return bundles_dir() / f"{insight_id}.json"


def save_bundle(
    pack: dict | None,
    insight: dict,
    title: str,
    scenes: list[dict],
    usage: dict | None = None,
    html: str | None = None,
) -> dict:
    record = {
        "id": insight["id"],
        "insight_id": insight["id"],
        "pack_id": insight["pack_id"],
        "pack_title": pack["title"] if pack else None,
        "pack_tokens": (
            (pack.get("analyst_usage") or {}).get("input_tokens")
            or (pack.get("corpus") or {}).get("tokens", 0)
        ) if pack else 0,
        "pack_sources": len(pack["sources"]) if pack else 0,
        "title": title,
        "insight_title": insight["title"],
        "insight_kind": insight["insight_kind"],
        "summary": insight["summary"],
        "receipts": insight["receipts"],
        "skill": insight["skill"],
        "html": html,
        "scenes": scenes,
        "usage": usage,
        "liked": False,
        "comments": [],
        "created_at": now(),
    }
    path = bundle_path(insight["id"])
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(record), encoding="utf-8")
    return record


def get_bundle(insight_id: str) -> dict | None:
    path = bundle_path(insight_id)
    if not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def delete_bundle(insight_id: str) -> None:
    bundle_path(insight_id).unlink(missing_ok=True)


def _write_bundle(bundle: dict) -> None:
    bundle_path(bundle["id"]).write_text(json.dumps(bundle), encoding="utf-8")


def toggle_like(insight_id: str) -> bool:
    bundle = get_bundle(insight_id)
    if bundle is None:
        return False
    bundle["liked"] = not bundle.get("liked", False)
    _write_bundle(bundle)
    return bundle["liked"]


def add_comment(insight_id: str, question: str, answer: str, usage: dict | None = None) -> dict:
    bundle = get_bundle(insight_id)
    if bundle is None:
        raise ValueError("Bundle not found")
    comment = {"question": question, "answer": answer, "usage": usage, "created_at": now()}
    bundle.setdefault("comments", []).append(comment)
    _write_bundle(bundle)
    return comment


def _all_bundles() -> list[dict]:
    if not bundles_dir().is_dir():
        return []
    bundles = []
    for path in bundles_dir().glob("*.json"):
        try:
            bundles.append(json.loads(path.read_text(encoding="utf-8")))
        except (OSError, ValueError):
            continue
    return bundles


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
        items.append({
            "bundle_id": bundle["id"],
            "insight_id": bundle["insight_id"],
            "pack_id": bundle["pack_id"],
            "pack_title": bundle.get("pack_title"),
            "pack_tokens": bundle.get("pack_tokens", 0),
            "pack_sources": bundle.get("pack_sources", 0),
            "title": bundle["title"],
            "insight_title": bundle.get("insight_title"),
            "insight_kind": bundle.get("insight_kind"),
            "summary": bundle.get("summary"),
            "receipt_count": len(bundle.get("receipts") or []),
            "filename": (bundle.get("receipts") or [{}])[0].get("source"),
            "skill": bundle["skill"],
            "scene_count": len(scenes),
            "duration": round(sum(float(scene.get("duration") or 0) for scene in scenes), 2),
            "likes": likes,
            "comment_count": len(bundle.get("comments") or []),
            "usage": bundle.get("usage"),
            "score": round(score, 3),
            "created_at": bundle["created_at"],
        })
    items.sort(key=lambda item: item["score"], reverse=True)
    return items
