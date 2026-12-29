# Interview agent

How an interview runs, from invite code to scored report. Setup is in
[setup.md](setup.md); endpoints and configuration are in
[operations.md](operations.md).

## Code map

| File | Responsibility |
|---|---|
| `backend/app/main.py` | API endpoints, access control, rate limits, final evaluation |
| `backend/app/agent.py` | The interviewer: question topics, difficulty, interview length |
| `backend/app/storage.py` | Local CSV and Google Sheets, and recovery after a restart |
| `frontend/src/pages/Interview.tsx` | The candidate's screen: recording, proctoring, submitting |
| `frontend/src/lib/proctoring.ts` | Turns face detections into proctoring events |
| `frontend/src/lib/interviewSession.ts` | Keeps progress across a page refresh |

## Flow of an interview

1. `GET /api/start` redeems the invite code and returns a signed session id. The
   other candidate endpoints refuse any id that was not issued this way.
2. The first question, "Introduce yourself.", is fixed in the frontend.
3. For each answer the frontend calls:
   1. `/api/transcribe`: Groq Whisper turns the recording into text. The audio is
      not stored. Recording stops by itself after 2 minutes.
   2. `/api/save`: stores the question, answer and proctoring counts.
   3. `/api/chat`: returns the next question.
4. `/api/log/{session_id}` scores the interview and returns the report.

The frontend sends the number of the question being answered with each
`/api/chat` call. Repeating a number returns the question already generated, so a
retry never advances the interview twice. A failed call changes no interview state.

## Roles

| Value sent by the frontend | Interview |
|---|---|
| `hr` | HR / Managerial |
| `data_analytics` | Data Analytics |
| `datascience` | Data Science |
| `ai_engineer` | AI Engineer |

Any other value runs the HR interview. To add a role, update `DOMAIN_QUESTIONS`
and `_DOMAIN_ALIASES` in `agent.py` and `ROLES` in `frontend/src/roles.ts`.

## How questions are chosen

- **Topics.** Each turn the model sees up to 8 random topics from the role's list
  that have not been covered yet.
- **Required topics.** The three technical roles always include 2 SQL and 2 Python
  questions, spread across the interview. They are asked and answered aloud; the
  candidate is never asked to write code.
- **Difficulty.** Starts at 3 on a scale of 1 to 5. The model rates each answer
  STRONG, ADEQUATE or WEAK, which moves the level up, not at all, or down.
- **Length.** 9 questions, extended one at a time up to 15 while the candidate is
  doing well: more strong answers than weak ones recently, and a last answer that
  was not weak or skipped.
- **Skipped answers.** Detected in code rather than by the model. An answer counts
  as skipped if it is under 12 characters, or if almost nothing remains besides a
  phrase such as "I don't know" or "skip this".

The ratings and topic labels are removed before the candidate sees a question.

## LLM providers

`LLM_PROVIDER_ORDER` sets the order (`openai,groq` in the code, `groq,openai` in
`render.yaml`). Providers without a key are left out. If one fails or returns no
question, the next is tried. Transcription and the final evaluation always use Groq.

## Scoring

- The transcript is scored from 0 to 10 with written feedback and percentages for
  communication, technical knowledge and problem-solving.
- An interview with fewer than 9 answers loses 0.8 points per missing answer
  (`INCOMPLETE_PENALTY_PER_QUESTION`).
- The result is saved with the interview, so every later view shows the same score
  and feedback. A new answer discards it and the next view scores again.
- Opening a result while the interview is still running shows a temporary score.

## Storage

- Google Sheets holds one row per interview and is the lasting record. Writes are
  queued and retried in the background; a row that still fails goes to
  `sheet_dead_letter.jsonl`.
- New columns must be added at the end of `CSV_HEADERS`. Inserting one earlier
  would put existing rows under the wrong headings.
- After a restart, a session's row is read back from the sheet before anything is
  added to it. The agent picks up at the same question and knows what was already
  asked. Difficulty starts again from the middle level.

## License

Proprietary. See [LICENSE](../LICENSE).
