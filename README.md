# Savant Feed

Upload your textbooks, lecture slides, notes, GitHub repositories, or websites into one shared **Library**, and get a swipeable feed of engaging animated teaching reels.

Built with [Agno](https://docs.agno.com) and AgentOS:
- **SubQ Savant (`subq-savant-1.4`)** holds your **entire Library** in one long-context window (no chunking, no RAG) to map out a full topic roadmap across all chapters/sources, write hook-and-metaphor teaching scripts, seed cross-library **faux comments** (`Contradiction`, `Recurrence`, `Gap`, `Connection` with verbatim receipts), and answer live Doubts and DMs.
- **Gemini 4 Hydrogen** (with **Gemini 3.8 Flash** and **Groq Qwen 3.8 27B** fallbacks) generates self-contained HTML/GSAP/Three.js animations in randomly selected visual styles from `backend/skills/`.
- **Kyutai Pocket TTS** narrates each beat locally on CPU with cached WAV output.

## Setup

Requirements: Python 3.11+, [uv](https://docs.astral.sh/uv/), Node.js and pnpm for the frontend.

```powershell
uv sync --group dev
pnpm --dir frontend install
pnpm --dir frontend build
```

Configure `.env` (see [.env.example](.env.example)):
- `SUBQ_API_KEY` (required — powers whole-library curriculum, scripts, doubts, and DMs)
- `GOOGLE_API_KEY` (recommended — powers `gemini-4-hydrogen` and `gemini-3.8-flash` for fast HTML reel rendering)
- `GROQ_API_KEY` (optional fallback — powers `qwen/qwen3.8-27b`)

Run the server:

```powershell
uv run --env-file .env uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

Open `http://127.0.0.1:8000`.

## API

- `GET /api/library` - unified Library documents, token stats, and mapped topic roadmap
- `POST /api/library`, `POST /api/library/url` - upload files or ingest a GitHub/website URL
- `DELETE /api/library/{id}` - remove a document
- `POST /api/library/rebuild`, `POST /api/library/more` - rebuild curriculum or generate the next batch of reels
- `POST /api/topics/{id}/generate`, `POST /api/topics/{id}/retry` - generate or retry a specific topic reel
- `GET /api/feed` - ranked reel feed
- `GET /api/bundles/{id}` - continuous HTML animation, beat narration/durations, and seeded faux comments
- `GET /api/bundles/{id}/scenes/{index}/audio` - Pocket TTS narration
- `GET /api/bundles/{id}/comments`, `POST /api/bundles/{id}/comments` - seeded cross-library faux comments + live whole-library doubts
- `GET /api/dms`, `POST /api/dms`, `POST /api/dms/{id}/messages` - full-library DM chat
- `GET /api/events` - live pipeline progress (SSE)

## Tests

```powershell
uv run pytest
pnpm --dir frontend test
```
