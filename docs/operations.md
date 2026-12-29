# Operations reference

Internal notes. Not for distribution.

---

## APIs Used and How to Get Them

### 1. Groq API — **Required**

Used for: audio transcription (Whisper) and interview evaluation (openai/gpt-oss-120b), and the interview agent itself.

**Get it:**
1. Go to [console.groq.com](https://console.groq.com)
2. Sign up for a free account
3. Navigate to **API Keys** → **Create API Key**
4. Copy the key (starts with `gsk_...`)

**Environment variable:**
```
GROQ_API_KEY=gsk_xxxxxxxxxxxxxxxxxxxx
```

**Free tier limits:** 14,400 requests/day, 30 requests/minute (as of 2025).

---

### 2. OpenAI API — **Optional**

Used for: the AI interviewer agent (`gpt-4o-mini`), as well as or instead of Groq. If one provider fails, the other is tried. Groq alone is enough to run everything.

**Get it:**
1. Go to [platform.openai.com/api-keys](https://platform.openai.com/api-keys)
2. Sign in / create an account and set up billing (no free tier — usage is billed per token)
3. Click **Create new secret key**
4. Copy the key (starts with `sk-...`)

**Environment variable:**
```
OPENAI_API_KEY=sk-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

**Pricing:** `gpt-4o-mini` is $0.15 / 1M input tokens, $0.60 / 1M output tokens (as of 2026) — chosen specifically for low per-interview cost.

---

### 3. Google Sheets API — **Optional, needed in production**

Used for: the lasting record of every interview. Without it interviews are only in local files, which Render's free tier wipes on every deploy and restart.

**Get it (Service Account method):**
1. Go to [console.cloud.google.com](https://console.cloud.google.com)
2. Create a project (or select an existing one)
3. Enable the **Google Sheets API** and **Google Drive API** in *APIs & Services → Library*
4. Go to *APIs & Services → Credentials → Create Credentials → Service Account*
5. Fill in a name, click **Create and Continue**, then **Done**
6. Click the service account you just created → **Keys** tab → **Add Key → Create new key → JSON**
7. Download the `.json` file — this is your credentials file
8. Open the file and copy its entire contents as a single-line JSON string
9. Create a Google Sheet named **"Interview"** (or whatever `SHEET_NAME` is set to) and share it (Editor access) with the `client_email` from the credentials JSON

**Environment variable:**
```
google_credentials_json={"type":"service_account","project_id":"...","private_key_id":"...","private_key":"-----BEGIN RSA PRIVATE KEY-----\n...\n-----END RSA PRIVATE KEY-----\n","client_email":"...","client_id":"...","auth_uri":"...","token_uri":"...","auth_provider_x509_cert_url":"...","client_x509_cert_url":"..."}
```

> Paste the full JSON as one line — no line breaks.

---

### 4. VITE_API_URL — **Required for production**

Tells the frontend where the backend is hosted.

**Environment variable (frontend build):**
```
VITE_API_URL=https://your-backend.onrender.com
```

For local development this defaults to `http://127.0.0.1:8000` if not set.

---

## Environment Variables Summary

### Backend — `backend/.env`

| Variable | Default | Description |
|---|---|---|
| `GROQ_API_KEY` | required | Transcription, evaluation and the interviewer |
| `ADMIN_PASSWORD` | unset | Password for the admin console. Setting it also requires an invite code to start an interview |
| `OPENAI_API_KEY` | unset | Second LLM provider for the interviewer |
| `google_credentials_json` | unset | Service account JSON on one line. Without it, interviews are only on local disk |
| `SHEET_NAME` | `Interview` | Spreadsheet that interviews are read from and written to |
| `INVITE_CODES` | unset | Comma-separated codes that always work, any number of times |
| `ALLOWED_ORIGINS` | `*` | Comma-separated frontend addresses allowed to call the API |
| `SESSION_SECRET` | derived from `GROQ_API_KEY` | Signs session ids. Changing it ends interviews in progress |
| `CLIENT_IP_HEADER` | `CF-Connecting-IP` on Render, otherwise unset | Header holding the real client IP. See [Client addresses](#client-addresses) |
| `DATA_DIR` | `backend/` | Folder for local files. Point it at a mounted disk to keep them |
| `LLM_PROVIDER_ORDER` | `openai,groq` | Order in which providers are tried |
| `GROQ_MODEL` / `OPENAI_MODEL` / `WHISPER_MODEL` | `openai/gpt-oss-120b` / `gpt-4o-mini` / `whisper-large-v3-turbo` | Model names |
| `LLM_TIMEOUT_SECONDS` / `LLM_MAX_RETRIES` | `45` / `1` | Per LLM call |
| `INCOMPLETE_PENALTY_PER_QUESTION` | `0.8` | Points lost per answer missing below 9 |
| `SESSION_TTL_SECONDS` | `21600` (6 hours) | How long a session id is accepted, and idle sessions are kept |
| `MAX_TRACKED_SESSIONS` / `MAX_STORED_SESSIONS` | `500` / `400` | Memory bounds |
| `GLOBAL_RATE_LIMIT` | `240` | Requests per minute per client, all endpoints |
| `MAX_BODY_BYTES` | `12582912` (12 MB) | Largest request accepted |
| `SHEET_CACHE_TTL_SECONDS` | `45` | How long sheet reads are cached |
| `SHEET_SYNC_MAX_ATTEMPTS` / `SHEET_SYNC_BASE_BACKOFF` / `SHEET_SYNC_MAX_PENDING` | `6` / `5` / `500` | Retrying failed sheet writes |
| `LOG_LEVEL` | `INFO` | |
| `PORT` | `8000` | Only when started with `python -m app.main` |

### Frontend — build-time env

| Variable | Description |
|---|---|
| `VITE_API_URL` | Address of the backend. Required for production |
| `VITE_AUTHOR_NAME` | Attribution in the footer and PDF report. Empty hides it |
| `VITE_COPYRIGHT_HOLDER` | Legal owner shown in the footer and PDF report. Must match LICENSE |

These are read when the site is built, so changing one needs a new build.

---

## API Endpoints

FastAPI serves interactive documentation with every field at `/docs`.

### Candidate

| Method | Path | Session id | Description |
|---|---|---|---|
| `GET` | `/api/start?code=...` | creates one | Redeem an invite code. Returns `session_id` |
| `POST` | `/api/transcribe` | required | Form data: `file` (audio, up to 10 MB) and `session_id`. Returns `transcript` |
| `POST` | `/api/save` | required | Save one question and answer, with proctoring counts |
| `POST` | `/api/chat` | required | Send an answer, get the next question |
| `GET` | `/api/log/{session_id}` | in the path | Score and feedback. Anyone with the id can open it |

"Required" means an id issued by `/api/start` in the last 6 hours; anything else
gets a 401. Results stay available after that, including for older interviews.

```json
POST /api/chat
{
  "session_id": "<from /api/start>",
  "message": "candidate's answer text",
  "domain": "datascience",
  "name": "Jane Doe",
  "question_number": 3
}
```

```json
POST /api/save
{
  "session_id": "<from /api/start>",
  "question": "What is overfitting?",
  "answer": "When a model memorizes training data...",
  "name": "Jane Doe",
  "email": "jane@example.com",
  "role": "datascience"
}
```

### Admin

All except `verify` need the token it returns, in an `X-Admin-Token` header. A
token lasts 6 hours or until the server restarts.

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/admin/verify` | Exchange the admin password for a token |
| `POST` | `/api/admin/invite` | Create a single-use invite code, valid for 24 hours |
| `GET` | `/api/admin/invites` | List invite codes and who used them |
| `DELETE` | `/api/admin/invite/{code}` | Delete an invite code |
| `GET` | `/api/admin/results` | Search interviews. Query: `q`, `limit`, `offset`, `refresh` |
| `GET` | `/api/admin/evidence/{session_id}` | Photos taken when several faces were in view |

Codes created here are lost when the server restarts on a host without a
permanent disk. `INVITE_CODES` are not.

### Health

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/check` | Basic check that the API is up |
| `GET` | `/api/healthz` | Session counts and Google Sheets status. `degraded` means interviews are not reaching the sheet |

---

## Rate Limiting

Going over a limit returns 429. Limits are held in memory and reset on restart.

| What | Limit per client |
|---|---|
| All endpoints together | 240 per minute |
| `/api/start` | 10 per minute, 60 per hour |
| `/api/chat` | 30 per minute, 300 per hour |
| `/api/save` | 40 per minute |
| `/api/transcribe` | 60 per minute |
| `/api/log` | 20 per minute, 120 per hour |
| `/api/admin/verify` | 5 per 15 minutes |
| Other admin endpoints | 60 per minute each; forced refresh of results 10 per minute |

Limits that do not depend on the client's address:

- Each interview: 60 `/api/chat` and 120 `/api/transcribe` calls per hour, and 40
  saved answers in total.
- Wrong admin passwords: 100 per 15 minutes from everyone together. Reaching this
  blocks new admin sign-ins until it clears. Admins already signed in are not
  affected.

### Client addresses

"Per client" means per IP address, which arrives in a header set by the hosting
proxy. The header must be one a caller cannot fake. On Render that is
`CF-Connecting-IP`, used automatically. Do not use `X-Forwarded-For` there: a
caller can put anything at its start.

On another host, set `CLIENT_IP_HEADER` to the header its proxy sets. If it is
unset behind a proxy, all visitors count as one client and will hit the limits
together. The log warns if the named header is missing from requests.
