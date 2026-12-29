"""Interview data must survive a server restart, an early look at the results,
and a deploy that points at a different spreadsheet."""
import os
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app import agent, main, storage
from tests.test_sheet_writes import FakeSheet


queued: dict = {}


@pytest.fixture
def env(monkeypatch, tmp_path):
    """A fake sheet wired to the real write path. Queued writes are sent by
    calling flush(), not by the background thread."""
    sheet = FakeSheet([list(storage.CSV_HEADERS)])
    state = SimpleNamespace(sheet=sheet, opened=[], online=True, score=8.0, llm_calls=0, on_llm=None)

    def get_sheet(username=None):
        state.opened.append(username or storage.SHEET_NAME)
        if not state.online:
            raise ConnectionError("sheets down")
        return sheet

    def create(**kwargs):
        state.llm_calls += 1
        if state.on_llm:
            state.on_llm()
        text = f"SCORE: {state.score}\nFEEDBACK:\n## Overall Performance\nfine"
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=text))])

    monkeypatch.setattr(storage, "DATA_DIR", str(tmp_path))
    monkeypatch.setattr(storage, "_creds", object())
    monkeypatch.setattr(storage, "_get_sheet", get_sheet)
    # Not the real queue: another test module may have left its worker running.
    monkeypatch.setattr(storage, "_enqueue_sync", lambda row: queued.update({row["Session_id"]: row}))
    monkeypatch.setattr(main, "_get_groq", lambda: SimpleNamespace(
        chat=SimpleNamespace(completions=SimpleNamespace(create=create))))
    monkeypatch.setattr(main, "_flush_store", lambda store: None)
    monkeypatch.setattr(main, "_flush_eval_store", lambda store: None)

    def wipe():
        main._session_qa.clear()
        main._eval_store.clear()
        main._rate_buckets.clear()
        agent._sessions.clear()
        storage._complete_sessions.clear()
        queued.clear()
        storage.invalidate_rows_cache()
        if os.path.exists(storage._csv_file()):
            os.remove(storage._csv_file())

    state.restart = wipe
    wipe()
    yield state
    wipe()


client = TestClient(main.app)


def save(sid, n, **extra):
    r = client.post("/api/save", json={"session_id": sid, "question": f"q{n}", "answer": f"answer {n}",
                                       "name": "Asha", **extra})
    assert r.status_code == 200, r.text
    return r.json()


def flush():
    for row in queued.values():
        assert storage._sync_sheet_now(row) == "data stored"
    queued.clear()


def sheet_row(env, sid):
    rows = [r for r in env.sheet.rows if r and r[0] == sid]
    assert len(rows) == 1, "one row per session"
    return dict(zip(storage.CSV_HEADERS, rows[0]))


def answers(row):
    return [row[f"A{i}"] for i in range(1, int(row["QuestionsAnswered"]) + 1)]


# ── Restart mid-interview ─────────────────────────────────────────────────

def test_restart_keeps_earlier_answers_and_metadata(env):
    for n in range(1, 5):
        save("s", n, tab_switches=n, movement_events=4, consent_accepted_at="2026-01-01T00:00:00Z")
    flush()
    started = sheet_row(env, "s")["StartedAt"]
    env.restart()

    save("s", 5, tab_switches=1)
    flush()

    row = sheet_row(env, "s")
    assert answers(row) == [f"answer {n}" for n in range(1, 6)]
    assert row["TabSwitches"] == "4"
    assert row["MovementFlag"] == "YES"
    assert row["ConsentAcceptedAt"] == "2026-01-01T00:00:00Z"
    assert row["StartedAt"] == started
    assert [e["Answer"] for e in main._session_qa["s"]] == answers(row)


def test_result_after_restart_covers_every_answer_and_reaches_the_sheet(env):
    for n in range(1, 9):
        save("s", n)
    flush()
    env.restart()
    save("s", 9)

    result = client.get("/api/log/s").json()
    flush()
    assert result["questions_answered"] == 9
    assert result["score"] == 8.0
    assert sheet_row(env, "s")["Score"] == "8.0"


def test_sheet_unreadable_after_restart_still_loses_nothing(env):
    for n in range(1, 4):
        save("s", n)
    flush()
    env.restart()

    env.online = False
    save("s", 4)            # cannot be restored yet
    env.online = True
    flush()                 # so the write itself has to merge
    assert answers(sheet_row(env, "s")) == [f"answer {n}" for n in range(1, 5)]

    save("s", 5)            # restored on the next save
    flush()
    assert answers(sheet_row(env, "s")) == [f"answer {n}" for n in range(1, 6)]
    assert len(main._session_qa["s"]) == 5


def test_retry_of_an_answer_saved_before_the_restart_is_a_duplicate(env):
    save("s", 1)
    save("s", 2, answer="- starts like a formula")
    flush()
    env.restart()
    assert save("s", 2, answer="- starts like a formula").get("duplicate") is True


def test_session_started_in_this_process_needs_no_sheet_read(env, monkeypatch):
    monkeypatch.delenv("ADMIN_PASSWORD", raising=False)
    monkeypatch.delenv("INVITE_CODES", raising=False)
    sid = client.get("/api/start").json()["session_id"]
    env.opened.clear()
    save(sid, 1)
    assert env.opened == []


def test_reopening_an_old_result_does_not_change_its_recorded_score(env):
    for n in range(1, 10):
        save("s", n)
    client.get("/api/log/s")
    flush()
    env.restart()
    env.score = 5.0
    client.get("/api/log/s")
    flush()
    assert sheet_row(env, "s")["Score"] == "8.0"


# ── Results opened before the interview is over ───────────────────────────

def test_early_look_does_not_freeze_the_score(env):
    for n in range(1, 4):
        save("s", n)
    early = client.get("/api/log/s").json()
    assert early["score"] == pytest.approx(3.2)
    for n in range(4, 10):
        save("s", n)
    flush()
    assert sheet_row(env, "s")["Score"] == "", "the early score is out of date"

    final = client.get("/api/log/s").json()
    flush()
    assert final["score"] == 8.0
    assert "Incomplete" not in final["feedback"]
    assert sheet_row(env, "s")["Score"] == "8.0"
    calls = env.llm_calls
    assert client.get("/api/log/s").json() == final
    assert env.llm_calls == calls, "an unchanged interview is not evaluated again"


def test_answer_saved_during_evaluation_is_not_covered_by_it(env):
    for n in range(1, 9):
        save("s", n)

    def answer_arrives():
        env.on_llm = None
        save("s", 9)

    env.on_llm = answer_arrives
    assert client.get("/api/log/s").json()["questions_answered"] == 8
    flush()
    assert sheet_row(env, "s")["Score"] == ""
    assert client.get("/api/log/s").json()["score"] == 8.0


def test_early_look_keeps_the_live_interview_state(env):
    state = agent._get_or_create_session("s", "datascience")
    state.question_count = 3
    for n in range(1, 4):
        save("s", n)
    client.get("/api/log/s")
    assert agent._sessions["s"] is state
    for n in range(4, 10):
        save("s", n)
    client.get("/api/log/s")
    assert "s" not in agent._sessions


# ── SHEET_NAME ────────────────────────────────────────────────────────────

def test_writes_go_to_the_configured_spreadsheet(env, monkeypatch):
    monkeypatch.setattr(storage, "SHEET_NAME", "Staging")
    save("s", 1)
    flush()
    client.get("/api/log/s")
    flush()
    assert set(env.opened) == {"Staging"}
