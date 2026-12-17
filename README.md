# Savant Feed

Upload your textbooks, lecture slides, notes, GitHub repositories, or websites into one shared **Library**, and get a swipeable mobile-first feed of engaging animated teaching reels—installable as a PWA on iOS and Android.

Built with [Agno](https://docs.agno.com) and AgentOS:
- **SubQ Savant (`subq-savant-1.4`)** holds your **entire Library** in one 4.0M-token context window (no chunking, no RAG) to map a fast topic roadmap across all chapters/sources, ground each reel's script and cross-library **faux comments** (`Contradiction`, `Recurrence`, `Gap`, `Connection` with verbatim receipts) from the shared KV prefix cache, and answer live Doubts and DMs.
- **Gemini 4 Hydrogen** (with **Gemini 3.8 Flash** and **Groq Qwen 3.8 27B** fallbacks) generates self-contained HTML/GSAP/Three.js animations in randomly selected visual styles from `backend/skills/`, verified beat-by-beat in headless Chromium before entering the feed.
- **Kyutai Pocket TTS** narrates each beat locally on CPU with cached WAV output.

## Key Features

- **4.0M-Token & KV-Cache HUD:** Live context and prefix-cache savings (`X / 4.0M tokens · 0 RAG · Y% KV-cached`) across the Feed header, Library, and Profile tabs.
- **Insights Board & Contradiction Filter:** Aggregate every cross-source contradiction, gap, recurrence, and connection with verbatim source receipts in one clickable board and jump straight to the matching reel.
- **1-Click Share / Export Reel:** Download any reel as a standalone self-contained `.html` file (with inlined JS/fonts, Pocket TTS voiceover audio, captions, and receipts) that plays offline with zero server setup.
- **Per-Beat Visual Verification:** Automatically checks every beat's safe-zone visibility and frame-to-frame motion in headless Chromium, retrying blank/static scenes before publishing.

## Setup

The project is split into three decoupled apps:
- `backend/`: standalone FastAPI + AgentOS API (with vendored `gsap`/`three` assets in `backend/vendor/`).
- `frontend/`: standalone Vite + React web client (`VITE_API_BASE_URL`).
- `mobile/`: pure `#000000` AMOLED **Expo Go** app for Android and iOS.

### 1. Backend API (`backend/`)

Requirements: Python 3.11+, [uv](https://docs.astral.sh/uv/).

```powershell
uv sync --group dev
```

Configure `.env` (see [.env.example](.env.example)):
- `SUBQ_API_KEY` (required — powers whole-library curriculum, scripts, doubts, and DMs)
- `GOOGLE_API_KEY` or `GEMINI_API_KEY` (recommended — powers `gemini-4-hydrogen` and `gemini-3.8-flash` for HTML reel rendering)
- `GROQ_API_KEY` (optional fallback — powers `qwen/qwen3.8-27b`)
- `GITHUB_ACCESS_TOKEN` (optional — enables `GithubTools` for inspecting GitHub repo URLs)
- `ALLOWED_HOSTS`, `ALLOWED_ORIGINS` (set `*` or explicit LAN/origin URLs when connecting from a separate web origin or phone)

Run the API server:

```powershell
uv run --env-file .env uvicorn backend.main:app --host 0.0.0.0 --port 8000
```

### 2. Standalone Web Client (`frontend/`)

```powershell
pnpm --dir frontend install
pnpm --dir frontend dev
```

Open `http://127.0.0.1:5173`. For standalone production builds pointing to a remote API, set `VITE_API_BASE_URL` (see [frontend/.env.example](frontend/.env.example)) and run `pnpm --dir frontend build`.

### 3. Mobile App on Phone (`mobile/` via Expo Go)

```powershell
cd mobile
npm install
npx expo start
```

Scan the QR code in **Expo Go** on Android or iOS, then open the **You** tab -> **Backend Server URL** (e.g. `http://<YOUR-LAN-IP>:8000` or your HTTPS tunnel URL) and tap **Save & Test Ping**.

## API

- `GET /api/library` - unified Library documents, token/KV-cache stats, and mapped topic roadmap
- `POST /api/library`, `POST /api/library/url` - upload files or ingest a GitHub/website URL
- `DELETE /api/library/{id}` - remove a document
- `POST /api/library/rebuild`, `POST /api/library/more` - rebuild curriculum or generate the next batch of reels
- `POST /api/topics/{id}/generate`, `POST /api/topics/{id}/retry` - generate or retry a specific topic reel
- `GET /api/feed` - ranked reel feed (with seeded cross-library `faux_comments`)
- `GET /api/bundles/{id}` - continuous HTML animation, beat narration/durations, and seeded faux comments
- `GET /api/bundles/{id}/export` - download a standalone self-contained HTML reel with audio, captions, and receipts
- `GET /api/bundles/{id}/scenes/{index}/audio` - Pocket TTS narration
- `GET /api/bundles/{id}/comments`, `POST /api/bundles/{id}/comments` - seeded cross-library faux comments + live whole-library doubts
- `GET /api/dms`, `POST /api/dms`, `POST /api/dms/{id}/messages` - full-library DM chat
- `GET /api/events` - live pipeline progress (SSE)

## Tests

```powershell
uv run pytest
pnpm --dir frontend test
```
