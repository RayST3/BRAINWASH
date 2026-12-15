# Savant Document Explorer

A local web MVP that turns a document into a narrated HTML animation using SubQ Savant. Pause, ask a question, watch an animated answer, then return to the original. No Tauri app or video rendering is included.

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

For local Kokoro narration, download the model files once (about 340 MB):

```powershell
New-Item -ItemType Directory -Force data\kokoro
curl.exe -L --fail -o data\kokoro\kokoro-v1.0.onnx https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1/kokoro-v1.0.onnx
curl.exe -L --fail -o data\kokoro\voices-v1.0.bin https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1/voices-v1.0.bin
```

Set `KOKORO_MODEL_DIR` to use another directory and `KOKORO_VOICE` to select a different voice (default `af_heart`). Synthesis runs locally and can take time on the first scene. If it fails, the player displays an error and offers silent playback with captions.

`requirements.txt` is an export of the locked production dependencies for environments that need it. Regenerate it after dependency changes with `uv export --no-dev --no-hashes --no-emit-project --output-file requirements.txt`; use `uv sync` for normal development.

The local service is intended for one user. Keep it bound to loopback; it has no authentication and is not designed to be exposed to a network. Keep the API key private. The model defaults to `subq-savant-1.4` and the API base URL to `https://api.subq.ai/v1`; override with `SUBQ_MODEL` and `SUBQ_BASE_URL`. Set `SAVANT_DB_PATH` to change the SQLite database location.

## How it works

Upload one PDF, DOC/DOCX, TXT, MD, CSV, TSV, JSON, JSONL, XML, PNG, JPEG or WebP per session. Documents are limited to 50 MiB and images to 10 MiB. Savant also validates the actual file content. Choose a style, optionally add instructions, and create the session. Savant first outlines the material using its existing chapters or logical sections, and you select a chapter to generate its animation on demand. Chapters and their answers are saved locally; selecting a generated chapter plays it without generating it again. Each chapter's generation branches from the outline, and questions branch from the explanation or answer being viewed. Existing sessions remain playable. Kokoro narrates each scene locally; captions remain visible. Asking a question pauses the explainer; after the answer, use **Return to explainer** and **Play** to resume.

The app shows upload, outlining, processing and generation stages, and streams each scene's HTML as text while Savant writes it. Completed HTML is passed unchanged to the player; chapters are animations, not video files. Savant requests use low reasoning effort and a 600-second streaming read timeout. Savant may still need time to begin its response. If the stream fails, partial code remains visible and you can retry, though another request may incur a charge.

The [animation skills](skills/README.md) appear in the selector. The selected skill and its browser template or engine are sent to Savant alongside the document and on follow-up questions. Savant adapts the reference to create HTML, CSS and JavaScript for each scene. The app provides local fonts, GSAP and Three.js that generated scenes can load. Generated output can vary and may not precisely match a reference.

Generated scenes run unchanged as scripts inside a sandboxed iframe. The sandbox is not a complete security boundary: generated code can make network requests or attempt navigation. Use only with documents you are comfortable sending to Savant and avoid viewing sensitive documents in generated animations. Complex or invalid model output can fail generation or playback; retry if necessary. Savant responses, including reasoning, may take time and incur provider charges. Older SVG sessions remain stored but are not playable in the HTML player.

Session metadata, generated content and conversation identifiers are saved locally in SQLite. The uploaded file is stored by Savant until you delete the session. Deletion attempts to remove the provider file first; failures remain visible and can be retried. Savant may separately retain conversation responses according to its own policy: deleting the session does not claim to erase those responses. If a database write fails immediately after upload, cleanup is attempted and any failure is logged. Consult [SubQ's retention documentation](https://docs.subq.ai/using-the-api/data-retention/) before uploading sensitive documents.

## Tests

```powershell
uv run pytest
pnpm --dir frontend test
pnpm --dir frontend build
```

Tests use a fake provider. For an optional live smoke test, configure `SUBQ_API_KEY`, start the app, and upload a small document you own. After the outline appears, select a chapter, ask a question, reload the page, then delete the session and verify its file is removed from your SubQ account. Live tests transmit your document to SubQ and may incur charges.

For a browser check, watch the status and HTML while generating an explainer, then pause it and ask a question. Confirm the answer also streams and the original resumes manually. If a stream fails, check that partial code remains visible before choosing whether to retry.
