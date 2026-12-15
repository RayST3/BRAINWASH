import asyncio
import io
import json
import logging
import mimetypes
import re
import threading
import uuid
from contextlib import asynccontextmanager
from contextlib import suppress
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import ingest, narration, savant, store

logger = logging.getLogger(__name__)
ROOT = Path(__file__).resolve().parent.parent
DOCUMENTS = {".pdf", ".doc", ".docx", ".txt", ".md", ".csv", ".tsv", ".json", ".jsonl", ".xml"}
IMAGES = {".png", ".jpg", ".jpeg", ".webp"}
locks: dict[str, threading.Lock] = {}
locks_guard = threading.Lock()
ANIMATION_ASSETS = {
    "gsap.min.js": ROOT / "frontend" / "node_modules" / "gsap" / "dist" / "gsap.min.js",
    "three.min.js": ROOT / "frontend" / "node_modules" / "three" / "build" / "three.min.js",
    **{path.name: path for path in (ROOT / "skills" / "kit" / "fonts").glob("*.woff2")},
    **{path.name: path for path in (ROOT / "skills" / "stick-figure" / "engine" / "template" / "web" / "fonts").glob("*.ttf")},
}


@asynccontextmanager
async def lifespan(_app: FastAPI):
    store.initialize()
    yield


app = FastAPI(title="Savant Document SVG", lifespan=lifespan)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1", "testserver"])


@app.middleware("http")
async def check_origin(request: Request, call_next):
    origin = request.headers.get("origin")
    if origin and not (origin == "null" and request.url.path.startswith("/api/animation-assets/")) and origin not in {
        "http://localhost:8000", "http://127.0.0.1:8000",
        "http://localhost:5173", "http://127.0.0.1:5173",
    }:
        from fastapi.responses import JSONResponse
        return JSONResponse({"detail": "Origin not allowed"}, status_code=403)
    return await call_next(request)


@app.get("/api/animation-assets/{filename}")
def animation_asset(filename: str):
    path = ANIMATION_ASSETS.get(filename)
    if path is None:
        raise HTTPException(404, "Animation asset not found")
    if not path.is_file():
        raise HTTPException(503, "Animation asset unavailable; install the frontend dependencies")
    return FileResponse(path, headers={"Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=86400"})


def session_lock(session_id: str) -> threading.Lock:
    with locks_guard:
        return locks.setdefault(session_id, threading.Lock())


def session_or_404(session_id: str) -> dict:
    session = store.get_session(session_id)
    if session is None:
        raise HTTPException(404, "Session not found")
    return session


def public_session(session: dict) -> dict:
    public = {key: value for key, value in session.items() if key not in {"file_id", "response_id", "outline_response_id"}}
    public["turns"] = [{key: value for key, value in turn.items() if key != "_response_id"} for turn in session["turns"]]
    return public


def upstream_error(exc: Exception) -> HTTPException:
    logger.exception("Savant request failed")
    return HTTPException(502, f"Savant request failed: {exc}")


@app.get("/api/sessions")
def list_sessions():
    with store.connect() as db:
        ids = [row["id"] for row in db.execute("SELECT id FROM sessions ORDER BY created_at DESC, rowid DESC")]
    return [public_session(session) for sid in ids if (session := store.get_session(sid)) is not None]


@app.get("/api/skills")
def list_skills():
    return [
        {"id": name, "label": " ".join(
            part.upper() if part in {"ps2", "3d"} else part.capitalize()
            for part in name.split("-")
        )}
        for name in savant.available_skills()
    ]


@app.get("/api/sessions/{session_id}")
def get_session(session_id: str):
    return public_session(session_or_404(session_id))


@app.get("/api/sessions/{session_id}/turns/{turn_index}/scenes/{scene_index}/audio")
def scene_audio(session_id: str, turn_index: int, scene_index: int):
    session = session_or_404(session_id)
    if turn_index < 0 or turn_index >= len(session["turns"]):
        raise HTTPException(404, "Turn not found")
    scenes = session["turns"][turn_index]["scenes"]
    if scene_index < 0 or scene_index >= len(scenes):
        raise HTTPException(404, "Scene not found")
    try:
        audio = narration.synthesize(scenes[scene_index]["narration"])
    except Exception as exc:
        logger.exception("Kokoro narration failed")
        raise HTTPException(503, "Kokoro narration failed; check the server logs and model setup") from exc
    return Response(content=audio, media_type="audio/wav", headers={"Cache-Control": "private, max-age=86400"})


def _create_session_from_bytes(
    filename: str,
    raw: bytes,
    is_image: bool,
    style: str,
    initial_prompt: str,
    defer_processing: bool,
) -> dict:
    if style not in savant.STYLES and style not in savant.available_skills():
        raise HTTPException(400, "Unknown visual style")
    session_id = str(uuid.uuid4())
    try:
        api = savant.client()
        uploaded = api.files.create(file=(filename, io.BytesIO(raw), "application/octet-stream"), purpose="assistants")
    except Exception as exc:
        raise upstream_error(exc) from exc
    try:
        store.save_source(session_id, filename, raw)
        with store.connect() as db:
            db.execute(
                "INSERT INTO sessions (id, filename, file_id, is_image, style, initial_prompt, status) VALUES (?, ?, ?, ?, ?, ?, 'processing')",
                (session_id, filename, uploaded.id, is_image, style, initial_prompt.strip()),
            )
    except Exception as exc:
        store.delete_source(session_id)
        try:
            api.files.delete(uploaded.id)
        except Exception:
            logger.exception("Could not clean up Savant file %s after database failure", uploaded.id)
        raise HTTPException(500, "Could not save session; check server logs for cleanup status") from exc
    if defer_processing:
        return public_session(session_or_404(session_id))
    try:
        savant.wait_for_file(api, uploaded.id)
        with store.connect() as db:
            db.execute("UPDATE sessions SET status = 'ready' WHERE id = ?", (session_id,))
    except Exception as exc:
        logger.exception("File processing failed for session %s", session_id)
        raise HTTPException(502, f"File processing failed for session {session_id}; retry or delete it: {exc}") from exc
    return public_session(session_or_404(session_id))


@app.post("/api/sessions", status_code=201)
def create_session(
    file: UploadFile = File(...),
    style: str = Form(...),
    initial_prompt: str = Form(default="", max_length=4000),
    defer_processing: bool = False,
):
    if style not in savant.STYLES and style not in savant.available_skills():
        raise HTTPException(400, "Unknown visual style")
    filename = Path((file.filename or "").replace("\\", "/")).name
    extension = Path(filename).suffix.lower()
    if extension not in DOCUMENTS | IMAGES:
        raise HTTPException(400, "Unsupported file type")
    is_image = extension in IMAGES
    limit = (10 if is_image else 50) * 1024 * 1024
    file.file.seek(0, 2)
    size = file.file.tell()
    file.file.seek(0)
    if size == 0 or size > limit:
        raise HTTPException(413, f"File must be nonempty and at most {limit // (1024 * 1024)} MiB")
    raw = file.file.read()
    return _create_session_from_bytes(filename, raw, is_image, style, initial_prompt, defer_processing)


class IngestUrlRequest(BaseModel):
    url: str = Field(min_length=1, max_length=2000)
    style: str = Field(min_length=1, max_length=100)
    initial_prompt: str = Field(default="", max_length=4000)
    search_query: str = Field(default="", max_length=400)


@app.post("/api/sessions/ingest-url", status_code=201)
def ingest_url_session(payload: IngestUrlRequest, defer_processing: bool = False):
    if payload.style not in savant.STYLES and payload.style not in savant.available_skills():
        raise HTTPException(400, "Unknown visual style")
    try:
        filename, raw = ingest.ingest_url(payload.url, payload.search_query)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:
        logger.exception("URL ingestion failed")
        raise HTTPException(502, f"Could not ingest URL: {exc}") from exc
    return _create_session_from_bytes(filename, raw, False, payload.style, payload.initial_prompt, defer_processing)


class GenerateRequest(BaseModel):
    question: str | None = Field(default=None, max_length=4000)
    chapter_index: int | None = Field(default=None, ge=0)
    turn_index: int = Field(default=0, ge=0)
    scene_index: int | None = Field(default=None, ge=0)
    scene_time: float | None = Field(default=None, ge=0, le=120)
    fast: bool = False


def generation_question(session: dict, payload: GenerateRequest) -> str | None:
    if session["status"] == "deleting":
        raise HTTPException(409, "Session deletion is pending; retry deletion")
    question = payload.question.strip() if payload.question else None
    if payload.chapter_index is not None:
        if question or session["chapters"] is None or payload.chapter_index >= len(session["chapters"]):
            raise HTTPException(400, "Invalid chapter request")
        if any(turn.get("chapter_index") == payload.chapter_index and turn["question"] is None for turn in session["turns"]):
            raise HTTPException(409, "This chapter has already been generated")
    elif session["chapters"] is not None and not question:
        raise HTTPException(400, "Select a chapter to generate")
    if session["response_id"] is None and question:
        raise HTTPException(400, "Generate the original explainer before asking questions")
    if session["response_id"] is not None and not question and payload.chapter_index is None:
        raise HTTPException(400, "A question is required")
    if question and not session["turns"]:
        raise HTTPException(400, "Generate a chapter before asking questions")
    if (payload.scene_index is None) != (payload.scene_time is None):
        raise HTTPException(400, "Scene index and time must be supplied together")
    if payload.scene_index is not None:
        if not question or payload.turn_index >= len(session["turns"]):
            raise HTTPException(400, "Invalid playback position")
        scenes = session["turns"][payload.turn_index]["scenes"]
        if payload.scene_index >= len(scenes):
            raise HTTPException(400, "Invalid playback position")
        duration = scenes[payload.scene_index].get("duration")
        if duration is not None and payload.scene_time > duration:
            raise HTTPException(400, "Playback time exceeds scene duration")
    elif payload.turn_index:
        raise HTTPException(400, "Playback position is required with a turn index")
    return question


def save_generation(session: dict, question: str | None, response_id: str, result: dict, chapter_index: int | None = None) -> dict:
    turn = {"question": question, **result}
    if chapter_index is not None:
        turn["chapter_index"] = chapter_index
        turn["_response_id"] = response_id
    session["turns"].append(turn)
    with store.connect() as db:
        db.execute("UPDATE sessions SET response_id = ?, turns = ? WHERE id = ?",
                   (response_id, json.dumps(session["turns"]), session["id"]))
    return public_session(session_or_404(session["id"]))


@app.post("/api/sessions/{session_id}/generate")
def generate(session_id: str, payload: GenerateRequest):
    lock = session_lock(session_id)
    if not lock.acquire(blocking=False):
        raise HTTPException(409, "Another operation is in progress for this session")
    try:
        session = session_or_404(session_id)
        question = generation_question(session, payload)
        try:
            api = savant.client()
            if session["status"] == "processing":
                savant.wait_for_file(api, session["file_id"])
                with store.connect() as db:
                    db.execute("UPDATE sessions SET status = 'ready' WHERE id = ?", (session_id,))
            response_id, result = savant.generate(
                api, session, question, payload.scene_index, payload.scene_time, payload.turn_index,
                **({"chapter_index": payload.chapter_index} if payload.chapter_index is not None else {}),
                **({"fast": True} if payload.fast else {}),
            )
        except Exception as exc:
            raise upstream_error(exc) from exc
        chapter_index = payload.chapter_index if not question else session["turns"][payload.turn_index].get("chapter_index")
        return save_generation(session, question, response_id, result, chapter_index)
    finally:
        lock.release()


@app.post("/api/sessions/{session_id}/generate/stream")
async def generate_stream(session_id: str, payload: GenerateRequest):
    return stream_operation(session_id, payload, outline=False)


@app.post("/api/sessions/{session_id}/chapters/stream")
async def chapters_stream(session_id: str):
    return stream_operation(session_id, GenerateRequest(), outline=True)


def stream_operation(session_id: str, payload: GenerateRequest, outline: bool):
    lock = session_lock(session_id)

    async def events():
        if not lock.acquire(blocking=False):
            yield f"data: {json.dumps({'type': 'error', 'message': 'Another operation is in progress for this session'})}\n\n"
            return
        try:
            session = session_or_404(session_id)
            if outline:
                if session["status"] == "deleting":
                    raise HTTPException(409, "Session deletion is pending; retry deletion")
                if session["chapters"] is not None or session["response_id"] is not None:
                    raise HTTPException(409, "This session already has an outline or explanation")
                question = None
            else:
                question = generation_question(session, payload)
        except HTTPException as exc:
            lock.release()
            yield f"data: {json.dumps({'type': 'error', 'message': exc.detail})}\n\n"
            return
        except Exception:
            lock.release()
            raise

        queue: asyncio.Queue[dict] = asyncio.Queue(maxsize=64)
        cancelled = threading.Event()

        async def produce():
            try:
                if session["status"] == "processing":
                    await queue.put({"type": "status", "stage": "processing"})
                    api = savant.client()
                    await asyncio.to_thread(savant.wait_for_file, api, session["file_id"], cancelled)
                    with store.connect() as db:
                        db.execute("UPDATE sessions SET status = 'ready' WHERE id = ?", (session_id,))
                    session["status"] = "ready"
                await queue.put({"type": "status", "stage": "waiting"})
                if outline:
                    provider_stream = savant.stream_chapters(session)
                else:
                    provider_stream = savant.stream_generate(
                        session, question, payload.scene_index, payload.scene_time, payload.turn_index,
                        **({"chapter_index": payload.chapter_index} if payload.chapter_index is not None else {}),
                        **({"fast": True} if payload.fast else {}),
                    )
                async for event in provider_stream:
                    if event["type"] == "result":
                        await queue.put({"type": "status", "stage": "saving"})
                        if outline:
                            with store.connect() as db:
                                db.execute("UPDATE sessions SET response_id = ?, outline_response_id = ?, chapters = ? WHERE id = ?",
                                           (event["response_id"], event["response_id"], json.dumps(event["result"]), session_id))
                            saved = public_session(session_or_404(session_id))
                        else:
                            chapter_index = payload.chapter_index if not question else session["turns"][payload.turn_index].get("chapter_index")
                            saved = save_generation(session, question, event["response_id"], event["result"], chapter_index)
                        await queue.put({"type": "complete", "session": saved})
                    else:
                        await queue.put(event)
            except Exception as exc:
                logger.exception("Savant streaming request failed")
                await queue.put({"type": "error", "message": f"Savant request failed: {exc}"})

        task = asyncio.create_task(produce())
        terminal = False
        try:
            while True:
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=15)
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
                    continue
                terminal = event["type"] in {"complete", "error"}
                yield f"data: {json.dumps(event, ensure_ascii=True)}\n\n"
                if terminal:
                    break
        finally:
            cancelled.set()
            if not terminal:
                task.cancel()
            try:
                with suppress(asyncio.CancelledError):
                    await task
            finally:
                lock.release()

    return StreamingResponse(
        events(), media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


TEXT_EXTENSIONS = {".txt", ".md", ".csv", ".tsv", ".json", ".jsonl", ".xml"}
MAX_PREVIEW_BYTES = 350_000


def _split_text_sections(text: str) -> list[dict]:
    lines = text.splitlines()
    if not lines:
        return []
    sections: list[dict] = []
    heading_re = re.compile(r"^\s*(#{1,4}\s+.+|[A-Z][A-Za-z0-9\s,:-]{3,60}:|\d+\.\s+[A-Z].+)$")
    current_title = "Section 1"
    current_start = 1
    current_lines: list[str] = []

    def flush(end_line: int) -> None:
        body = "\n".join(current_lines).strip()
        if body:
            sections.append({
                "index": len(sections),
                "title": current_title,
                "start_line": current_start,
                "end_line": end_line,
                "preview": body[:600],
            })

    for idx, line in enumerate(lines, start=1):
        is_heading = bool(heading_re.match(line)) and len(current_lines) >= 3
        if is_heading or len(current_lines) >= 45:
            flush(idx - 1)
            current_title = line.strip("# ").strip() or f"Lines {idx}-{idx + 44}"
            current_start = idx
            current_lines = [line]
        else:
            current_lines.append(line)
    flush(len(lines))
    return sections[:80]


@app.get("/api/sessions/{session_id}/source")
def session_source(session_id: str):
    session = session_or_404(session_id)
    filename = session["filename"]
    path = store.get_source_path(session_id, filename)
    if path is None:
        return {
            "available": False,
            "filename": filename,
            "is_image": session["is_image"],
            "kind": "unavailable",
            "sections": [],
            "size_bytes": 0,
        }
    size_bytes = path.stat().st_size
    ext = path.suffix.lower()
    if session["is_image"]:
        return {
            "available": True,
            "filename": filename,
            "is_image": True,
            "kind": "image",
            "raw_url": f"/api/sessions/{session_id}/source/raw",
            "sections": [],
            "size_bytes": size_bytes,
        }
    if ext == ".pdf":
        return {
            "available": True,
            "filename": filename,
            "is_image": False,
            "kind": "pdf",
            "raw_url": f"/api/sessions/{session_id}/source/raw",
            "sections": [],
            "size_bytes": size_bytes,
        }
    if ext in TEXT_EXTENSIONS:
        raw = path.read_bytes()[:MAX_PREVIEW_BYTES]
        text = raw.decode("utf-8", errors="replace")
        return {
            "available": True,
            "filename": filename,
            "is_image": False,
            "kind": "text",
            "text": text,
            "truncated": size_bytes > MAX_PREVIEW_BYTES,
            "sections": _split_text_sections(text),
            "size_bytes": size_bytes,
        }
    return {
        "available": True,
        "filename": filename,
        "is_image": False,
        "kind": "binary",
        "raw_url": f"/api/sessions/{session_id}/source/raw",
        "sections": [],
        "size_bytes": size_bytes,
    }


@app.get("/api/sessions/{session_id}/source/raw")
def session_source_raw(session_id: str):
    session = session_or_404(session_id)
    path = store.get_source_path(session_id, session["filename"])
    if path is None:
        raise HTTPException(404, "Source file preview unavailable")
    media_type, _ = mimetypes.guess_type(path.name)
    return FileResponse(path, media_type=media_type or "application/octet-stream", headers={"Cache-Control": "private, max-age=3600"})


@app.delete("/api/sessions/{session_id}")
def delete_session(session_id: str):
    lock = session_lock(session_id)
    if not lock.acquire(blocking=False):
        raise HTTPException(409, "Another operation is in progress for this session")
    try:
        session = session_or_404(session_id)
        with store.connect() as db:
            db.execute("UPDATE sessions SET status = 'deleting' WHERE id = ?", (session_id,))
        try:
            deleted = savant.client().files.delete(session["file_id"])
            if not deleted.deleted:
                raise RuntimeError("Savant did not confirm file deletion")
        except Exception as exc:
            from openai import NotFoundError
            if not isinstance(exc, NotFoundError):
                raise upstream_error(exc) from exc
        store.delete_source(session_id)
        with store.connect() as db:
            db.execute("DELETE FROM sessions WHERE id = ?", (session_id,))
        return {"deleted": True}
    finally:
        lock.release()


dist = Path(__file__).resolve().parent.parent / "frontend" / "dist"
if dist.exists():
    app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

    @app.get("/")
    def frontend():
        return FileResponse(dist / "index.html")
