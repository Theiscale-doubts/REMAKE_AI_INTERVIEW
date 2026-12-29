# Setup

How to run VoxHire locally and deploy it. Environment variables, endpoints and
limits are in [operations.md](operations.md); how the interview itself works is
in [interview-agent.md](interview-agent.md).

## Prerequisites

- Python 3.11
- Node.js 22 and pnpm 10 (`corepack enable` picks the version in `package.json`)
- A Groq API key. This alone is enough to run everything.
- Optional: an OpenAI key (second LLM provider) and a Google service account
  (durable storage). Without Google Sheets, interviews are kept only on local disk.

## Run locally

Backend, on `http://localhost:8000`:

```bash
cd backend
python -m venv venv && source venv/bin/activate
pip install -r requirements.txt
cp .env.example .env          # fill in GROQ_API_KEY and ADMIN_PASSWORD
uvicorn app.main:app --reload
```

Frontend, on `http://localhost:3000`:

```bash
cd frontend
pnpm install
pnpm dev
```

The frontend calls `http://127.0.0.1:8000` unless `VITE_API_URL` is set in
`frontend/.env`.

If the backend `.env` holds Google credentials, local interviews are written to
that spreadsheet. Set `SHEET_NAME` to a separate test sheet first.

To take an interview, open `/#/admin`, sign in with `ADMIN_PASSWORD`, create an
invite code, then use it at `/#/interview`. With neither `ADMIN_PASSWORD` nor
`INVITE_CODES` set, no code is needed.

## Commands

| Where | Command | What it does |
|---|---|---|
| `backend/` | `pytest` | Tests. Needs `pip install -r requirements-dev.txt`; no network or keys |
| `frontend/` | `pnpm test` | Unit tests |
| `frontend/` | `pnpm typecheck` | TypeScript check |
| `frontend/` | `pnpm build` | Production build into `dist/` |
| `frontend/` | `pnpm preview` | Serve the production build locally |
| `frontend/` | `pnpm format` | Format with Prettier |

GitHub Actions runs the tests, typecheck and build on every pull request and on
every push to `main` (`.github/workflows/ci.yml`).

## Deploy

Deploy the backend and frontend together when a change touches both, and avoid
doing it while an interview is running.

**Backend (Render).** `render.yaml` describes the service. Set the variables
marked `sync: false` in the Render dashboard. Keep it at one worker: sessions and
rate limits are held in memory.

The free tier's disk is wiped on every deploy and cold start, so Google Sheets is
the only lasting record of an interview. After deploying, check that
`/api/healthz` reports `"status": "ok"`.

**Frontend (Hostinger).** Set `VITE_API_URL` in `frontend/.env.production` to the
backend URL, then:

```bash
cd frontend
pnpm install && pnpm build
```

Upload the contents of `frontend/dist/`, including `.htaccess`, to
`public_html/`. The backend's `ALLOWED_ORIGINS` must list the site's address.

## Browser support

Interviews need HTTPS (or localhost), a camera, a microphone and fullscreen.
Chrome or Edge on a desktop is recommended. iPhones cannot be used, because their
browsers do not offer fullscreen to web pages.

## Troubleshooting

| Symptom | Cause |
|---|---|
| Camera or microphone blocked | Allow both in the browser's site settings and refresh. Progress is kept |
| "This interview session is not valid or has expired" | More than 6 hours since the start, or the server's signing secret changed. Start again with a new code |
| `/api/healthz` says `degraded` | Google Sheets is not reachable; the `detail` field says why. Most often the sheet is not shared with the service account |
| First request takes about a minute | The free Render instance was asleep |
