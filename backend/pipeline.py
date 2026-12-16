"""Generation orchestration: analyst pass, parallel reel workers, doubts and DMs."""

import asyncio
import logging
import random

from agno.exceptions import ModelProviderError
from agno.run.base import RunStatus

from . import agents, bundles, corpus, records, tools
from .schemas import InsightList, Reel

logger = logging.getLogger(__name__)

ANALYST_TASK = (
    "Cross-examine the entire pack above and return the structured insight list. "
    "Only findings that require holding the whole pack in memory at once."
)

_reel_semaphore = asyncio.Semaphore(6)
_tasks: set[asyncio.Task] = set()
_subscribers: set[asyncio.Queue] = set()


# --- Live events -----------------------------------------------------------

def subscribe() -> asyncio.Queue:
    queue: asyncio.Queue = asyncio.Queue(maxsize=256)
    _subscribers.add(queue)
    return queue


def unsubscribe(queue: asyncio.Queue) -> None:
    _subscribers.discard(queue)


def publish(event: dict) -> None:
    for queue in list(_subscribers):
        try:
            queue.put_nowait(event)
        except asyncio.QueueFull:
            pass


def _spawn(coro) -> asyncio.Task:
    task = asyncio.create_task(coro)
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)
    return task


def schedule_pack(pack_id: str) -> None:
    _spawn(process_pack(pack_id))


def schedule_insight(insight_id: str) -> None:
    _spawn(generate_reel(insight_id))


# --- Helpers ---------------------------------------------------------------

async def _run_agent(agent, *args, **kwargs):
    run = await agent.arun(*args, **kwargs)
    status = getattr(run, "status", None)
    if status is not None and status != RunStatus.completed:
        cause = getattr(run, "error_cause", None)
        message = f"Savant run ended with {status}: {cause or 'no details'}"
        transient = any(marker in message.lower() for marker in agents.TRANSIENT_MARKERS)
        raise ModelProviderError(message=message, status_code=503 if transient else 400)
    if run.content is None:
        raise ModelProviderError(message="Savant returned an empty response")
    return run


def _usage(run) -> dict | None:
    metrics = getattr(run, "metrics", None)
    if metrics is None:
        return None
    keys = ("input_tokens", "cache_read_tokens", "cache_write_tokens", "output_tokens", "reasoning_tokens", "total_tokens")
    usage = {key: int(getattr(metrics, key, 0) or 0) for key in keys}
    return usage if any(usage.values()) else None


def _validate_scenes(reel: Reel) -> list[dict]:
    if not reel.scenes:
        raise ValueError("The reel agent returned no scenes")
    scenes = []
    for scene in reel.scenes[:4]:
        if not scene.narration.strip() or not scene.html.strip():
            raise ValueError("A scene is missing narration or HTML")
        scenes.append({
            "narration": scene.narration.strip(),
            "html": scene.html,
            "duration": max(1.0, min(120.0, float(scene.duration))),
        })
    return scenes


def _insight_prompt(insight: dict) -> str:
    receipts = "\n".join(
        f'- {receipt["source"]} | {receipt["location"]}: "{receipt["quote"]}"'
        for receipt in insight["receipts"]
    )
    return (
        f"Insight kind: {insight['insight_kind']}\n"
        f"Title: {insight['title']}\n"
        f"Summary: {insight['summary']}\n\n"
        f"Receipts (verbatim):\n{receipts}\n\n"
        "Create the reel now. Keep source names and locations visible on screen."
    )


# --- Generation ------------------------------------------------------------

async def _prepare_uploads(pack: dict) -> None:
    for source in pack["sources"]:
        path = records.get_source_path(pack["id"], source["filename"])
        if path is None:
            continue
        suffix = path.suffix.lower()
        if suffix in corpus.TEXT_EXTENSIONS or suffix in corpus.IMAGE_EXTENSIONS:
            continue
        try:
            await asyncio.to_thread(records.ensure_uploaded, pack["id"], source["filename"])
        except (records.ProviderFileError, TimeoutError):
            logger.warning("Savant did not finish processing %s; extracting its text locally", source["filename"])
            converted = await asyncio.to_thread(records.convert_to_text, pack["id"], source["filename"])
            publish({
                "type": "source_converted",
                "pack_id": pack["id"],
                "filename": converted,
            })


async def process_pack(pack_id: str) -> None:
    pack = records.get_pack(pack_id)
    if pack is None:
        return
    try:
        agents.require_api_key()
        if not pack["sources"]:
            raise ValueError("This pack has no sources")
        publish({"type": "pack_uploading", "pack_id": pack_id})
        await _prepare_uploads(pack)
        pack = records.get_pack(pack_id)
        agent = agents.analyst_agent(pack_id)
        prompt, files, images = corpus.corpus_payload(pack, ANALYST_TASK)
        run = await agents.with_backoff(lambda: _run_agent(agent, prompt, files=files, images=images))
        result = run.content
        if not isinstance(result, InsightList) or not 1 <= len(result.insights) <= 12:
            raise ValueError("The analyst returned no insights")
        for insight in result.insights:
            if not insight.receipts or any(
                not r.source.strip() or not r.location.strip() or not r.quote.strip()
                for r in insight.receipts
            ):
                raise ValueError("An insight is missing verbatim receipts")
        saved = records.replace_insights(pack_id, [insight.model_dump() for insight in result.insights])
        records.update_pack(
            pack_id,
            title=(result.pack_title or pack["title"]).strip()[:120],
            analyst_usage=_usage(run),
        )
    except Exception as exc:
        logger.exception("Pack analysis failed for %s", pack_id)
        records.set_pack_status(pack_id, "failed", str(exc))
        publish({"type": "pack_failed", "pack_id": pack_id, "error": str(exc)})
        return

    records.set_pack_status(pack_id, "generating")
    publish({
        "type": "insights_ready",
        "pack_id": pack_id,
        "insights": [{"id": insight["id"], "title": insight["title"], "kind": insight["insight_kind"]} for insight in saved],
    })
    await asyncio.gather(*(generate_reel(insight["id"]) for insight in saved))


async def generate_reel(insight_id: str) -> None:
    insight = records.get_insight(insight_id)
    if insight is None:
        return
    skill = random.choice(tools.available_skills())
    records.set_insight_skill(insight_id, skill)
    records.set_insight_status(insight_id, "generating")
    publish({
        "type": "reel_started",
        "insight_id": insight_id,
        "pack_id": insight["pack_id"],
        "title": insight["title"],
        "skill": skill,
    })
    try:
        agents.require_api_key()
        run = None
        scenes = None
        last_error: Exception | None = None
        for attempt in range(2):
            agent = agents.reel_agent(skill, insight_id)
            prompt = _insight_prompt(insight)
            if attempt:
                prompt += (
                    "\n\nYour previous response was invalid. Return 1-4 complete scenes, "
                    "each with narration, a full HTML document and a duration."
                )
            async with _reel_semaphore:
                attempt_run = await agents.with_backoff(lambda: _run_agent(agent, prompt))
            try:
                reel = attempt_run.content
                if not isinstance(reel, Reel):
                    raise ValueError("The reel agent returned an invalid response")
                scenes = _validate_scenes(reel)
                run = attempt_run
                break
            except ValueError as exc:
                last_error = exc
                logger.warning("Reel attempt %d for %s was invalid: %s", attempt + 1, insight_id, exc)
        if run is None or scenes is None:
            raise last_error or ValueError("The reel agent returned no scenes")
        bundles.save_bundle(records.get_pack(insight["pack_id"]), insight, run.content.title, scenes, _usage(run))
        records.set_insight_status(insight_id, "ready")
        publish({
            "type": "reel_ready",
            "insight_id": insight_id,
            "pack_id": insight["pack_id"],
            "bundle_id": insight_id,
            "skill": skill,
        })
    except Exception as exc:
        logger.exception("Reel generation failed for %s", insight_id)
        records.set_insight_status(insight_id, "failed", str(exc))
        publish({
            "type": "reel_failed",
            "insight_id": insight_id,
            "pack_id": insight["pack_id"],
            "error": str(exc),
        })
    finally:
        _refresh_pack(insight["pack_id"])


def _refresh_pack(pack_id: str) -> None:
    insights = records.list_insights(pack_id)
    if not insights or any(insight["status"] in {"queued", "generating"} for insight in insights):
        return
    pack = records.get_pack(pack_id)
    if pack is None or pack["status"] == "ready":
        return
    if any(insight["status"] == "ready" for insight in insights):
        records.set_pack_status(pack_id, "ready")
        publish({"type": "pack_ready", "pack_id": pack_id})
    else:
        records.set_pack_status(pack_id, "failed", "All reels failed")
        publish({"type": "pack_failed", "pack_id": pack_id, "error": "All reels failed"})


# --- Doubts and DMs --------------------------------------------------------

async def answer_doubt(bundle_id: str, question: str) -> tuple[str, dict | None]:
    bundle = bundles.get_bundle(bundle_id)
    pack = records.get_pack(bundle["pack_id"]) if bundle else None
    if pack is None:
        raise ValueError("Pack not found")
    agents.require_api_key()
    await _prepare_uploads(pack)
    agent = agents.doubt_agent(bundle_id, pack["id"])
    prompt = (
        f'Viewer question about the reel "{bundle["title"]}": {question}\n\n'
        "Answer from the full pack above."
    )
    prompt, files, images = corpus.corpus_payload(pack, prompt)
    run = await agents.with_backoff(lambda: _run_agent(agent, prompt, files=files, images=images))
    return str(run.content or "").strip(), _usage(run)


async def answer_dm(thread_id: str, question: str) -> dict:
    thread = records.get_dm(thread_id)
    if thread is None:
        raise ValueError("Thread not found")
    agents.require_api_key()
    for pack in records.list_packs():
        await _prepare_uploads(pack)
    history = "\n".join(
        f'{message["role"]}: {message["text"]}' for message in (thread.get("messages") or [])[-6:]
    )
    prompt = f"Recent conversation:\n{history}\n\nUser message: {question}" if history else f"User message: {question}"
    prompt, files, images = corpus.library_payload(prompt)
    agent = agents.dm_agent(thread_id)
    run = await agents.with_backoff(lambda: _run_agent(agent, prompt, files=files, images=images))
    answer = str(run.content or "").strip()
    usage = _usage(run)
    records.append_dm_message(thread_id, {"role": "user", "text": question, "created_at": records.now()})
    records.append_dm_message(thread_id, {"role": "assistant", "text": answer, "usage": usage, "created_at": records.now()})
    return {"question": question, "answer": answer, "usage": usage, "created_at": records.now()}


# --- Housekeeping ----------------------------------------------------------

def delete_pack(pack_id: str) -> None:
    for insight in records.list_insights(pack_id):
        bundles.delete_bundle(insight["id"])
        records.delete_record(insight["id"])
    records.delete_provider_files(pack_id)
    records.delete_record(pack_id)
    records.delete_source(pack_id)


def recover_stale() -> None:
    for pack in records.list_packs():
        insights = records.list_insights(pack["id"])
        for insight in insights:
            if insight["status"] == "generating":
                records.set_insight_status(insight["id"], "failed", "Interrupted by a server restart")
        if pack["status"] == "processing":
            records.set_pack_status(pack["id"], "failed", "Interrupted by a server restart")
        elif pack["status"] == "generating" and all(
            insight["status"] in {"failed", "ready"} for insight in insights
        ):
            _refresh_pack(pack["id"])

