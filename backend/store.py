import json
import os
import sqlite3
from pathlib import Path


def database_path() -> Path:
    return Path(os.environ.get("SAVANT_DB_PATH", "data/sessions.sqlite3"))


def connect() -> sqlite3.Connection:
    path = database_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path, timeout=30)
    db.row_factory = sqlite3.Row
    return db


def initialize() -> None:
    with connect() as db:
        db.execute("""CREATE TABLE IF NOT EXISTS sessions (
            id TEXT PRIMARY KEY, filename TEXT NOT NULL, file_id TEXT NOT NULL,
            is_image INTEGER NOT NULL, style TEXT NOT NULL, response_id TEXT,
            turns TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'ready',
            initial_prompt TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )""")
        columns = {row["name"] for row in db.execute("PRAGMA table_info(sessions)")}
        if "initial_prompt" not in columns:
            db.execute("ALTER TABLE sessions ADD COLUMN initial_prompt TEXT NOT NULL DEFAULT ''")
        if "chapters" not in columns:
            db.execute("ALTER TABLE sessions ADD COLUMN chapters TEXT")
        if "outline_response_id" not in columns:
            db.execute("ALTER TABLE sessions ADD COLUMN outline_response_id TEXT")


def get_session(session_id: str) -> dict | None:
    with connect() as db:
        row = db.execute("SELECT * FROM sessions WHERE id = ?", (session_id,)).fetchone()
    if row is None:
        return None
    result = dict(row)
    result["turns"] = json.loads(result["turns"])
    result["chapters"] = json.loads(result["chapters"]) if result["chapters"] is not None else None
    result["is_image"] = bool(result["is_image"])
    return result
