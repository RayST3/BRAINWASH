"""Generation orchestration: analyst pass, parallel reel workers, doubts and DMs."""

import asyncio
import logging
import random
import re
import time

from agno.exceptions import ModelProviderError
from agno.run.base import RunStatus

from . import agents, bundles, corpus, narration, records, tools
from .schemas import InsightList, ReelScript

logger = logging.getLogger(__name__)

ANALYST_TASK = (
    "Cross-examine the entire pack above and return the structured insight list. "
    "Only findings that require holding the whole pack in memory at once."
)
PDF_DIRECT_UPLOAD_BYTES = 4 * 1024 * 1024

_reel_semaphore = asyncio.Semaphore(3)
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

async def _run_agent(agent, *args, label: str = "savant", **kwargs):
    started = time.perf_counter()
    result = agent.arun(*args, stream=True, yield_run_output=True, **kwargs)
    if hasattr(result, "__aiter__"):
        run = None
        last = None
        streamed_chars = 0
        last_log = started
        async def _consume():
            nonlocal run, last, streamed_chars, last_log
            async for item in result:
                last = item
                if type(item).__name__ == "RunContentEvent" and getattr(item, "content", None):
                    streamed_chars += len(str(item.content))
                now_t = time.perf_counter()
                if now_t - last_log >= 10.0:
                    if streamed_chars:
                        logger.info("[%s] streaming output (%d chars, %.0fs)...", label, streamed_chars, now_t - started)
                    else:
                        logger.info("[%s] reasoning / reading (%.0fs)...", label, now_t - started)
                    last_log = now_t
                if getattr(item, "status", None) is not None or getattr(item, "run_id", None) is not None:
                    run = item

        consumer = asyncio.create_task(_consume())
        try:
            while not consumer.done():
                done, _ = await asyncio.wait({consumer}, timeout=10.0)
                if not done:
                    now_t = time.perf_counter()
                    if now_t - last_log >= 9.5:
                        if streamed_chars:
                            logger.info("[%s] streaming output (%d chars, %.0fs)...", label, streamed_chars, now_t - started)
                        else:
                            logger.info("[%s] waiting on model reasoning (%.0fs)...", label, now_t - started)
                        last_log = now_t
            await consumer
        finally:
            if not consumer.done():
                consumer.cancel()
        run = run or last
    else:
        run = await result
    status = getattr(run, "status", None)
    is_error_event = getattr(run, "event", None) == "RunError"
    if is_error_event or (status is not None and status != RunStatus.completed):
        cause = getattr(run, "error_cause", None)
        if not cause and isinstance(getattr(run, "content", None), str):
            cause = run.content.strip()
        message = f"Savant run ended with {status or 'error'}: {cause or 'no details'}"
        transient = any(marker in message.lower() for marker in agents.TRANSIENT_MARKERS)
        raise ModelProviderError(message=message, status_code=503 if transient else 400)
    if getattr(run, "content", None) is None:
        raise ModelProviderError(message="Savant returned an empty response", status_code=400)
    usage = _usage(run)
    logger.info(
        "[%s] finished in %.1fs%s",
        label,
        time.perf_counter() - started,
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


async def _measure_beat_duration(text: str) -> float:
    try:
        wav = await asyncio.to_thread(narration.synthesize, text)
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
        r"""(?:src|href|fetch)\s*\(\s*["'](https?://[^"']+)|(?:src|href)\s*=\s*["'](https?://[^"']+)|url\(\s*["']?(https?://[^"')]+)""",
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


def _script_prompt(insight: dict) -> str:
    receipts = "\n".join(
        f'- {receipt["source"]} | {receipt["location"]}: "{receipt["quote"]}"'
        for receipt in insight["receipts"]
    )
    return (
        f"Insight kind: {insight['insight_kind']}\n"
        f"Title: {insight['title']}\n"
        f"Summary: {insight['summary']}\n\n"
        f"Receipts (verbatim):\n{receipts}\n\n"
        "Write the 2-to-4 beat reel script now."
    )


def _html_prompt(insight: dict, title: str, scenes: list[dict]) -> str:
    receipts = "\n".join(
        f'- {receipt["source"]} | {receipt["location"]}: "{receipt["quote"]}"'
        for receipt in insight["receipts"]
    )
    total_duration = round(sum(scene["duration"] for scene in scenes), 2)
    timeline = "\n".join(
        f"- Beat {idx + 1} [{scene['start']:.2f}s -> {scene['start'] + scene['duration']:.2f}s] "
        f"({scene['duration']:.2f}s): {scene['visual_cue']} | Voiceover: \"{scene['narration']}\""
        for idx, scene in enumerate(scenes)
    )
    return (
        f"Reel title: {title}\n"
        f"Insight kind: {insight['insight_kind']}\n"
        f"Total duration: {total_duration:.2f}s\n\n"
        f"Beat schedule (sync window.renderAt(time) to these exact timestamps):\n{timeline}\n\n"
        f"Receipts (verbatim — display exact source names, locations, and quotes visibly inside the safe area):\n{receipts}\n\n"
        "Write the complete self-contained HTML document now."
    )


# --- Generation ------------------------------------------------------------

async def _prepare_uploads(pack: dict) -> None:
    short = pack["id"][:8]
    for source in list(pack["sources"]):
        filename = source["filename"]
        path = records.get_source_path(pack["id"], filename)
        if path is None:
            continue
        suffix = path.suffix.lower()
        if suffix in corpus.IMAGE_EXTENSIONS:
            continue
        if suffix == ".pdf" and path.stat().st_size > PDF_DIRECT_UPLOAD_BYTES:
            try:
                size_mb = path.stat().st_size / (1024 * 1024)
                logger.info("[pack %s] Extracting text from %s (%.1f MB)...", short, filename, size_mb)
                publish({"type": "pack_progress", "pack_id": pack["id"], "stage": f"Extracting text from {filename} ({size_mb:.1f} MB)..."})
                t0 = time.perf_counter()
                filename = await asyncio.to_thread(records.convert_to_text, pack["id"], filename)
                path = records.get_source_path(pack["id"], filename)
                suffix = ".txt"
                logger.info("[pack %s] Extracted %s in %.1fs", short, filename, time.perf_counter() - t0)
                publish({
                    "type": "source_converted",
                    "pack_id": pack["id"],
                    "filename": filename,
                })
            except Exception as exc:
                logger.warning("Local PDF extraction failed for %s (%s); trying provider upload", filename, exc)
        if path is None:
            continue
        if suffix in corpus.TEXT_EXTENSIONS and path.stat().st_size <= corpus.INLINE_TEXT_BYTES:
            continue
        try:
            logger.info("[pack %s] Uploading %s to Savant Files API...", short, filename)
            publish({"type": "pack_progress", "pack_id": pack["id"], "stage": f"Uploading {filename} to Savant..."})
            t0 = time.perf_counter()
            await asyncio.to_thread(records.ensure_uploaded, pack["id"], filename)
            logger.info("[pack %s] Ready on Savant Files API: %s (%.1fs)", short, filename, time.perf_counter() - t0)
        except (records.ProviderFileError, TimeoutError):
            if suffix != ".pdf":
                raise
            logger.warning("Savant did not finish processing %s; extracting its text locally", filename)
            publish({"type": "pack_progress", "pack_id": pack["id"], "stage": f"Extracting text locally from {filename}..."})
            converted = await asyncio.to_thread(records.convert_to_text, pack["id"], filename)
            publish({
                "type": "source_converted",
                "pack_id": pack["id"],
                "filename": converted,
            })
            converted_path = records.get_source_path(pack["id"], converted)
            if converted_path and converted_path.stat().st_size > corpus.INLINE_TEXT_BYTES:
                logger.info("[pack %s] Uploading extracted %s to Savant Files API...", short, converted)
                await asyncio.to_thread(records.ensure_uploaded, pack["id"], converted)


async def process_pack(pack_id: str) -> None:
    pack = records.get_pack(pack_id)
    if pack is None:
        return
    short = pack_id[:8]
    try:
        agents.require_api_key()
        if not pack["sources"]:
            raise ValueError("This pack has no sources")
        logger.info("[pack %s] Starting %r (%d source(s))", short, pack["title"], len(pack["sources"]))
        publish({"type": "pack_uploading", "pack_id": pack_id})
        await _prepare_uploads(pack)
        pack = records.get_pack(pack_id)
        agent = agents.analyst_agent(pack_id)
        prompt, files, images = corpus.corpus_payload(pack, ANALYST_TASK)
        logger.info(
            "[pack %s] Cross-examining full pack (~%d text tokens, %d file(s), %d image(s))...",
            short, pack["corpus"]["tokens"], len(files), len(images),
        )
        publish({"type": "pack_progress", "pack_id": pack_id, "stage": "Cross-examining entire pack..."})
        run = await agents.with_backoff(lambda: _run_agent(agent, prompt, files=files, images=images, label=f"analyst {short}"))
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

    logger.info("[pack %s] Found %d insights; generating reels...", short, len(saved))
    records.set_pack_status(pack_id, "generating")
    publish({"type": "pack_progress", "pack_id": pack_id, "stage": f"Generating {len(saved)} reels..."})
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
    short = insight_id[:8]
    skill = random.choice(tools.available_skills())
    logger.info("[reel %s] Starting (%s): %s", short, skill, insight["title"])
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
        script_run = None
        script = None
        last_error: Exception | None = None
        for attempt in range(2):
            script_agent = agents.reel_script_agent(skill, insight_id)
            prompt = _script_prompt(insight)
            if attempt:
                prompt += "\n\nYour previous response was invalid. Return 2-4 beats, each with narration and visual_cue."
            async with _reel_semaphore:
                attempt_run = await agents.with_backoff(lambda: _run_agent(script_agent, prompt, label=f"script {short}"))
            try:
                candidate = attempt_run.content
                if not isinstance(candidate, ReelScript) or not candidate.beats:
                    raise ValueError("The reel script agent returned no beats")
                valid_beats = [b for b in candidate.beats[:4] if b.narration.strip() and b.visual_cue.strip()]
                if not valid_beats:
                    raise ValueError("Reel beats are missing narration or visual cues")
                script = candidate
                script.beats = valid_beats
                script_run = attempt_run
                break
            except ValueError as exc:
                last_error = exc
                logger.warning("Reel script attempt %d for %s was invalid: %s", attempt + 1, insight_id, exc)
        if script_run is None or script is None:
            raise last_error or ValueError("The reel script agent returned no beats")

        durations = await asyncio.gather(*(_measure_beat_duration(beat.narration.strip()) for beat in script.beats))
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
        for attempt in range(2):
            html_agent = agents.reel_html_agent(skill, insight_id)
            prompt = _html_prompt(insight, script.title.strip() or insight["title"], scenes)
            if attempt and last_error is not None:
                prompt += f"\n\nYour previous HTML failed validation ({last_error}). Fix this and return complete raw HTML."
            async with _reel_semaphore:
                logger.info("[reel %s] Generating %s HTML (total %.1fs)...", short, skill, cursor)
                attempt_run = await agents.with_backoff(lambda: _run_agent(html_agent, prompt, label=f"html {short} {skill}"))
            try:
                html = _validate_html(str(attempt_run.content or ""))
                html_run = attempt_run
                break
            except ValueError as exc:
                last_error = exc
                logger.warning("Reel HTML attempt %d for %s was invalid: %s", attempt + 1, insight_id, exc)
        if html_run is None or html is None:
            raise last_error or ValueError("The reel agent returned invalid HTML")

        for scene in scenes:
            scene.pop("visual_cue", None)
        saved_insight = {**insight, "skill": skill}
        total_usage = _merge_usage(_usage(script_run), _usage(html_run))
        bundles.save_bundle(
            records.get_pack(insight["pack_id"]),
            saved_insight,
            script.title.strip() or insight["title"],
            scenes,
            total_usage,
            html=html,
        )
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
    pack = records.get_pack(pack["id"])
    agent = agents.doubt_agent(bundle_id, pack["id"])
    prompt = (
        f'Viewer question about the reel "{bundle["title"]}": {question}\n\n'
        "Answer from the full pack above."
    )
    prompt, files, images = corpus.corpus_payload(pack, prompt)
    run = await agents.with_backoff(lambda: _run_agent(agent, prompt, files=files, images=images, label=f"doubt {bundle_id[:8]}"))
    return str(run.content or "").strip(), _usage(run)


async def answer_dm(thread_id: str, question: str) -> dict:
    thread = records.get_dm(thread_id)
    if thread is None:
        raise ValueError("Thread not found")
    agents.require_api_key()
    for pack in records.list_packs():
        if pack.get("status") not in {"generating", "ready"}:
            continue
        try:
            await _prepare_uploads(pack)
        except Exception as exc:
            logger.warning("Skipping DM upload prep for pack %s: %s", pack["id"], exc)
    history = "\n".join(
        f'{message["role"]}: {message["text"]}' for message in (thread.get("messages") or [])[-6:]
    )
    prompt = f"Recent conversation:\n{history}\n\nUser message: {question}" if history else f"User message: {question}"
    prompt, files, images = corpus.library_payload(prompt)
    agent = agents.dm_agent(thread_id)
    run = await agents.with_backoff(lambda: _run_agent(agent, prompt, files=files, images=images, label=f"dm {thread_id[:8]}"))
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
