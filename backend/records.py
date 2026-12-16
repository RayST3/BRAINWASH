"""Agno-session records for packs, insights and DM threads, plus source files on disk."""

import logging
import mimetypes
import os
import shutil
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
PACK = "pack"
INSIGHT = "insight"
DM = "dm"
TEXT_EXTENSIONS = {".txt", ".md", ".csv", ".tsv", ".json", ".jsonl", ".xml"}
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp"}


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def estimate_tokens(chars: int) -> int:
    return max(0, int(chars) // 4)


def _save(data: dict) -> dict:
    agents.database().upsert_session(AgentSession(
        session_id=data["id"],
        agent_id=APP,
        user_id=USER,
        session_data=data,
    ))
    return data


def _load(session_id: str) -> dict | None:
    session = agents.database().get_session(session_id)
    data = getattr(session, "session_data", None) if session else None
    if isinstance(data, dict) and data.get("app") == APP:
        return data
    return None


def _delete(session_id: str) -> None:
    agents.database().delete_session(session_id)


def delete_record(session_id: str) -> None:
    _delete(session_id)


def _all(kind: str) -> list[dict]:
    sessions = agents.database().get_sessions(deserialize=True) or []
    return [
        session.session_data
        for session in sessions
        if isinstance(session, AgentSession)
        and isinstance(session.session_data, dict)
        and session.session_data.get("app") == APP
        and session.session_data.get("kind") == kind
    ]


# --- Sources ---------------------------------------------------------------

def source_dir(pack_id: str) -> Path:
    return agents.database_path().parent / "sources" / pack_id


def save_source(pack_id: str, filename: str, raw: bytes) -> Path:
    directory = source_dir(pack_id)
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / filename
    target.write_bytes(raw)
    return target


# --- SubQ Files API --------------------------------------------------------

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
        time.sleep(2)


def delete_provider_file(file_id: str) -> None:
    response = httpx.delete(
        f"{_api_base()}/files/{file_id}",
        headers={"Authorization": f"Bearer {os.environ.get('SUBQ_API_KEY', '')}"},
        timeout=30,
    )
    response.raise_for_status()


def ensure_uploaded(pack_id: str, filename: str) -> str:
    pack = get_pack(pack_id)
    source = next((s for s in pack["sources"] if s["filename"] == filename), None) if pack else None
    if source is None:
        raise ValueError("Source not found")
    if not source.get("file_id"):
        path = get_source_path(pack_id, filename)
        if path is None:
            raise ValueError("Source file is missing")
        source["file_id"] = upload_provider_file(filename, path.read_bytes())
        source["file_uploaded_at"] = now()
        _save(pack)
    uploaded_at = source.get("file_uploaded_at")
    started = datetime.fromisoformat(uploaded_at).timestamp() if uploaded_at else 0.0
    deadline = started + float(os.environ.get("SUBQ_FILE_WAIT", "600"))
    try:
        wait_for_provider_file(source["file_id"], deadline)
    except ProviderFileError:
        broken_id = source.pop("file_id", None)
        _save(pack)
        if broken_id:
            try:
                delete_provider_file(broken_id)
            except Exception:
                logger.exception("Could not delete failed Savant file %s", broken_id)
        raise
    return source["file_id"]


def extract_pdf_text(path: Path) -> str:
    from pypdf import PdfReader

    logging.getLogger("pypdf").setLevel(logging.ERROR)
    reader = PdfReader(str(path))
    pages = []
    for index, page in enumerate(reader.pages, start=1):
        content = (page.extract_text() or "").strip()
        if content:
            pages.append(f"[Page {index}]\n{content}")
    return "\n\n".join(pages).strip()


def convert_to_text(pack_id: str, filename: str) -> str:
    pack = get_pack(pack_id)
    source = next((s for s in pack["sources"] if s["filename"] == filename), None) if pack else None
    if source is None:
        raise ValueError("Source not found")
    path = get_source_path(pack_id, filename)
    if path is None:
        raise ValueError("Source file is missing")
    text = extract_pdf_text(path)
    if not text:
        raise RuntimeError(f"Savant could not process {filename} and no text could be extracted from it")
    if source.get("file_id"):
        try:
            delete_provider_file(source["file_id"])
        except Exception:
            logger.exception("Could not delete failed Savant file %s", source["file_id"])
    data = text.encode("utf-8")
    new_name = f"{path.stem}.txt"
    save_source(pack_id, new_name, data)
    path.unlink(missing_ok=True)
    pack["sources"] = [s for s in pack["sources"] if s["filename"] != filename] + [{
        "filename": new_name,
        "kind": "text",
        "bytes": len(data),
        "chars": len(text),
        "tokens": estimate_tokens(len(text)),
        "added_at": now(),
    }]
    _save(_refresh_corpus(pack))
    return new_name


def delete_provider_files(pack_id: str) -> None:
    pack = get_pack(pack_id)
    if pack is None:
        return
    for source in pack["sources"]:
        if not source.get("file_id"):
            continue
        try:
            delete_provider_file(source["file_id"])
        except Exception:
            logger.exception("Could not delete Savant file %s", source["file_id"])


def get_source_path(pack_id: str, filename: str) -> Path | None:
    target = source_dir(pack_id) / filename
    return target if target.is_file() else None


def delete_source(pack_id: str) -> None:
    directory = source_dir(pack_id)
    if directory.exists():
        shutil.rmtree(directory, ignore_errors=True)


# --- Packs -----------------------------------------------------------------

def _refresh_corpus(pack: dict) -> dict:
    text_chars = sum(int(source.get("chars") or 0) for source in pack["sources"])
    pack["corpus"] = {
        "chars": text_chars,
        "tokens": estimate_tokens(text_chars),
        "sources": len(pack["sources"]),
        "files": sum(1 for source in pack["sources"] if source.get("kind") == "file"),
        "images": sum(1 for source in pack["sources"] if source.get("kind") == "image"),
        "bytes": sum(int(source.get("bytes") or 0) for source in pack["sources"]),
    }
    return pack


def create_pack(title: str | None = None) -> dict:
    pack = {
        "app": APP,
        "kind": PACK,
        "id": str(uuid.uuid4()),
        "title": (title or "Untitled pack").strip()[:120],
        "status": "processing",
        "error": None,
        "sources": [],
        "created_at": now(),
        "analyst_usage": None,
    }
    return _save(_refresh_corpus(pack))


def get_pack(pack_id: str) -> dict | None:
    data = _load(pack_id)
    return data if data and data.get("kind") == PACK else None


def list_packs() -> list[dict]:
    return sorted(_all(PACK), key=lambda item: item["created_at"], reverse=True)


def update_pack(pack_id: str, **fields) -> dict | None:
    pack = get_pack(pack_id)
    if pack is None:
        return None
    pack.update(fields)
    return _save(pack)


def set_pack_status(pack_id: str, status: str, error: str | None = None) -> None:
    update_pack(pack_id, status=status, error=error)


def add_source(pack_id: str, filename: str, raw: bytes) -> dict:
    pack = get_pack(pack_id)
    if pack is None:
        raise ValueError("Pack not found")
    save_source(pack_id, filename, raw)
    previous = next((s for s in pack["sources"] if s["filename"] == filename), None)
    if previous and previous.get("file_id"):
        try:
            delete_provider_file(previous["file_id"])
        except Exception:
            logger.exception("Could not delete replaced Savant file %s", previous["file_id"])
    suffix = Path(filename).suffix.lower()
    kind = "text" if suffix in TEXT_EXTENSIONS else ("image" if suffix in IMAGE_EXTENSIONS else "file")
    source = {
        "filename": filename,
        "kind": kind,
        "bytes": len(raw),
        "chars": len(raw) if kind == "text" else 0,
        "tokens": estimate_tokens(len(raw)) if kind == "text" else 0,
        "added_at": now(),
    }
    pack["sources"] = [s for s in pack["sources"] if s["filename"] != filename] + [source]
    _save(_refresh_corpus(pack))
    return source


def _url_filename(url: str) -> str:
    host = (url.split("//", 1)[-1].split("/")[0] or "web").replace(":", "-")
    return f"{host}-{uuid.uuid4().hex[:8]}.md"


async def add_url_source(pack_id: str, url: str) -> dict:
    agent = agents.ingestion_agent()
    run = await agents.with_backoff(lambda: agent.arun(f"Fetch this URL and return it as Markdown.\nURL: {url}"))
    text = str(run.content or "").strip()
    if not text:
        raise ValueError("Could not fetch that URL")
    return add_source(pack_id, _url_filename(url), text.encode("utf-8"))


# --- Insights --------------------------------------------------------------

def replace_insights(pack_id: str, insights: list[dict]) -> list[dict]:
    from .bundles import delete_bundle

    for old in list_insights(pack_id):
        delete_bundle(old["id"])
        _delete(old["id"])
    for idx, insight in enumerate(insights):
        _save({
            "app": APP,
            "kind": INSIGHT,
            "id": str(uuid.uuid4()),
            "pack_id": pack_id,
            "idx": idx,
            "insight_kind": insight["kind"],
            "title": insight["title"],
            "summary": insight["summary"],
            "receipts": insight["receipts"],
            "skill": "",
            "status": "queued",
            "error": None,
            "created_at": now(),
            "completed_at": None,
        })
    return list_insights(pack_id)


def list_insights(pack_id: str) -> list[dict]:
    return sorted(
        (insight for insight in _all(INSIGHT) if insight["pack_id"] == pack_id),
        key=lambda item: item["idx"],
    )


def get_insight(insight_id: str) -> dict | None:
    data = _load(insight_id)
    return data if data and data.get("kind") == INSIGHT else None


def _update_insight(insight_id: str, **fields) -> dict | None:
    insight = get_insight(insight_id)
    if insight is None:
        return None
    insight.update(fields)
    return _save(insight)


def set_insight_skill(insight_id: str, skill: str) -> None:
    _update_insight(insight_id, skill=skill)


def set_insight_status(insight_id: str, status: str, error: str | None = None) -> None:
    insight = get_insight(insight_id)
    if insight is None:
        return
    fields = {"status": status, "error": error}
    if status in {"ready", "failed"}:
        fields["completed_at"] = now()
    _update_insight(insight_id, **fields)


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
