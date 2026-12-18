import asyncio
import json
import logging
import os
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlparse

from agno.os import AgentOS
from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import agents, bundles, corpus, export, narration, notifications, pipeline, records, tools

logger = logging.getLogger(__name__)
ROOT = Path(__file__).resolve().parent.parent
DOCUMENTS = corpus.TEXT_EXTENSIONS | {".pdf"}
IMAGES = corpus.IMAGE_EXTENSIONS


@asynccontextmanager
async def lifespan(_app: FastAPI):
    backend_logger = logging.getLogger("backend")
    if not backend_logger.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(message)s", "%H:%M:%S"))
        backend_logger.addHandler(handler)
        backend_logger.propagate = False
    backend_logger.setLevel(logging.INFO)
    if agents.debug_enabled():
        from agno.utils.log import set_log_level_to_debug

        set_log_level_to_debug()
        backend_logger.setLevel(logging.DEBUG)
        logger.info("Savant debug mode enabled")
    pipeline.recover_stale()
    pipeline.schedule_unverified_audit()
    yield


def _allowed_hosts() -> list[str]:
    defaults = ["localhost", "127.0.0.1", "testserver"]
    raw = (os.environ.get("ALLOWED_HOSTS") or "").strip()
    if not raw:
        return defaults
    entries = [item.strip() for item in raw.split(",") if item.strip()]
    if "*" in entries:
        return ["*"]
    return list(dict.fromkeys([*defaults, *entries]))


def _allowed_origins() -> set[str]:
    defaults = {
        "http://localhost:8000", "http://127.0.0.1:8000",
        "http://localhost:5173", "http://127.0.0.1:5173",
    }
    raw = (os.environ.get("ALLOWED_ORIGINS") or "").strip()
    if not raw:
        return defaults
    entries = {item.strip().rstrip("/") for item in raw.split(",") if item.strip()}
    return defaults | entries


app = FastAPI(title="BRAINWASH", lifespan=lifespan)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=_allowed_hosts())


@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/api/skills")
def list_skills():
    return [
        {"id": name, "label": " ".join(
            part.upper() if part in {"ps2", "3d"} else part.capitalize()
            for part in name.split("-")
        )}
        for name in tools.available_skills()
    ]


@app.get("/api/animation-assets/{filename}")
def animation_asset(filename: str):
    path = tools.animation_assets().get(filename)
    if path is None:
        raise HTTPException(404, "Animation asset not found")
    if not path.is_file():
        raise HTTPException(503, "Animation asset unavailable in backend/vendor")
    return FileResponse(path, headers={"Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=86400"})


# --- Unified Library -------------------------------------------------------

def _library_payload() -> dict:
    return {
        **records.get_library_state(),
        "corpus": records.library_stats(),
        "cache_stats": records.cache_stats(),
        "documents": records.list_documents(),
        "topics": records.list_topics(),
    }


@app.get("/api/library")
def get_library():
    return _library_payload()


def _check_upload(filename: str, size: int) -> None:
    extension = Path(filename).suffix.lower()
    if extension not in DOCUMENTS | IMAGES:
        raise HTTPException(400, "Unsupported file type")
    limit = (10 if extension in IMAGES else 50) * 1024 * 1024
    if size == 0 or size > limit:
        raise HTTPException(413, f"File must be nonempty and at most {limit // (1024 * 1024)} MiB")


@app.post("/api/library", status_code=201)
async def add_library_files(files: list[UploadFile] = File(...)):
    uploads = []
    for upload in files:
        filename = Path((upload.filename or "").replace("\\", "/")).name
        raw = await upload.read()
        _check_upload(filename, len(raw))
        uploads.append((filename, raw))
    added = []
    for filename, raw in uploads:
        added.append(records.add_document(filename, raw))
    pipeline.schedule_library()
    return {"added": added, "library": _library_payload()}


class UrlRequest(BaseModel):
    url: str = Field(min_length=1, max_length=2000)


@app.post("/api/library/url", status_code=201)
async def add_library_url(payload: UrlRequest):
    url = payload.url.strip()
    if not url.startswith(("http://", "https://")):
        raise HTTPException(400, "Please provide a valid http:// or https:// URL")
    try:
        doc = await records.add_url_document(url)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:
        logger.exception("URL ingestion failed")
        raise HTTPException(502, f"Could not fetch URL: {exc}") from exc
    pipeline.schedule_library()
    return {"added": [doc], "library": _library_payload()}


@app.delete("/api/library/{doc_id}")
def remove_library_document(doc_id: str):
    if records.get_document(doc_id) is None:
        raise HTTPException(404, "Document not found")
    pipeline.delete_document(doc_id)
    return {"deleted": True}


@app.post("/api/library/rebuild")
async def rebuild_library():
    if not records.list_documents():
        raise HTTPException(400, "Upload at least one document first")
    state = records.get_library_state()
    if state["status"] == "processing":
        raise HTTPException(409, "Library curriculum pass is already running")
    records.set_library_status("processing", None)
    pipeline.schedule_library()
    return {"scheduled": True}


class StyleRequest(BaseModel):
    skill: str | None = None


def _resolve_requested_skill(payload: StyleRequest | None) -> str | None:
    chosen = (payload.skill or "").strip() if payload else ""
    if not chosen:
        return None
    if chosen not in set(tools.available_skills()):
        raise HTTPException(400, f"Unknown animation style: {chosen}")
    return chosen


class TopicBatchRequest(BaseModel):
    topic_ids: list[str] = Field(min_length=1, max_length=100)
    skill: str | None = None


@app.post("/api/library/more")
async def generate_more_reels(payload: StyleRequest | None = None):
    chosen_skill = _resolve_requested_skill(payload)
    if chosen_skill:
        scheduled = pipeline.schedule_batch(pipeline.initial_batch_size(), skill=chosen_skill)
    else:
        scheduled = pipeline.schedule_batch(pipeline.initial_batch_size())
    return {"scheduled": scheduled, "skill": chosen_skill}


@app.post("/api/library/stop")
async def stop_library_generation():
    pipeline.stop_generation()
    return {"stopped": True, "library": _library_payload()}


# --- Topics and reels ------------------------------------------------------

@app.post("/api/topics/generate")
async def generate_selected_topics(payload: TopicBatchRequest):
    chosen_skill = _resolve_requested_skill(StyleRequest(skill=payload.skill))
    scheduled = pipeline.schedule_topics(payload.topic_ids, skill=chosen_skill)
    return {"scheduled": scheduled, "skill": chosen_skill}


@app.post("/api/topics/{topic_id}/generate")
@app.post("/api/topics/{topic_id}/retry")
async def generate_topic_reel(topic_id: str, payload: StyleRequest | None = None):
    topic = records.get_topic(topic_id)
    if topic is None:
        raise HTTPException(404, "Topic not found")
    if topic["status"] in {"generating", "queued"}:
        raise HTTPException(409, "This reel is already generating")
    chosen_skill = _resolve_requested_skill(payload)
    if chosen_skill:
        records.set_topic_skill(topic_id, chosen_skill)
    records.set_topic_status(topic_id, "queued")
    records.set_library_status("generating")
    if chosen_skill:
        pipeline.schedule_topic(topic_id, skill=chosen_skill)
    else:
        pipeline.schedule_topic(topic_id)
    return {"scheduled": True, "skill": chosen_skill}


@app.post("/api/topics/{topic_id}/stop")
async def stop_topic_reel(topic_id: str):
    if records.get_topic(topic_id) is None:
        raise HTTPException(404, "Topic not found")
    pipeline.stop_topic(topic_id)
    return {"stopped": True}


@app.get("/api/feed")
def feed():
    return bundles.feed_items()


@app.get("/api/bundles/{bundle_id}")
def get_bundle(bundle_id: str):
    bundle = bundles.get_bundle(bundle_id)
    if bundle is None:
        raise HTTPException(404, "Bundle not found")
    state = records.get_library_state()
    return {**bundle, "library_title": state.get("title") or bundle.get("library_title")}


@app.get("/api/bundles/{bundle_id}/export")
async def export_bundle(bundle_id: str):
    bundle = bundles.get_bundle(bundle_id)
    if bundle is None:
        raise HTTPException(404, "Bundle not found")
    state = records.get_library_state()
    enriched = {**bundle, "library_title": state.get("title") or bundle.get("library_title")}
    content = await asyncio.to_thread(export.build_standalone_html, enriched)
    filename = export.export_filename(enriched.get("title") or bundle_id)
    return Response(
        content=content,
        media_type="text/html; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@app.post("/api/bundles/{bundle_id}/like")
def like_bundle(bundle_id: str):
    if bundles.get_bundle(bundle_id) is None:
        raise HTTPException(404, "Bundle not found")
    return {"liked": bundles.toggle_like(bundle_id)}


@app.get("/api/bundles/{bundle_id}/scenes/{scene_index}/audio")
def scene_audio(bundle_id: str, scene_index: int):
    bundle = bundles.get_bundle(bundle_id)
    if bundle is None:
        raise HTTPException(404, "Bundle not found")
    if scene_index < 0 or scene_index >= len(bundle["scenes"]):
        raise HTTPException(404, "Scene not found")
    try:
        audio = narration.synthesize(bundle["scenes"][scene_index]["narration"], voice=bundle.get("voice") or None)
    except Exception as exc:
        logger.exception("Pocket TTS narration failed")
        raise HTTPException(503, "Pocket TTS narration failed; check the server logs and model setup") from exc
    return Response(content=audio, media_type="audio/wav", headers={"Cache-Control": "private, max-age=86400"})


class CommentRequest(BaseModel):
    question: str = Field(min_length=1, max_length=2000)


@app.get("/api/bundles/{bundle_id}/comments")
def list_comments(bundle_id: str):
    bundle = bundles.get_bundle(bundle_id)
    if bundle is None:
        raise HTTPException(404, "Bundle not found")
    return {
        "faux_comments": bundle.get("faux_comments") or [],
        "comments": bundle.get("comments") or [],
    }


def _stream_answer_sse(worker_factory):
    """Run an async QA task decoupled from HTTP disconnect and stream SSE token events."""
    queue: asyncio.Queue[dict | None] = asyncio.Queue()

    async def runner():
        try:
            await queue.put({"type": "start"})
            payload = await worker_factory(lambda delta: queue.put_nowait({"type": "delta", "delta": delta}))
            await queue.put({"type": "done", **payload})
        except Exception as exc:
            logger.exception("Streaming QA failed")
            await queue.put({"type": "error", "detail": str(exc)})
        finally:
            await queue.put(None)

    asyncio.create_task(runner())

    async def event_gen():
        while True:
            try:
                event = await asyncio.wait_for(queue.get(), timeout=15)
            except asyncio.TimeoutError:
                yield ": keepalive\n\n"
                continue
            if event is None:
                break
            yield f"data: {json.dumps(event, ensure_ascii=True)}\n\n"

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.post("/api/bundles/{bundle_id}/comments")
async def ask_doubt(bundle_id: str, payload: CommentRequest):
    if bundles.get_bundle(bundle_id) is None:
        raise HTTPException(404, "Bundle not found")
    try:
        answer, usage = await pipeline.answer_doubt(bundle_id, payload.question.strip())
    except Exception as exc:
        logger.exception("Doubt answering failed")
        raise HTTPException(502, f"Savant could not answer: {exc}") from exc
    return bundles.add_comment(bundle_id, payload.question.strip(), answer, usage)


@app.post("/api/bundles/{bundle_id}/comments/stream")
async def ask_doubt_stream(bundle_id: str, payload: CommentRequest):
    if bundles.get_bundle(bundle_id) is None:
        raise HTTPException(404, "Bundle not found")
    question = payload.question.strip()

    async def work(on_delta):
        answer, usage = await pipeline.answer_doubt(bundle_id, question, on_delta=on_delta)
        comment = bundles.add_comment(bundle_id, question, answer, usage)
        return {"comment": comment}

    return _stream_answer_sse(work)


# --- DMs -------------------------------------------------------------------

@app.get("/api/dms")
def list_dms():
    return records.list_dms()


@app.post("/api/dms", status_code=201)
def create_dm(payload: dict | None = None):
    title = (payload or {}).get("title") or "Savant"
    return records.create_dm(title)


@app.get("/api/dms/{thread_id}")
def get_dm(thread_id: str):
    thread = records.get_dm(thread_id)
    if thread is None:
        raise HTTPException(404, "Thread not found")
    return thread


@app.delete("/api/dms/{thread_id}")
def delete_dm(thread_id: str):
    if records.get_dm(thread_id) is None:
        raise HTTPException(404, "Thread not found")
    records.delete_dm(thread_id)
    return {"deleted": True}


class DmMessageRequest(BaseModel):
    question: str = Field(min_length=1, max_length=4000)


@app.post("/api/dms/{thread_id}/messages")
async def send_dm(thread_id: str, payload: DmMessageRequest):
    try:
        return await pipeline.answer_dm(thread_id, payload.question.strip())
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from exc
    except Exception as exc:
        logger.exception("DM answer failed")
        raise HTTPException(502, f"Savant could not answer: {exc}") from exc


@app.post("/api/dms/{thread_id}/messages/stream")
async def send_dm_stream(thread_id: str, payload: DmMessageRequest):
    if records.get_dm(thread_id) is None:
        raise HTTPException(404, "Thread not found")
    question = payload.question.strip()

    async def work(on_delta):
        message = await pipeline.answer_dm(thread_id, question, on_delta=on_delta)
        return {"message": message}

    return _stream_answer_sse(work)


# --- Live events -----------------------------------------------------------

@app.get("/api/events")
async def events(request: Request):
    queue = pipeline.subscribe()

    async def stream():
        try:
            while True:
                if await request.is_disconnected():
                    break
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=15)
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
                    continue
                yield f"data: {json.dumps(event, ensure_ascii=True)}\n\n"
        except asyncio.CancelledError:
            return
        finally:
            pipeline.unsubscribe(queue)

    return StreamingResponse(
        stream(), media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# --- Push notifications ----------------------------------------------------

class PushTokenRequest(BaseModel):
    token: str = Field(min_length=8, max_length=512)
    platform: str = Field(default="android", max_length=32)
    device_name: str = Field(default="", max_length=120)


@app.get("/api/push/status")
def push_status():
    tokens = records.list_push_tokens()
    return {
        "devices": len(tokens),
        "platforms": sorted({item.get("platform", "unknown") for item in tokens}),
    }


@app.post("/api/push/register")
def register_push_token(payload: PushTokenRequest):
    token = payload.token.strip()
    if not token.startswith(("ExponentPushToken[", "ExpoPushToken[")):
        raise HTTPException(400, "Invalid Expo push token format")
    saved = records.save_push_token(token, payload.platform, payload.device_name)
    return {"registered": True, "devices": len(records.list_push_tokens()), "updated_at": saved["updated_at"]}


@app.delete("/api/push/register")
def unregister_push_token(token: str):
    if not token.strip():
        raise HTTPException(400, "Token required")
    records.delete_push_token(token)
    return {"registered": False, "devices": len(records.list_push_tokens())}


class PushTestRequest(BaseModel):
    title: str = Field(default="BRAINWASH", min_length=1, max_length=120)
    body: str = Field(default="Push notifications are connected", min_length=1, max_length=400)


@app.post("/api/push/test")
async def test_push_notification(payload: PushTestRequest | None = None):
    title = payload.title if payload else "BRAINWASH"
    body = payload.body if payload else "Push notifications are connected"
    try:
        result = await notifications.send_push_notifications(title, body, {"type": "test"})
    except Exception as exc:
        raise HTTPException(502, f"Push delivery failed: {exc}") from exc
    return result


@app.get("/", include_in_schema=False)
def api_root():
    return {
        "service": "brainwash-api",
        "ok": True,
        "health": "/api/health",
    }


agent_os = AgentOS(
    id="brainwash",
    name="BRAINWASH",
    base_app=app,
    db=agents.database(),
    agents=agents.registered_agents(),
    cors_allowed_origins=["*"],
    on_route_conflict="preserve_base_app",
)
app = agent_os.get_app()


def _cors_headers(origin: str, allowed: set[str], request_headers: str = "") -> dict[str, str]:
    allow_origin = "*" if "*" in allowed else origin
    headers = {
        "Access-Control-Allow-Origin": allow_origin,
        "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": request_headers or "Content-Type, Authorization",
        "Access-Control-Expose-Headers": "Content-Disposition",
    }
    if allow_origin != "*":
        headers["Vary"] = "Origin"
    return headers


@app.middleware("http")
async def check_origin(request: Request, call_next):
    origin = request.headers.get("origin")
    allowed = _allowed_origins()
    if origin == "null":
        if request.url.path.startswith("/api/animation-assets/") or request.url.path.endswith("/audio"):
            return await call_next(request)
        return JSONResponse({"detail": "Origin not allowed"}, status_code=403)
    normalized = origin.rstrip("/") if origin else ""
    if origin and "*" not in allowed and normalized not in allowed:
        return JSONResponse({"detail": "Origin not allowed"}, status_code=403)
    if request.method == "OPTIONS" and origin:
        req_headers = request.headers.get("access-control-request-headers", "")
        return Response(status_code=204, headers=_cors_headers(origin, allowed, req_headers))
    response = await call_next(request)
    if origin:
        for key, value in _cors_headers(origin, allowed).items():
            response.headers[key] = value
    return response
