"""Agno-session records for the unified Library (documents, curriculum topics, DM threads)."""

import logging
import mimetypes
import os
import shutil
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

import httpx
from agno.session.agent import AgentSession

from . import agents

logger = logging.getLogger(__name__)

APP = "savant-feed"
USER = "local"
LIBRARY = "library"
LIBRARY_ID = "library-state"
DOC = "doc"
TOPIC = "topic"
DM = "dm"
PUSH_TOKEN = "push_token"
TEXT_EXTENSIONS = {".txt", ".md", ".csv", ".tsv", ".json", ".jsonl", ".xml"}
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp"}
_db_lock = threading.RLock()


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def estimate_tokens(chars: int) -> int:
    return max(0, int(chars) // 4)


def _save(data: dict) -> dict:
    with _db_lock:
        agents.database().upsert_session(AgentSession(
            session_id=data["id"],
            agent_id=APP,
            user_id=USER,
            session_data=data,
        ))
        return data


def _load(session_id: str) -> dict | None:
    with _db_lock:
        session = agents.database().get_session(session_id)
        data = getattr(session, "session_data", None) if session else None
        if isinstance(data, dict) and data.get("app") == APP:
            return data
        return None


def _delete(session_id: str) -> None:
    with _db_lock:
        agents.database().delete_session(session_id)


def delete_record(session_id: str) -> None:
    _delete(session_id)


def _all(kind: str) -> list[dict]:
    with _db_lock:
        sessions = agents.database().get_sessions(deserialize=True) or []
        return [
            session.session_data
            for session in sessions
            if isinstance(session, AgentSession)
            and isinstance(session.session_data, dict)
            and session.session_data.get("app") == APP
            and session.session_data.get("kind") == kind
        ]


# --- Files on disk & SubQ Files API ----------------------------------------

def source_dir() -> Path:
    return agents.database_path().parent / "sources" / "library"


def save_source_file(filename: str, raw: bytes) -> Path:
    directory = source_dir()
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / filename
    target.write_bytes(raw)
    return target


def get_source_path(filename: str) -> Path | None:
    target = source_dir() / filename
    return target if target.is_file() else None


def _api_base() -> str:
    return os.environ.get("SUBQ_BASE_URL", "https://api.subq.ai/v1").rstrip("/")


def _files_client():
    from openai import OpenAI

    return OpenAI(
        api_key=os.environ.get("SUBQ_API_KEY") or "not-provided",
        base_url=_api_base(),
        timeout=float(os.environ.get("SUBQ_TIMEOUT", "600")),
    )


def upload_provider_file(filename: str, raw: bytes) -> str:
    suffix = Path(filename).suffix.lower()
    mime = "text/plain" if suffix in TEXT_EXTENSIONS else (mimetypes.guess_type(filename)[0] or "application/octet-stream")
    uploaded = _files_client().files.create(
        file=(filename, raw, mime),
        purpose="assistants",
    )
    return uploaded.id


class ProviderFileError(RuntimeError):
    def __init__(self, file_id: str):
        super().__init__(f"Savant could not process file {file_id}")
        self.file_id = file_id


def wait_for_provider_file(file_id: str, deadline: float) -> None:
    client = _files_client()
    while True:
        uploaded = client.files.retrieve(file_id)
        status = getattr(uploaded, "status", "processed")
        if status == "processed":
            return
        if status == "error":
            raise ProviderFileError(file_id)
        if time.time() > deadline:
            raise TimeoutError(f"Savant has not finished processing file {file_id}")
        time.sleep(1)


def delete_provider_file(file_id: str) -> None:
    response = httpx.delete(
        f"{_api_base()}/files/{file_id}",
        headers={"Authorization": f"Bearer {os.environ.get('SUBQ_API_KEY', '')}"},
        timeout=30,
    )
    response.raise_for_status()


def ensure_uploaded(doc_id: str) -> str:
    doc = get_document(doc_id)
    if doc is None:
        raise ValueError("Document not found")
    if doc.get("file_id") and doc.get("file_ready"):
        return doc["file_id"]
    if not doc.get("file_id"):
        path = get_source_path(doc["filename"])
        if path is None:
            raise ValueError("Source file is missing")
        doc["file_id"] = upload_provider_file(doc["filename"], path.read_bytes())
        doc["file_uploaded_at"] = now()
        doc["file_ready"] = False
        _save(doc)
    uploaded_at = doc.get("file_uploaded_at")
    started = datetime.fromisoformat(uploaded_at).timestamp() if uploaded_at else 0.0
    deadline = started + float(os.environ.get("SUBQ_FILE_WAIT", "600"))
    try:
        wait_for_provider_file(doc["file_id"], deadline)
    except ProviderFileError:
        broken_id = doc.pop("file_id", None)
        doc["file_ready"] = False
        _save(doc)
        if broken_id:
            try:
                delete_provider_file(broken_id)
            except Exception:
                logger.exception("Could not delete failed Savant file %s", broken_id)
        raise
    doc["file_ready"] = True
    _save(doc)
    return doc["file_id"]


def extract_pdf_text(path: Path) -> str:
    try:
        import pymupdf
    except ImportError:
        try:
            import fitz as pymupdf
        except ImportError:
            pymupdf = None
    if pymupdf is not None:
        pages = []
        with pymupdf.open(str(path)) as pdf:
            for index, page in enumerate(pdf, start=1):
                content = (page.get_text("text") or "").strip()
                if content:
                    pages.append(f"[Page {index}]\n{content}")
        return "\n\n".join(pages).strip()

    from pypdf import PdfReader

    logging.getLogger("pypdf").setLevel(logging.ERROR)
    reader = PdfReader(str(path))
    pages = []
    for index, page in enumerate(reader.pages, start=1):
        content = (page.extract_text() or "").strip()
        if content:
            pages.append(f"[Page {index}]\n{content}")
    return "\n\n".join(pages).strip()


def convert_to_text(doc_id: str) -> str:
    doc = get_document(doc_id)
    if doc is None:
        raise ValueError("Document not found")
    path = get_source_path(doc["filename"])
    if path is None:
        raise ValueError("Source file is missing")
    text = extract_pdf_text(path)
    if not text:
        raise RuntimeError(f"Savant could not process {doc['filename']} and no text could be extracted from it")
    if doc.get("file_id"):
        try:
            delete_provider_file(doc["file_id"])
        except Exception:
            logger.exception("Could not delete failed Savant file %s", doc["file_id"])
    data = text.encode("utf-8")
    new_name = f"{path.stem}.txt"
    save_source_file(new_name, data)
    path.unlink(missing_ok=True)
    doc.update({
        "filename": new_name,
        "kind_type": "text",
        "bytes": len(data),
        "chars": len(text),
        "tokens": estimate_tokens(len(text)),
        "file_id": None,
        "file_uploaded_at": None,
        "file_ready": False,
    })
    _save(doc)
    return new_name


# --- Library state & documents ---------------------------------------------

def get_library_state() -> dict:
    state = _load(LIBRARY_ID)
    if state and state.get("kind") == LIBRARY:
        return state
    return _save({
        "app": APP,
        "kind": LIBRARY,
        "id": LIBRARY_ID,
        "title": "Study Library",
        "status": "idle",
        "error": None,
        "curriculum_usage": None,
        "started_at": None,
        "updated_at": now(),
    })


def update_library_state(**fields) -> dict:
    state = get_library_state()
    state.update(fields)
    state["updated_at"] = now()
    return _save(state)


def set_library_status(status: str, error: str | None = None) -> dict:
    state = get_library_state()
    fields: dict = {"status": status, "error": error}
    if status == "processing":
        fields["started_at"] = now()
    elif status == "generating":
        if not state.get("started_at"):
            fields["started_at"] = now()
    else:
        fields["started_at"] = None
    return update_library_state(**fields)


def library_stats() -> dict:
    docs = list_documents()
    text_chars = sum(int(doc.get("chars") or 0) for doc in docs)
    return {
        "chars": text_chars,
        "tokens": estimate_tokens(text_chars),
        "sources": len(docs),
        "files": sum(1 for doc in docs if doc.get("kind_type") == "file"),
        "images": sum(1 for doc in docs if doc.get("kind_type") == "image"),
        "bytes": sum(int(doc.get("bytes") or 0) for doc in docs),
    }


def cache_stats() -> dict:
    from .bundles import _all_bundles

    total_in = 0
    total_cached = 0
    state = get_library_state()
    curr = state.get("curriculum_usage") or {}
    total_in += int(curr.get("input_tokens") or 0)
    total_cached += int(curr.get("cache_read_tokens") or 0)

    for bundle in _all_bundles():
        usage = bundle.get("script_usage") or bundle.get("usage") or {}
        total_in += int(usage.get("input_tokens") or 0)
        total_cached += int(usage.get("cache_read_tokens") or 0)
        for comment in bundle.get("comments") or []:
            c_usage = comment.get("usage") or {}
            total_in += int(c_usage.get("input_tokens") or 0)
            total_cached += int(c_usage.get("cache_read_tokens") or 0)

    for thread in list_dms():
        for msg in thread.get("messages") or []:
            m_usage = msg.get("usage") or {}
            total_in += int(m_usage.get("input_tokens") or 0)
            total_cached += int(m_usage.get("cache_read_tokens") or 0)

    cache_pct = round((total_cached / total_in) * 100) if total_in > 0 else 0
    return {
        "input_tokens": total_in,
        "cache_read_tokens": total_cached,
        "cache_pct": min(100, max(0, cache_pct)),
        "context_limit": 4_000_000,
    }


def list_documents() -> list[dict]:
    return sorted(_all(DOC), key=lambda item: item["added_at"], reverse=True)


def get_document(doc_id: str) -> dict | None:
    data = _load(doc_id)
    return data if data and data.get("kind") == DOC else None


def add_document(filename: str, raw: bytes, source_url: str | None = None) -> dict:
    existing = next((doc for doc in _all(DOC) if doc["filename"] == filename), None)
    if existing and existing.get("file_id"):
        try:
            delete_provider_file(existing["file_id"])
        except Exception:
            logger.exception("Could not delete replaced Savant file %s", existing["file_id"])
    save_source_file(filename, raw)
    suffix = Path(filename).suffix.lower()
    kind_type = "text" if suffix in TEXT_EXTENSIONS else ("image" if suffix in IMAGE_EXTENSIONS else "file")
    text_len = len(raw.decode("utf-8", errors="replace")) if kind_type == "text" else 0
    doc = {
        "app": APP,
        "kind": DOC,
        "id": existing["id"] if existing else str(uuid.uuid4()),
        "filename": filename,
        "kind_type": kind_type,
        "source_url": source_url,
        "bytes": len(raw),
        "chars": text_len,
        "tokens": estimate_tokens(text_len),
        "file_id": None,
        "file_uploaded_at": None,
        "file_ready": False,
        "added_at": now(),
    }
    return _save(doc)


def _url_filename(url: str) -> str:
    host = (url.split("//", 1)[-1].split("/")[0] or "web").replace(":", "-")
    return f"{host}-{uuid.uuid4().hex[:8]}.md"


async def add_url_document(url: str) -> dict:
    agent = agents.ingestion_agent()
    run = await agents.with_backoff(lambda: agent.arun(f"Fetch this URL and return it as Markdown.\nURL: {url}"))
    text = str(run.content or "").strip()
    if not text:
        raise ValueError("Could not fetch that URL")
    return add_document(_url_filename(url), text.encode("utf-8"), source_url=url)


def delete_document(doc_id: str) -> None:
    doc = get_document(doc_id)
    if doc is None:
        return
    if doc.get("file_id"):
        try:
            delete_provider_file(doc["file_id"])
        except Exception:
            logger.exception("Could not delete Savant file %s", doc["file_id"])
    path = get_source_path(doc["filename"])
    if path is not None:
        path.unlink(missing_ok=True)
    _delete(doc_id)


def clear_library_files() -> None:
    for doc in list_documents():
        delete_document(doc["id"])
    directory = source_dir()
    if directory.exists():
        shutil.rmtree(directory, ignore_errors=True)


# --- Curriculum Topics -----------------------------------------------------

def replace_topics(topics: list[dict], initial_batch: int = 4) -> list[dict]:
    from .bundles import get_bundle

    existing_ready: dict[str, dict] = {}
    for old in list_topics():
        key = (old.get("title") or "").strip().lower()
        if old.get("status") == "ready" and get_bundle(old["id"]) is not None and key and key not in existing_ready:
            existing_ready[key] = old
        _delete(old["id"])

    claimed_ids: set[str] = set()
    queued_new = 0
    for idx, topic in enumerate(topics):
        key = (topic.get("title") or "").strip().lower()
        prior = existing_ready.get(key)
        if prior is not None and prior["id"] not in claimed_ids:
            claimed_ids.add(prior["id"])
            _save({
                **prior,
                "idx": idx,
                "chapter_ref": topic["chapter_ref"],
                "title": topic["title"],
                "concept_summary": topic["concept_summary"],
            })
            continue
        status = "queued" if queued_new < initial_batch else "pending"
        if status == "queued":
            queued_new += 1
        _save({
            "app": APP,
            "kind": TOPIC,
            "id": str(uuid.uuid4()),
            "idx": idx,
            "chapter_ref": topic["chapter_ref"],
            "title": topic["title"],
            "concept_summary": topic["concept_summary"],
            "key_facts": topic.get("key_facts") or [],
            "faux_comments": topic.get("faux_comments") or [],
            "skill": "",
            "status": status,
            "error": None,
            "created_at": now(),
            "completed_at": None,
        })
    return list_topics()


def list_topics() -> list[dict]:
    return sorted(_all(TOPIC), key=lambda item: item["idx"])


def get_topic(topic_id: str) -> dict | None:
    data = _load(topic_id)
    return data if data and data.get("kind") == TOPIC else None


def _update_topic(topic_id: str, **fields) -> dict | None:
    topic = get_topic(topic_id)
    if topic is None:
        return None
    topic.update(fields)
    return _save(topic)


def set_topic_skill(topic_id: str, skill: str) -> None:
    _update_topic(topic_id, skill=skill)


def set_topic_details(topic_id: str, key_facts: list[str], faux_comments: list[dict]) -> None:
    _update_topic(topic_id, key_facts=key_facts, faux_comments=faux_comments)


def set_topic_status(topic_id: str, status: str, error: str | None = None) -> None:
    topic = get_topic(topic_id)
    if topic is None:
        return
    fields = {"status": status, "error": error}
    if status in {"ready", "failed"}:
        fields["completed_at"] = now()
    _update_topic(topic_id, **fields)


# --- DMs -------------------------------------------------------------------

def create_dm(title: str = "Savant") -> dict:
    return _save({
        "app": APP,
        "kind": DM,
        "id": str(uuid.uuid4()),
        "title": title,
        "messages": [],
        "created_at": now(),
        "updated_at": now(),
    })


def get_dm(thread_id: str) -> dict | None:
    data = _load(thread_id)
    return data if data and data.get("kind") == DM else None


def list_dms() -> list[dict]:
    threads = _all(DM)
    for thread in threads:
        messages = thread.get("messages") or []
        thread["last_message"] = messages[-1]["text"][:140] if messages else ""
    return sorted(threads, key=lambda item: item["updated_at"], reverse=True)


def delete_dm(thread_id: str) -> None:
    _delete(thread_id)


def append_dm_message(thread_id: str, message: dict) -> None:
    thread = get_dm(thread_id)
    if thread is None:
        return
    thread.setdefault("messages", []).append(message)
    thread["updated_at"] = now()
    _save(thread)


def _push_token_id(token: str) -> str:
    return f"push-{token}"


def save_push_token(token: str, platform: str = "android", device_name: str = "") -> dict:
    clean = token.strip()
    record = {
        "id": _push_token_id(clean),
        "app": APP,
        "kind": PUSH_TOKEN,
        "token": clean,
        "platform": (platform or "android").strip()[:32],
        "device_name": (device_name or "").strip()[:120],
        "updated_at": now(),
    }
    return _save(record)


def list_push_tokens() -> list[dict]:
    return _all(PUSH_TOKEN)


def delete_push_token(token: str) -> None:
    _delete(_push_token_id(token.strip()))
