# Savant Document Explorer

A local web MVP that turns a document into a narrated SVG explainer using SubQ Savant. Pause, ask a question, watch an animated answer, then return to the original. The visual presets are inspired by animation styles, not copies of the linked animation skills. No Tauri app or video rendering is included.

## Setup

Requirements: Python 3.11+, [uv](https://docs.astral.sh/uv/), Node.js and pnpm. From the project root:

```powershell
uv sync --group dev
pnpm --dir frontend install
pnpm --dir frontend build
$env:SUBQ_API_KEY = "your-key"
uv run uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

Open `http://127.0.0.1:8000`. Set the key in your shell; `.env.example` lists the optional environment variables, but is not automatically loaded. For frontend development run `pnpm --dir frontend dev` in a second terminal and open `http://127.0.0.1:5173`.

`requirements.txt` is an export of the locked production dependencies for environments that need it. Regenerate it after dependency changes with `uv export --no-dev --no-hashes --no-emit-project --output-file requirements.txt`; use `uv sync` for normal development.

The local service is intended for one user. Keep it bound to loopback; it has no authentication and is not designed to be exposed to a network. Keep the API key private. The model defaults to `subq-savant-1.4` and the API base URL to `https://api.subq.ai/v1`; override with `SUBQ_MODEL` and `SUBQ_BASE_URL`. Set `SAVANT_DB_PATH` to change the SQLite database location.

## How it works

Upload one PDF, DOC/DOCX, TXT, MD, CSV, TSV, JSON, JSONL, XML, PNG, JPEG or WebP per session. Documents are limited to 50 MiB and images to 10 MiB. Savant also validates the actual file content. Choose a preset and create the explainer. Browser speech synthesis narrates each scene; captions remain visible when speech is unavailable. Pausing and resuming restarts narration at the current scene. Asking a question pauses the explainer; after the answer, use **Return to explainer** and **Play** to resume. Saved sessions and question history survive backend restarts.

The app validates model-generated SVG against a restricted element and attribute allowlist and renders it in a sandboxed frame with a restrictive content security policy. Scripts, links, external assets and arbitrary CSS are not allowed. Complex or invalid model output can fail generation; retry if necessary. Savant responses, including reasoning, may take time and incur provider charges.

Session metadata, generated content and conversation identifiers are saved locally in SQLite. The uploaded file is stored by Savant until you delete the session. Deletion attempts to remove the provider file first; failures remain visible and can be retried. Savant may separately retain conversation responses according to its own policy: deleting the session does not claim to erase those responses. If a database write fails immediately after upload, cleanup is attempted and any failure is logged. Consult [SubQ's retention documentation](https://docs.subq.ai/using-the-api/data-retention/) before uploading sensitive documents.

## Tests

```powershell
uv run pytest
pnpm --dir frontend test
pnpm --dir frontend build
```

Tests use a fake provider. For an optional live smoke test, configure `SUBQ_API_KEY`, start the app, and upload a small document you own. Generate an explainer, ask a question, reload the page, then delete the session and verify its file is removed from your SubQ account. Live tests transmit your document to SubQ and may incur charges.
