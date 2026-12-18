"""Generation orchestration: whole-library curriculum pass, parallel reel workers, doubts and DMs."""

import asyncio
import logging
import os
import random
import re
import time
import uuid

from agno.exceptions import ModelProviderError
from agno.run.base import RunStatus

from . import agents, bundles, corpus, narration, notifications, records, tools, verifier
from .schemas import CurriculumOutline, CurriculumPlan, GroundedReelScript, ReelScript

logger = logging.getLogger(__name__)

CURRICULUM_TASK = (
    "Read the entire library above once and build a complete CurriculumPlan of 12 to 24 concrete teaching reel topics "
    "spanning all chapters and sources (each with chapter_ref, title, concept_summary, 3-5 extracted key_facts, "
    "and 1-2 cross-library faux_comments with verbatim receipts), plus a natural subject-based library_title."
)
PDF_DIRECT_UPLOAD_BYTES = 4 * 1024 * 1024

_reel_semaphore = asyncio.Semaphore(4)
_html_semaphore = asyncio.Semaphore(max(1, int(os.environ.get("REEL_HTML_CONCURRENCY", "4"))))
_last_html_request_at: float = 0.0
_tasks: set[asyncio.Task] = set()
_library_task: asyncio.Task | None = None
_topic_tasks: dict[str, asyncio.Task] = {}
_pipeline_epoch: int = 0
_topic_epochs: dict[str, int] = {}
_subscribers: set[asyncio.Queue] = set()


def initial_batch_size() -> int:
    return max(1, int(os.environ.get("INITIAL_REEL_BATCH", "4")))


async def _pace_html_request() -> None:
    """Optional pacing interval between HTML model calls when REEL_HTML_MIN_INTERVAL_S > 0."""
    global _last_html_request_at
    interval = float(os.environ.get("REEL_HTML_MIN_INTERVAL_S", "0"))
    if interval > 0 and _last_html_request_at > 0:
        remaining = interval - (time.monotonic() - _last_html_request_at)
        if remaining > 0:
            await asyncio.sleep(remaining)
    _last_html_request_at = time.monotonic()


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


def _idle_or_ready_status(topics: list[dict] | None = None) -> str:
    topics = records.list_topics() if topics is None else topics
    return "ready" if any(t["status"] == "ready" for t in topics) else "idle"


def schedule_library() -> None:
    global _library_task, _pipeline_epoch
    _pipeline_epoch += 1
    epoch = _pipeline_epoch
    if _library_task is not None and not _library_task.done():
        _library_task.cancel()
    for tid, running in list(_topic_tasks.items()):
        _topic_epochs[tid] = _topic_epochs.get(tid, 0) + 1
        if not running.done():
            running.cancel()
        _topic_tasks.pop(tid, None)
    task = _spawn(sync_library(_epoch=epoch))
    _library_task = task

    def _clear(done_task: asyncio.Task) -> None:
        global _library_task
        if _library_task is done_task:
            _library_task = None

    task.add_done_callback(_clear)


def schedule_topic(topic_id: str, skill: str | None = None) -> asyncio.Task:
    prior = _topic_tasks.get(topic_id)
    if prior is not None and not prior.done():
        prior.cancel()
    token = _topic_epochs.get(topic_id, 0) + 1
    _topic_epochs[topic_id] = token
    task = _spawn(generate_reel(topic_id, skill=skill, _epoch=_pipeline_epoch, _topic_token=token))
    _topic_tasks[topic_id] = task

    def _clear(done_task: asyncio.Task) -> None:
        if _topic_tasks.get(topic_id) is done_task:
            _topic_tasks.pop(topic_id, None)

    task.add_done_callback(_clear)
    return task


def schedule_unverified_audit() -> None:
    _spawn(verify_and_retry_unverified())


def schedule_batch(count: int = 4, skill: str | None = None) -> list[str]:
    pending = [topic for topic in records.list_topics() if topic["status"] == "pending"][:count]
    if not pending:
        return []
    records.set_library_status("generating")
    for topic in pending:
        records.set_topic_status(topic["id"], "queued")
        schedule_topic(topic["id"], skill=skill)
    return [topic["id"] for topic in pending]


def schedule_topics(topic_ids: list[str], skill: str | None = None) -> list[str]:
    scheduled: list[str] = []
    for topic_id in topic_ids:
        topic = records.get_topic(topic_id)
        if topic is None or topic["status"] in {"queued", "generating"}:
            continue
        if skill:
            records.set_topic_skill(topic_id, skill)
        records.set_topic_status(topic_id, "queued")
        schedule_topic(topic_id, skill=skill)
        scheduled.append(topic_id)
    if scheduled:
        records.set_library_status("generating")
    return scheduled


def stop_topic(topic_id: str) -> bool:
    topic = records.get_topic(topic_id)
    if topic is None:
        return False
    _topic_epochs[topic_id] = _topic_epochs.get(topic_id, 0) + 1
    task = _topic_tasks.pop(topic_id, None)
    if task is not None and not task.done():
        task.cancel()
    if topic["status"] in {"queued", "generating"}:
        records.set_topic_status(topic_id, "pending", None)
    publish({"type": "topic_cancelled", "topic_id": topic_id})
    topics = records.list_topics()
    if not any(t["status"] in {"queued", "generating"} for t in topics) and (
        _library_task is None or _library_task.done()
    ):
        state = records.get_library_state()
        if state["status"] == "generating":
            records.set_library_status(_idle_or_ready_status(topics), None)
        publish({"type": "generation_stopped"})
    return True


def stop_generation() -> None:
    global _library_task, _pipeline_epoch
    _pipeline_epoch += 1
    if _library_task is not None and not _library_task.done():
        _library_task.cancel()
    _library_task = None
    for tid, task in list(_topic_tasks.items()):
        _topic_epochs[tid] = _topic_epochs.get(tid, 0) + 1
        if not task.done():
            task.cancel()
        _topic_tasks.pop(tid, None)
    topics = records.list_topics()
    for topic in topics:
        if topic["status"] in {"queued", "generating"}:
            records.set_topic_status(topic["id"], "pending", None)
    state = records.get_library_state()
    if state["status"] in {"processing", "generating"}:
        records.set_library_status(_idle_or_ready_status(records.list_topics()), None)
    publish({"type": "generation_stopped"})


# --- Helpers ---------------------------------------------------------------

async def _run_agent(agent, *args, label: str = "agent", on_progress=None, on_delta=None, **kwargs):
    started = time.perf_counter()
    result = agent.arun(*args, stream=True, yield_run_output=True, **kwargs)
    if hasattr(result, "__aiter__"):
        run = None
        last = None
        streamed_chars = 0
        last_log = started
        last_emit = started

        async def _consume():
            nonlocal run, last, streamed_chars, last_log, last_emit
            async for item in result:
                last = item
                if type(item).__name__ == "RunContentEvent" and getattr(item, "content", None):
                    chunk = str(item.content)
                    streamed_chars += len(chunk)
                    if on_delta:
                        on_delta(chunk)
                now_t = time.perf_counter()
                if now_t - last_log >= 10.0:
                    if streamed_chars:
                        logger.info("[%s] streaming output (%d chars, %.0fs)...", label, streamed_chars, now_t - started)
                    else:
                        logger.info("[%s] reasoning / reading (%.0fs)...", label, now_t - started)
                    last_log = now_t
                if on_progress and now_t - last_emit >= 3.0:
                    on_progress(streamed_chars, now_t - started)
                    last_emit = now_t
                if getattr(item, "status", None) is not None or getattr(item, "run_id", None) is not None:
                    run = item

        consumer = asyncio.create_task(_consume())
        try:
            while not consumer.done():
                done, _ = await asyncio.wait({consumer}, timeout=3.5)
                if not done:
                    now_t = time.perf_counter()
                    if now_t - last_log >= 9.5:
                        if streamed_chars:
                            logger.info("[%s] streaming output (%d chars, %.0fs)...", label, streamed_chars, now_t - started)
                        else:
                            logger.info("[%s] waiting on model (%.0fs)...", label, now_t - started)
                        last_log = now_t
                    if on_progress and now_t - last_emit >= 3.0:
                        on_progress(streamed_chars, now_t - started)
                        last_emit = now_t
            await consumer
        finally:
            if not consumer.done():
                consumer.cancel()
        run = run or last
    else:
        run = await result
        if on_delta and getattr(run, "content", None):
            on_delta(str(run.content))
    status = getattr(run, "status", None)
    is_error_event = getattr(run, "event", None) == "RunError"
    if is_error_event or (status is not None and status != RunStatus.completed):
        cause = getattr(run, "error_cause", None)
        if not cause and isinstance(getattr(run, "content", None), str):
            cause = run.content.strip()
        message = f"Model run ended with {status or 'error'}: {cause or 'no details'}"
        transient = any(marker in message.lower() for marker in agents.TRANSIENT_MARKERS)
        raise ModelProviderError(message=message, status_code=503 if transient else 400)
    if getattr(run, "content", None) is None:
        raise ModelProviderError(message="Model returned an empty response", status_code=400)
    usage = _usage(run)
    model_obj = getattr(agent, "model", None)
    used_model = getattr(run, "model", None) or getattr(model_obj, "id", None) or "unknown"
    used_provider = getattr(run, "model_provider", None) or (type(model_obj).__name__ if model_obj else "unknown")
    logger.info(
        "[%s] finished in %.1fs model=%s (%s)%s",
        label,
        time.perf_counter() - started,
        used_model,
        used_provider,
        f" (in={usage['input_tokens']}, cached={usage['cache_read_tokens']}, out={usage['output_tokens']}, reasoning={usage['reasoning_tokens']})" if usage else "",
    )
    return run


def _usage(run) -> dict | None:
    metrics = getattr(run, "metrics", None)
    if metrics is None:
        return None
    keys = ("input_tokens", "cache_read_tokens", "cache_write_tokens", "output_tokens", "reasoning_tokens", "total_tokens")
    usage = {key: int(getattr(metrics, key, 0) or 0) for key in keys}
    return usage if any(usage.values()) else None


def _merge_usage(*usages: dict | None) -> dict | None:
    merged: dict[str, int] = {}
    for usage in usages:
        if not usage:
            continue
        for key, value in usage.items():
            merged[key] = merged.get(key, 0) + int(value or 0)
    return merged or None


async def _measure_beat_duration(text: str, voice: str | None = None) -> float:
    try:
        wav = await asyncio.to_thread(narration.synthesize, text, voice)
        return round(max(2.5, narration.wav_duration(wav) + 0.35), 2)
    except Exception as exc:
        logger.warning("Pocket TTS timing fallback (%s)", exc)
        return round(max(3.0, len(text.split()) / 2.4 + 0.6), 2)


def _extract_html(raw: str) -> str:
    text = (raw or "").strip()
    fence = re.search(r"```(?:html)?\s*(<!doctype[\s\S]*?</html>|<html[\s\S]*?</html>)\s*```", text, re.IGNORECASE)
    if fence:
        return fence.group(1).strip()
    doc = re.search(r"(<!doctype[\s\S]*?</html>|<html[\s\S]*?</html>)", text, re.IGNORECASE)
    return doc.group(1).strip() if doc else text


def _validate_html(raw: str) -> str:
    html = _extract_html(raw)
    lower = html.lower()
    if len(html) < 200 or ("<html" not in lower and "<!doctype" not in lower) or "</html>" not in lower:
        raise ValueError("Returned HTML is incomplete or truncated")
    if "<script" not in lower:
        raise ValueError("Returned HTML has no <script> animation block")
    if "renderat" not in lower:
        raise ValueError("Returned HTML must define window.renderAt(time)")
    if "message" not in lower:
        raise ValueError("Returned HTML must listen for postMessage seek events")
    external_urls = re.findall(
        r"""(?:src|href|fetch)\s*\(\s*["'](https?://[^"']+)|(?:src|href)\s*=\s*["'](https?://[^"']+)|url\(\s*["']?(https?://[^"')]+)|@import\s+["'](https?://[^"']+)""",
        html,
        re.IGNORECASE,
    )
    for groups in external_urls:
        url = next((item for item in groups if item), "")
        if url and not url.startswith(("http://www.w3.org/", "https://www.w3.org/")):
            raise ValueError(f"External URL not allowed in sandboxed scene: {url}")
    available = set(tools.animation_assets())
    for asset_name in re.findall(r"/api/animation-assets/([A-Za-z0-9._-]+)", html):
        if asset_name not in available:
            raise ValueError(f"Unknown animation asset referenced: {asset_name}")
    return html


def _seeded_script_prompt(topic: dict, skill: str) -> str:
    facts = "\n".join(f"- {fact}" for fact in (topic.get("key_facts") or []))
    return (
        f"Chapter / Source: {topic.get('chapter_ref', 'Library')}\n"
        f"Topic: {topic['title']}\n"
        f"Core concept & intuition: {topic['concept_summary']}\n\n"
        f"Extracted library key facts (use accurately):\n{facts}\n\n"
        f"Selected animation skill: {skill}.\n"
        "Turn this into an entertaining 3-to-4 beat ReelScript (title + beats with narration and visual_cue)."
    )


def _script_prompt(topic: dict, skill: str) -> str:
    facts = "\n".join(f"- {fact}" for fact in (topic.get("key_facts") or []))
    facts_block = f"\nSeeded facts to incorporate if helpful:\n{facts}\n" if facts else ""
    return (
        f"Chapter / Source: {topic.get('chapter_ref', 'Library')}\n"
        f"Topic: {topic['title']}\n"
        f"Core concept & intuition: {topic['concept_summary']}\n"
        f"{facts_block}\n"
        f"Selected animation skill: {skill}.\n"
        "Extract 3-5 concrete key_facts and 1-2 cross-library faux_comments with verbatim receipts directly from the "
        "library above, and write an entertaining hook-and-metaphor 3-to-4 beat GroundedReelScript now."
    )


def _html_prompt(topic: dict, title: str, scenes: list[dict]) -> str:
    facts = "\n".join(f"- {fact}" for fact in (topic.get("key_facts") or []))
    total_duration = round(sum(scene["duration"] for scene in scenes), 2)
    timeline = "\n".join(
        f"- Beat {idx + 1} [{scene['start']:.2f}s -> {scene['start'] + scene['duration']:.2f}s] "
        f"({scene['duration']:.2f}s): {scene['visual_cue']} | Voiceover: \"{scene['narration']}\""
        for idx, scene in enumerate(scenes)
    )
    return (
        f"Reel title: {title}\n"
        f"Topic scope: {topic.get('chapter_ref', 'Library')}\n"
        f"Total duration: {total_duration:.2f}s\n\n"
        f"Beat schedule (sync window.renderAt(time) to these exact timestamps):\n{timeline}\n\n"
        f"Key facts to visualize accurately (keep labels crisp, 2-5 words):\n{facts}\n\n"
        "Layout requirement: Place ALL foreground graphics, tables, HUD elements, and labels strictly inside the mobile-portrait "
        "safe center stage (top 23%..75%, left 6%..80%; SVG x=44..580, y=295..965). Do NOT draw duplicate top headers, timers, "
        "or bottom captions/subtitles. Write the complete self-contained HTML document now."
    )


# --- Generation ------------------------------------------------------------

async def _prepare_document(doc: dict) -> None:
    doc_id = doc["id"]
    filename = doc["filename"]
    path = records.get_source_path(filename)
    if path is None:
        return
    suffix = path.suffix.lower()
    if suffix in corpus.IMAGE_EXTENSIONS:
        return
    if suffix == ".pdf" and path.stat().st_size > PDF_DIRECT_UPLOAD_BYTES:
        try:
            size_mb = path.stat().st_size / (1024 * 1024)
            logger.info("[library] Extracting text from %s (%.1f MB)...", filename, size_mb)
            publish({
                "type": "library_progress",
                "phase": "prepare",
                "stage": f"Extracting text from {filename} ({size_mb:.1f} MB)...",
            })
            t0 = time.perf_counter()
            filename = await asyncio.to_thread(records.convert_to_text, doc_id)
            path = records.get_source_path(filename)
            suffix = ".txt"
            logger.info("[library] Extracted %s in %.1fs", filename, time.perf_counter() - t0)
            publish({"type": "source_converted", "filename": filename})
        except Exception as exc:
            logger.warning("Local PDF extraction failed for %s (%s); trying provider upload", filename, exc)
    if path is None:
        return
    if suffix in corpus.TEXT_EXTENSIONS and path.stat().st_size <= corpus.INLINE_TEXT_BYTES:
        return
    try:
        logger.info("[library] Uploading %s to Savant Files API...", filename)
        publish({
            "type": "library_progress",
            "phase": "prepare",
            "stage": f"Uploading {filename} to Savant Files API...",
        })
        t0 = time.perf_counter()
        await asyncio.to_thread(records.ensure_uploaded, doc_id)
        logger.info("[library] Ready on Savant Files API: %s (%.1fs)", filename, time.perf_counter() - t0)
    except (records.ProviderFileError, TimeoutError):
        if suffix != ".pdf":
            raise
        logger.warning("Savant did not finish processing %s; extracting its text locally", filename)
        publish({
            "type": "library_progress",
            "phase": "prepare",
            "stage": f"Extracting text locally from {filename}...",
        })
        converted = await asyncio.to_thread(records.convert_to_text, doc_id)
        publish({"type": "source_converted", "filename": converted})
        converted_path = records.get_source_path(converted)
        if converted_path and converted_path.stat().st_size > corpus.INLINE_TEXT_BYTES:
            logger.info("[library] Uploading extracted %s to Savant Files API...", converted)
            await asyncio.to_thread(records.ensure_uploaded, doc_id)


async def _prepare_uploads() -> None:
    docs = records.list_documents()
    if docs:
        await asyncio.gather(*(_prepare_document(doc) for doc in docs))


async def sync_library(_epoch: int | None = None) -> None:
    run_epoch = _pipeline_epoch if _epoch is None else _epoch
    docs = records.list_documents()
    if not docs:
        if run_epoch == _pipeline_epoch:
            records.set_library_status("idle", None)
        return
    if run_epoch != _pipeline_epoch:
        return
    records.set_library_status("processing", None)
    try:
        agents.require_api_key()
        logger.info("[library] Preparing %d document(s)...", len(docs))
        publish({
            "type": "library_uploading",
            "phase": "prepare",
            "stage": f"Preparing {len(docs)} source document{'s' if len(docs) == 1 else ''}...",
        })
        await _prepare_uploads()
        stats = records.library_stats()
        agent = agents.curriculum_agent(uuid.uuid4().hex[:8])
        prompt, files, images = await asyncio.to_thread(corpus.library_payload, CURRICULUM_TASK)
        logger.info(
            "[library] Mapping curriculum outline across full library (~%d text tokens, %d file(s), %d image(s))...",
            stats["tokens"], len(files), len(images),
        )
        scope_parts = []
        if stats["tokens"]:
            scope_parts.append(f"~{stats['tokens']:,} text tokens")
        if files:
            scope_parts.append(f"{len(files)} full PDF/file{'s' if len(files) == 1 else ''}")
        if images:
            scope_parts.append(f"{len(images)} image{'s' if len(images) == 1 else ''}")
        scope_label = " + ".join(scope_parts) or "library"

        publish({
            "type": "library_progress",
            "phase": "curriculum",
            "stage": "SubQ Savant is reading your entire library in memory (0 RAG)...",
            "detail": f"Context loaded: {scope_label}",
        })

        def _curriculum_heartbeat(chars: int, elapsed_s: float) -> None:
            detail = (
                f"Writing topic roadmap ({chars:,} chars · {elapsed_s:.0f}s)"
                if chars
                else f"Reading {scope_label} and connecting chapters ({elapsed_s:.0f}s)"
            )
            publish({
                "type": "library_progress",
                "phase": "curriculum",
                "stage": "Mapping curriculum & cross-library links...",
                "detail": detail,
            })

        run = await agents.with_backoff(
            lambda: _run_agent(agent, prompt, files=files, images=images, label="curriculum", on_progress=_curriculum_heartbeat)
        )
        if run_epoch != _pipeline_epoch:
            raise asyncio.CancelledError
        result = run.content
        if not isinstance(result, (CurriculumOutline, CurriculumPlan)) or not result.topics:
            raise ValueError("Savant returned no curriculum topics")
        for topic in result.topics:
            if not topic.title.strip() or not topic.concept_summary.strip():
                raise ValueError("A curriculum topic is missing title or summary")
            if isinstance(result, CurriculumPlan) and not getattr(topic, "key_facts", None):
                raise ValueError("A curriculum topic is missing key facts")
        saved = records.replace_topics(
            [topic.model_dump() for topic in result.topics],
            initial_batch=initial_batch_size(),
        )
        records.update_library_state(
            title=(result.library_title or "Study Library").strip()[:120],
            curriculum_usage=_usage(run),
        )
    except asyncio.CancelledError:
        if run_epoch == _pipeline_epoch:
            state = records.get_library_state()
            if state["status"] == "processing":
                records.set_library_status(_idle_or_ready_status(), None)
        raise
    except Exception as exc:
        logger.exception("Library curriculum pass failed")
        records.set_library_status("failed", str(exc))
        publish({"type": "library_failed", "error": str(exc)})
        return

    queued = [topic for topic in saved if topic["status"] == "queued"]
    if not queued:
        if run_epoch == _pipeline_epoch:
            _refresh_library()
        return
    if run_epoch != _pipeline_epoch:
        return
    logger.info("[library] Mapped %d topics; generating first %d reels...", len(saved), len(queued))
    records.set_library_status("generating")
    publish({
        "type": "library_progress",
        "phase": "reels",
        "stage": f"Mapped {len(saved)} topics — producing first {len(queued)} reels...",
        "detail": f"0 of {len(queued)} reels ready",
    })
    publish({
        "type": "curriculum_ready",
        "topic_count": len(saved),
        "queued_count": len(queued),
        "topics": [{"id": t["id"], "title": t["title"], "chapter_ref": t["chapter_ref"]} for t in saved],
    })
    notifications.schedule_push(
        "Finished reading",
        f"{len(saved)} topics mapped — generating first {len(queued)} reels",
        {"type": "curriculum_ready"},
    )
    tasks = [schedule_topic(topic["id"]) for topic in queued]
    await asyncio.gather(*tasks, return_exceptions=True)


async def generate_reel(
    topic_id: str,
    skill: str | None = None,
    _epoch: int | None = None,
    _topic_token: int | None = None,
) -> None:
    run_epoch = _pipeline_epoch if _epoch is None else _epoch

    def _is_stale() -> bool:
        if run_epoch != _pipeline_epoch:
            return True
        if _topic_token is not None and _topic_epochs.get(topic_id) != _topic_token:
            return True
        return records.get_topic(topic_id) is None

    topic = records.get_topic(topic_id)
    if topic is None or _is_stale():
        return
    short = topic_id[:8]
    skill = skill or random.choice(tools.available_skills())
    voice = narration.random_voice()
    logger.info("[reel %s] Starting (skill=%s, voice=%s): %s", short, skill, voice, topic["title"])
    records.set_topic_skill(topic_id, skill)
    records.set_topic_status(topic_id, "generating")
    publish({
        "type": "reel_started",
        "topic_id": topic_id,
        "title": topic["title"],
        "skill": skill,
        "voice": voice,
    })
    try:
        agents.require_api_key()
        seeded_facts = [fact.strip() for fact in (topic.get("key_facts") or []) if fact and fact.strip()]
        if seeded_facts:
            base_prompt = _seeded_script_prompt(topic, skill)
            files, images = [], []
            script_agent_factory = agents.reel_script_agent
        else:
            base_prompt, files, images = await asyncio.to_thread(corpus.library_payload, _script_prompt(topic, skill))
            script_agent_factory = agents.grounded_reel_script_agent
        script_run = None
        script = None
        last_error: Exception | None = None
        for attempt in range(2):
            script_agent = script_agent_factory(skill, topic_id)
            prompt = base_prompt
            if attempt:
                prompt += "\n\nYour previous response was invalid. Return 3-4 beats (each with narration and visual_cue)."
            async with _reel_semaphore:
                publish({
                    "type": "reel_progress",
                    "topic_id": topic_id,
                    "step": "script",
                    "stage": "Scripting hook & beats..." if seeded_facts else "Scripting & extracting receipts...",
                })
                attempt_run = await agents.with_backoff(
                    lambda: _run_agent(
                        script_agent,
                        prompt,
                        files=files or None,
                        images=images or None,
                        label=f"script {short}",
                        on_progress=lambda chars, sec: publish({
                            "type": "reel_progress",
                            "topic_id": topic_id,
                            "step": "script",
                            "stage": (
                                f"Scripting ({chars:,} chars, {sec:.0f}s)..."
                                if chars
                                else (f"Writing script ({sec:.0f}s)..." if seeded_facts else f"Reading cached book ({sec:.0f}s)...")
                            ),
                        }),
                    )
                )
            try:
                candidate = attempt_run.content
                if not isinstance(candidate, (GroundedReelScript, ReelScript)) or not candidate.beats:
                    raise ValueError("The reel script agent returned no beats")
                valid_beats = [b for b in candidate.beats[:4] if b.narration.strip() and b.visual_cue.strip()]
                if not valid_beats:
                    raise ValueError("Reel beats are missing narration or visual cues")
                if isinstance(candidate, GroundedReelScript):
                    key_facts = [fact.strip() for fact in (candidate.key_facts or []) if fact and fact.strip()] or list(topic.get("key_facts") or [])
                    if not key_facts:
                        raise ValueError("The reel script agent returned no key facts")
                    faux_comments = [comment.model_dump() for comment in (candidate.faux_comments or [])] or list(topic.get("faux_comments") or [])
                    records.set_topic_details(topic_id, key_facts, faux_comments)
                    topic = {**topic, "key_facts": key_facts, "faux_comments": faux_comments}
                script = candidate
                script.beats = valid_beats
                script_run = attempt_run
                break
            except ValueError as exc:
                last_error = exc
                logger.warning("Reel script attempt %d for %s was invalid: %s", attempt + 1, topic_id, exc)
        if script_run is None or script is None:
            raise last_error or ValueError("The reel script agent returned no beats")

        publish({
            "type": "reel_progress",
            "topic_id": topic_id,
            "step": "audio",
            "stage": "Synthesizing Pocket TTS narration...",
        })
        durations = await asyncio.gather(*(_measure_beat_duration(beat.narration.strip(), voice=voice) for beat in script.beats))
        scenes = []
        cursor = 0.0
        for beat, duration in zip(script.beats, durations):
            scenes.append({
                "narration": beat.narration.strip(),
                "visual_cue": beat.visual_cue.strip(),
                "start": round(cursor, 2),
                "duration": duration,
            })
            cursor += duration

        html_run = None
        html = None
        last_error = None
        for attempt in range(3):
            html_agent = agents.reel_html_agent(skill, topic_id)
            prompt = _html_prompt(topic, script.title.strip() or topic["title"], scenes)
            if attempt and last_error is not None:
                prompt += (
                    f"\n\nYour previous HTML failed validation ({last_error}). "
                    "Fix this so EVERY beat renders visible, animated graphics in the safe center zone throughout its timestamp window, "
                    "and return complete raw HTML."
                )
            primary_id = getattr(getattr(html_agent, "model", None), "id", "unknown")
            fallback_cfg = getattr(html_agent, "fallback_config", None)
            fallback_list = (
                (getattr(fallback_cfg, "on_error", None) if fallback_cfg else None)
                or getattr(html_agent, "fallback_models", None)
                or []
            )
            fallback_ids = [getattr(m, "id", "?") for m in fallback_list]
            async with _html_semaphore:
                await _pace_html_request()
                logger.info(
                    "[reel %s] Generating %s HTML (total %.1fs, primary=%s, fallbacks=%s)...",
                    short, skill, cursor, primary_id, ", ".join(fallback_ids) or "none",
                )
                publish({
                    "type": "reel_progress",
                    "topic_id": topic_id,
                    "step": "html",
                    "stage": f"Animating {skill} ({cursor:.0f}s)...",
                })
                attempt_run = await agents.with_backoff(
                    lambda: _run_agent(
                        html_agent,
                        prompt,
                        label=f"html {short} {skill}",
                        on_progress=lambda chars, sec: publish({
                            "type": "reel_progress",
                            "topic_id": topic_id,
                            "step": "html",
                            "stage": f"Animating {skill} ({chars:,} chars, {sec:.0f}s)..." if chars else f"Designing {skill} scene ({sec:.0f}s)...",
                        }),
                    )
                )
            try:
                candidate_html = _validate_html(str(attempt_run.content or ""))
                publish({
                    "type": "reel_progress",
                    "topic_id": topic_id,
                    "step": "verify",
                    "stage": "Verifying every beat renders...",
                })
                await verifier.verify_scenes(candidate_html, scenes)
                html = candidate_html
                html_run = attempt_run
                break
            except ValueError as exc:
                last_error = exc
                logger.warning("Reel HTML attempt %d for %s was invalid: %s", attempt + 1, topic_id, exc)
        if html_run is None or html is None:
            raise last_error or ValueError("The reel agent returned invalid HTML")

        for scene in scenes:
            scene.pop("visual_cue", None)
        if _is_stale():
            raise asyncio.CancelledError
        saved_topic = {**topic, "skill": skill, "voice": voice}
        script_usage = _usage(script_run)
        total_usage = _merge_usage(script_usage, _usage(html_run))
        bundles.save_bundle(
            records.get_library_state(),
            records.library_stats(),
            saved_topic,
            script.title.strip() or topic["title"],
            scenes,
            total_usage,
            html=html,
            verified=True,
            script_usage=script_usage,
        )
        records.set_topic_status(topic_id, "ready")
        publish({
            "type": "reel_ready",
            "topic_id": topic_id,
            "bundle_id": topic_id,
            "title": script.title.strip() or topic["title"],
            "skill": skill,
            "voice": voice,
        })
        notifications.schedule_push(
            "New reel ready",
            f"{script.title.strip() or topic['title']}",
            {"type": "reel_ready", "bundle_id": topic_id},
        )
        topics_now = records.list_topics()
        if any(t["status"] in {"queued", "generating"} for t in topics_now):
            ready_count = sum(1 for t in topics_now if t["status"] == "ready")
            active_count = sum(1 for t in topics_now if t["status"] in {"queued", "generating", "ready"})
            publish({
                "type": "library_progress",
                "phase": "reels",
                "stage": f"Generating reels ({ready_count} of {active_count} ready)...",
                "detail": f"{ready_count} of {active_count} reels ready",
            })
    except asyncio.CancelledError:
        if not _is_stale():
            current = records.get_topic(topic_id)
            if current and current["status"] in {"queued", "generating"}:
                records.set_topic_status(topic_id, "pending", None)
        raise
    except Exception as exc:
        if not _is_stale():
            logger.exception("Reel generation failed for %s", topic_id)
            records.set_topic_status(topic_id, "failed", str(exc))
            publish({
                "type": "reel_failed",
                "topic_id": topic_id,
                "error": str(exc),
            })
    finally:
        if not _is_stale():
            _refresh_library()


def _refresh_library() -> None:
    topics = records.list_topics()
    if not topics or any(topic["status"] in {"queued", "generating"} for topic in topics):
        return
    state = records.get_library_state()
    if state["status"] == "ready":
        return
    if any(topic["status"] == "ready" for topic in topics):
        records.set_library_status("ready", None)
        publish({"type": "library_ready"})
        ready_total = sum(1 for topic in topics if topic["status"] == "ready")
        notifications.schedule_push(
            "Reels ready to watch",
            f"{ready_total} reels ready in {state.get('title') or 'your library'}",
            {"type": "library_ready"},
        )
    elif any(topic["status"] == "failed" for topic in topics):
        records.set_library_status("failed", "All queued reels failed")
        publish({"type": "library_failed", "error": "All queued reels failed"})
        notifications.schedule_push(
            "Reel generation failed",
            "All queued reels failed",
            {"type": "library_failed"},
        )
    else:
        records.set_library_status("idle", None)


# --- Doubts and DMs --------------------------------------------------------

async def answer_doubt(bundle_id: str, question: str, on_delta=None) -> tuple[str, dict | None]:
    bundle = bundles.get_bundle(bundle_id)
    if bundle is None:
        raise ValueError("Bundle not found")
    agents.require_api_key()
    await _prepare_uploads()
    agent = agents.doubt_agent(bundle_id)
    prompt = (
        f'Viewer question about the reel "{bundle["title"]}" ({bundle.get("chapter_ref", "Library")}): {question}\n\n'
        "Answer directly from the full uploaded library above."
    )
    prompt, files, images = await asyncio.to_thread(corpus.library_payload, prompt)
    run = await agents.with_backoff(
        lambda: _run_agent(agent, prompt, files=files, images=images, label=f"doubt {bundle_id[:8]}", on_delta=on_delta)
    )
    answer = str(run.content or "").strip()
    usage = _usage(run)
    publish({
        "type": "comment_reply",
        "bundle_id": bundle_id,
        "title": bundle.get("title") or "Reel",
        "answer": answer[:140],
    })
    notifications.schedule_push(
        "Comment answered",
        f"{bundle.get('title') or 'Reel'}: {answer[:100]}",
        {"type": "comment_reply", "bundle_id": bundle_id},
    )
    return answer, usage


async def answer_dm(thread_id: str, question: str, on_delta=None) -> dict:
    thread = records.get_dm(thread_id)
    if thread is None:
        raise ValueError("Thread not found")
    prior_messages = (thread.get("messages") or [])[-6:]
    # Persist user turn immediately so tab switches or disconnects never lose sent messages.
    records.append_dm_message(thread_id, {"role": "user", "text": question, "created_at": records.now()})
    agents.require_api_key()
    await _prepare_uploads()
    history = "\n".join(
        f'{message["role"]}: {message["text"]}' for message in prior_messages
    )
    prompt = f"Recent conversation:\n{history}\n\nUser message: {question}" if history else f"User message: {question}"
    prompt, files, images = await asyncio.to_thread(corpus.library_payload, prompt)
    agent = agents.dm_agent(thread_id)
    run = await agents.with_backoff(
        lambda: _run_agent(agent, prompt, files=files, images=images, label=f"dm {thread_id[:8]}", on_delta=on_delta)
    )
    answer = str(run.content or "").strip()
    usage = _usage(run)
    records.append_dm_message(thread_id, {"role": "assistant", "text": answer, "usage": usage, "created_at": records.now()})
    publish({
        "type": "dm_reply",
        "thread_id": thread_id,
        "answer": answer[:140],
    })
    notifications.schedule_push(
        "Savant replied in DMs",
        answer[:140] if answer else "New reply in DMs",
        {"type": "dm_reply", "thread_id": thread_id},
    )
    return {"question": question, "answer": answer, "usage": usage, "created_at": records.now()}


# --- Housekeeping ----------------------------------------------------------

def delete_document(doc_id: str) -> None:
    had_active = (
        records.get_library_state()["status"] in {"processing", "generating"}
        or (_library_task is not None and not _library_task.done())
        or bool(_topic_tasks)
    )
    records.delete_document(doc_id)
    if not records.list_documents():
        stop_generation()
        for topic in records.list_topics():
            bundles.delete_bundle(topic["id"])
            records.delete_record(topic["id"])
        for bundle in bundles._all_bundles():
            bundles.delete_bundle(bundle["id"])
        records.update_library_state(title="Study Library", status="idle", error=None, curriculum_usage=None)
    elif had_active:
        stop_generation()


async def verify_and_retry_unverified() -> list[str]:
    """Audit existing unverified bundles; discard broken reels from feed and retry generation."""
    requeued: list[str] = []
    for bundle in bundles._all_bundles():
        if bundle.get("verified"):
            continue
        bundle_id = bundle["id"]
        html = bundle.get("html") or ""
        scenes = bundle.get("scenes") or []
        try:
            _validate_html(html)
            await verifier.verify_scenes(html, scenes)
            bundles.mark_verified(bundle_id)
        except ValueError as exc:
            logger.warning("Discarding unverified/broken bundle %s (%s): %s", bundle_id[:8], bundle.get("title"), exc)
            bundles.delete_bundle(bundle_id)
            publish({"type": "reel_failed", "topic_id": bundle_id, "error": str(exc)})
            topic = records.get_topic(bundle_id)
            if topic is not None:
                records.set_topic_status(bundle_id, "queued")
                records.set_library_status("generating")
                schedule_topic(bundle_id)
                requeued.append(bundle_id)
    return requeued


def recover_stale() -> None:
    topics = records.list_topics()
    for topic in topics:
        if topic["status"] in {"generating", "queued"}:
            records.set_topic_status(topic["id"], "failed", "Interrupted by a server restart")
    state = records.get_library_state()
    if state["status"] == "processing":
        records.set_library_status("failed", "Interrupted by a server restart")
    elif state["status"] == "generating":
        _refresh_library()
