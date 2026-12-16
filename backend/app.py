import asyncio
import json
import logging
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlparse

from agno.os import AgentOS
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import agents, bundles, corpus, narration, pipeline, records, tools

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
    yield


app = FastAPI(title="Savant Feed", lifespan=lifespan)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1", "testserver"])


@app.middleware("http")
async def check_origin(request: Request, call_next):
    origin = request.headers.get("origin")
    allowed = {
        "http://localhost:8000", "http://127.0.0.1:8000",
        "http://localhost:5173", "http://127.0.0.1:5173",
    }
    if origin and origin != "null" and origin not in allowed:
        return JSONResponse({"detail": "Origin not allowed"}, status_code=403)
    if origin == "null" and not request.url.path.startswith("/api/animation-assets/"):
        return JSONResponse({"detail": "Origin not allowed"}, status_code=403)
    return await call_next(request)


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
        raise HTTPException(503, "Animation asset unavailable; install the frontend dependencies")
    return FileResponse(path, headers={"Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=86400"})


# --- Packs -----------------------------------------------------------------

@app.get("/api/packs")
def list_packs():
    return [{**pack, "insights": records.list_insights(pack["id"])} for pack in records.list_packs()]


@app.get("/api/packs/{pack_id}")
def get_pack(pack_id: str):
    pack = records.get_pack(pack_id)
    if pack is None:
        raise HTTPException(404, "Pack not found")
    return {**pack, "insights": records.list_insights(pack_id)}


def _check_upload(filename: str, size: int) -> None:
    extension = Path(filename).suffix.lower()
    if extension not in DOCUMENTS | IMAGES:
        raise HTTPException(400, "Unsupported file type")
    limit = (10 if extension in IMAGES else 50) * 1024 * 1024
    if size == 0 or size > limit:
        raise HTTPException(413, f"File must be nonempty and at most {limit // (1024 * 1024)} MiB")


@app.post("/api/packs", status_code=201)
async def create_pack(files: list[UploadFile] = File(...), title: str = Form(default="")):
    uploads = []
    for upload in files:
        filename = Path((upload.filename or "").replace("\\", "/")).name
        raw = await upload.read()
        _check_upload(filename, len(raw))
        uploads.append((filename, raw))
    pack = records.create_pack(title or Path(uploads[0][0]).stem)
    try:
        for filename, raw in uploads:
            records.add_source(pack["id"], filename, raw)
    except ValueError as exc:
        pipeline.delete_pack(pack["id"])
        raise HTTPException(413, str(exc)) from exc
    pipeline.schedule_pack(pack["id"])
    return records.get_pack(pack["id"])


class UrlRequest(BaseModel):
    url: str = Field(min_length=1, max_length=2000)
    title: str = Field(default="", max_length=120)


@app.post("/api/packs/url", status_code=201)
async def create_url_pack(payload: UrlRequest):
    url = payload.url.strip()
    if not url.startswith(("http://", "https://")):
        raise HTTPException(400, "Please provide a valid http:// or https:// URL")
    pack = records.create_pack(payload.title or urlparse(url).hostname or "Web source")
    try:
        await records.add_url_source(pack["id"], url)
    except ValueError as exc:
        pipeline.delete_pack(pack["id"])
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:
        pipeline.delete_pack(pack["id"])
        logger.exception("URL ingestion failed")
        raise HTTPException(502, f"Could not fetch URL: {exc}") from exc
    pipeline.schedule_pack(pack["id"])
    return records.get_pack(pack["id"])


@app.delete("/api/packs/{pack_id}")
def delete_pack(pack_id: str):
    if records.get_pack(pack_id) is None:
        raise HTTPException(404, "Pack not found")
    pipeline.delete_pack(pack_id)
    return {"deleted": True}


@app.post("/api/packs/{pack_id}/regenerate")
async def regenerate_pack(pack_id: str):
    pack = records.get_pack(pack_id)
    if pack is None:
        raise HTTPException(404, "Pack not found")
    if pack["status"] in {"processing", "generating"}:
        raise HTTPException(409, "This pack is already working")
    records.set_pack_status(pack_id, "processing")
    pipeline.schedule_pack(pack_id)
    return {"scheduled": True}


# --- Insights and reels ----------------------------------------------------

@app.post("/api/insights/{insight_id}/retry")
async def retry_insight(insight_id: str):
    insight = records.get_insight(insight_id)
    if insight is None:
        raise HTTPException(404, "Insight not found")
    if insight["status"] == "generating":
        raise HTTPException(409, "This reel is already generating")
    records.set_insight_status(insight_id, "queued")
    records.set_pack_status(insight["pack_id"], "generating")
    pipeline.schedule_insight(insight_id)
    return {"retried": True}


@app.get("/api/feed")
def feed():
    return bundles.feed_items()


@app.get("/api/bundles/{bundle_id}")
def get_bundle(bundle_id: str):
    bundle = bundles.get_bundle(bundle_id)
    if bundle is None:
        raise HTTPException(404, "Bundle not found")
    pack = records.get_pack(bundle["pack_id"])
    return {**bundle, "pack_title": pack["title"] if pack else bundle.get("pack_title")}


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
        audio = narration.synthesize(bundle["scenes"][scene_index]["narration"])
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
    return bundle.get("comments") or []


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
        finally:
            pipeline.unsubscribe(queue)

    return StreamingResponse(
        stream(), media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


dist = ROOT / "frontend" / "dist"
if dist.exists():
    app.frontend("/", directory=str(dist), fallback="index.html", check_dir=False)

    @app.get("/", include_in_schema=False)
    def frontend_index():
        return FileResponse(dist / "index.html")


agent_os = AgentOS(
    id="savant-feed",
    name="Savant Feed",
    base_app=app,
    db=agents.database(),
    agents=agents.registered_agents(),
    on_route_conflict="preserve_base_app",
)
app = agent_os.get_app()
