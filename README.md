# Savant Feed

Upload your documents, GitHub repositories or websites once and get a personal, swipeable feed of short animated explainer videos. Each source is divided into chapters by SubQ Savant, and every chapter becomes its own narrated animation in a randomly chosen visual style so the feed never feels repetitive.

Built with [Agno](https://docs.agno.com) and AgentOS. SubQ Savant does the long-context work: one request reads the whole document and outlines it, and each chapter video is generated from the full source in parallel.

## Setup

Requirements: Python 3.11+, [uv](https://docs.astral.sh/uv/), Node.js and pnpm for the frontend.

```powershell
uv sync --group dev
pnpm --dir frontend install
pnpm --dir frontend build
$env:SUBQ_API_KEY = "your-key"
uv run uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

Or load a `.env` file directly: `uv run --env-file .env uvicorn backend.main:app --port 8000`.

Open `http://127.0.0.1:8000`. `.env.example` lists the optional environment variables.

## How it works

- **One chapter agent** takes any source: PDF, text, image, or a GitHub/website URL (fetched with Agno's built-in GitHub and website tools). It returns a structured chapter list, and for URLs it also stores the fetched Markdown as the source.
- **One video agent per chapter** runs in parallel, with no concurrency cap. Each chapter is randomly assigned one of the animation skills in `backend/skills/`, loaded through Agno's native Skills support, and the finished HTML bundle is saved as soon as it is ready.
- Chapters can fail independently; a retry endpoint regenerates just that chapter.
- The feed ranks finished videos by recency and by the styles and chapters you like, so it adapts to you.
- **Kyutai Pocket TTS** narrates each scene locally on CPU, with cached WAV output.
- Sessions, runs and traces live in AgentOS storage; app data lives in SQLite (`SAVANT_DB_PATH`, default `data/sessions.sqlite3`).

## API

- `POST /api/documents` - upload one or more files
- `POST /api/documents/url` - add a GitHub repository or website
- `GET /api/documents`, `GET /api/documents/{id}`, `DELETE /api/documents/{id}`
- `GET /api/feed` - your ranked video feed
- `GET /api/bundles/{id}` - scenes (HTML, narration, duration)
- `GET /api/bundles/{id}/scenes/{index}/audio` - Pocket TTS narration
- `POST /api/chapters/{id}/like`, `POST /api/chapters/{id}/retry`
- `GET /api/events` - live pipeline events (SSE)
- `GET /api/skills` - available animation skills

AgentOS adds its own routes for agents, sessions and runs under `/agents` and `/sessions`.

## Tests

```powershell
uv run pytest
pnpm --dir frontend test
```

## Using Savant

SubQ Savant is the only language model in the app. Its long context is what makes the product possible: the whole uploaded document (or fetched repository) is analyzed in a single request to produce the chapter structure, and every parallel chapter job receives the full source again rather than a retrieval snippet. The model is configured through `SUBQ_BASE_URL` and `SUBQ_MODEL` and is accessed with Agno's OpenAI-compatible Responses adapter.
