# BRAINWASH

**Behavioral Reel Algorithm Injecting Notes With Artificial Social Hooks** — whole-corpus AI study reels built for the [SubQ Contextmaxxing Competition](https://subq.ai/contextmax).

Drop entire textbooks, lecture slides, notes, GitHub repositories, and web pages into one shared **Library**, and turn millions of tokens into a swipeable mobile feed of entertaining animated reels—complete with cross-document contradiction receipts, streaming doubts, full-syllabus DMs, and push alerts on your phone.

## Why Savant (`subq-savant-1.4`) Is Mandatory Here

Any app that slices a PDF into chapters and summarizes one chapter at a time only needs a 15K-token model and retrieval. **BRAINWASH bans chunking and RAG completely.**

1. **One 4.0M-Token Window (`0 RAG`):** Every uploaded PDF, Markdown/text file, image, GitHub repository, and website is loaded straight into `subq-savant-1.4` (`SUBQ_BASE_URL=https://api.subq.ai/v1`), using SubQ's `/v1/files` upload endpoint for large sources.
2. **Whole-Library Cross-Examination:** Because Savant holds every source simultaneously, it surfaces what retrieval misses—exposing **contradictions** where lecture slides disagree with a textbook, **gaps** where a derivation skips a crucial rule, **recurrences** linking early fundamentals to later sections, and cross-source **connections** with verbatim page/slide quotes.
3. **Shared KV Prefix Cache Across Every Action (`prompt_cache_key="library"`):** The full library context stays pinned as a cached prefix across curriculum mapping, reel script generation, comment doubts, and full-library DMs—visible live in the `X / 4.0M tokens · 0 RAG · Y% KV-cached` meter.

## How BRAINWASH Works

- **Whole-Library Curriculum & Receipts (`subq-savant-1.4`):** Reads your entire Library in memory **once** on upload (`CurriculumPlan`) to map 12–24 teachable topics across all sources, extract concrete `key_facts`, and seed cross-library `faux_comments` with verbatim receipts—and handles all comment doubts and DMs against the full cached syllabus.
- **Unpredictable Visual Styles + User Choice (`backend/skills/`):** Each reel randomly picks one of 15 visual styles (`anthropic`, `breakdown`, `dan-koe`, `graph`, `kurzgesagt`, `low-poly`, `map-route`, `minecraft`, `minimalistic-graphics`, `ps2`, `roblox`, `sims`, `stick-figure`, `vox`, `zach-d-films`), scripts 3–4 punchy beats from Savant's extracted facts without re-sending the books, and renders bespoke HTML/GSAP/Three.js/Canvas animations in parallel via DeepSeek (`deepseek-flash` / `DeepSeek-V4.1-Flash-1214`, fallbacks: `deepseek-v4-pro`, `subq-savant-1.4`).
- **Per-Beat Chromium Visual Verification:** Every beat is seek-rendered in headless Chromium before publishing to catch blank frames, overflow, or static animations automatically.
- **27 Kyutai Pocket TTS Voices:** Each reel randomly pairs a voice from Kyutai Pocket TTS's 27 built-in voices (or pin/filter via `POCKET_TTS_VOICE` / `POCKET_TTS_VOICES`) synced directly to beat durations.
- **Expo Go Phone App + Standalone Web App:** Pure `#000000` AMOLED UI with Metropolis typography, streaming SSE doubts & persistent DMs, 1-click offline `.html` reel sharing, and live notifications when Savant finishes reading, generates new reels, answers comments, or replies in DMs.

## Architecture

- `backend/`: Standalone FastAPI server (`subq-savant-1.4`, vendored `gsap`/`three` in `backend/vendor/`, Kyutai Pocket TTS, Chromium CDP verifier, Expo Push relay).
- `mobile/`: Native **Expo Go** (SDK 58) app for Android & iOS (`WebView` reel player, `expo-audio` narration sync, native document picker, offline `.html` sharing, local & remote push notifications).
- `frontend/`: Standalone Vite + React web client (`VITE_API_BASE_URL`).

## Setup

### 1. Backend (`backend/`)

Requirements: Python 3.11+, [uv](https://docs.astral.sh/uv/).

```powershell
uv sync --group dev
```

Configure `.env` (see [.env.example](.env.example)):
- `SUBQ_API_KEY` (required — powers `subq-savant-1.4` whole-library reading, scripts, doubts, and DMs)
- `DEEPSEEK_API_KEY` (recommended — powers `deepseek-flash` (`DeepSeek-V4.1-Flash-1214`) and `deepseek-v4-pro` for reel script + HTML animation generation)
- `GITHUB_ACCESS_TOKEN` (optional — enables GitHub repository inspection)
- `POCKET_TTS_VOICE` / `POCKET_TTS_VOICES` (optional — pin or restrict random Kyutai Pocket TTS voices)

Start the API server:

```powershell
uv run python backend/main.py
```

Running `backend/main.py` directly loads `.env`, listens on `0.0.0.0:8000`, and enables LAN access for phones (`ALLOWED_HOSTS` / `ALLOWED_ORIGINS` default to `*` when bound to `0.0.0.0`).

### 2. Phone App (`mobile/` via Expo Go)

```powershell
cd mobile
npm install
npx expo start
```

Scan the QR code in **Expo Go** on Android or iOS, open the **You** tab, enter `http://<YOUR-PC-LAN-IP>:8000` (or HTTPS tunnel URL) under **Backend Server URL**, and tap **Save & Test Ping**.

### 3. Standalone Web Client (`frontend/`)

```powershell
pnpm --dir frontend install
pnpm --dir frontend dev
```

Open `http://127.0.0.1:5173`. For standalone builds targeting a separate backend host, set `VITE_API_BASE_URL` (see [frontend/.env.example](frontend/.env.example)) and run `pnpm --dir frontend build`.

## API

- `GET /api/health` - server health check
- `GET /api/library`, `POST /api/library`, `POST /api/library/url`, `DELETE /api/library/{id}` - unified Savant Library documents, token/KV-cache stats, and topic roadmap
- `POST /api/library/rebuild`, `POST /api/library/more` - rebuild curriculum or generate the next batch (optional `{ "skill": "..." }`)
- `POST /api/topics/{id}/generate`, `POST /api/topics/{id}/retry` - generate or regenerate a topic reel (optional `{ "skill": "..." }`)
- `GET /api/feed`, `GET /api/bundles/{id}` - chronological reel feed, HTML scene, and cross-library receipts
- `GET /api/bundles/{id}/export` - download standalone self-contained `.html` reel with inlined scripts, audio, captions, and receipts
- `GET /api/bundles/{id}/scenes/{index}/audio` - Pocket TTS beat narration
- `GET /api/bundles/{id}/comments`, `POST /api/bundles/{id}/comments`, `POST /api/bundles/{id}/comments/stream` - seeded faux comments + live/streaming Savant doubts
- `GET /api/dms`, `POST /api/dms`, `POST /api/dms/{id}/messages`, `POST /api/dms/{id}/messages/stream` - persistent full-library DMs with streaming replies
- `POST /api/push/register`, `GET /api/push/status`, `POST /api/push/test` - Expo push token registration and relay
- `GET /api/events` - live pipeline & reply progress (SSE)

## Tests

```powershell
uv run pytest
pnpm --dir frontend test
npm --prefix mobile test
```
