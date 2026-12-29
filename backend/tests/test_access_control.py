"""Only a session started with an invite code may use the paid endpoints, and
rate limits cannot be dodged by forging headers."""
import subprocess
import sys
import time
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app import main

pytestmark = pytest.mark.real_sessions
client = TestClient(main.app, raise_server_exceptions=False)


@pytest.fixture(autouse=True)
def _isolated(monkeypatch):
    main._rate_buckets.clear()
    main._session_qa.clear()
    main._invite_store.clear()
    calls = []
    monkeypatch.setattr(main, "run_agent_turn", lambda **k: calls.append("chat") or {"question": "Next?"})
    monkeypatch.setattr(main, "save_qa_tool", lambda *a, **k: calls.append("save"))
    monkeypatch.setattr(main, "_flush_store", lambda store: None)
    monkeypatch.setattr(main, "_flush_invite_store", lambda store: None)
    monkeypatch.setattr(main, "_get_groq", lambda: SimpleNamespace(audio=SimpleNamespace(
        transcriptions=SimpleNamespace(create=lambda **k: calls.append("transcribe") or SimpleNamespace(
            text="a real spoken answer", segments=[])))))
    monkeypatch.setenv("INVITE_CODES", "GOODCODE")
    yield calls
    main._rate_buckets.clear()


def use_every_paid_endpoint(sid, ip="1.1.1.1"):
    h = {"X-Forwarded-For": ip}
    chat = {"message": "an answer"} | ({"session_id": sid} if sid is not None else {"session_id": ""})
    save = {"question": "q", "answer": "a"} | ({"session_id": sid} if sid is not None else {})
    form = {"session_id": sid} if sid is not None else {}
    return [
        client.post("/api/chat", json=chat, headers=h).status_code,
        client.post("/api/save", json=save, headers=h).status_code,
        client.post("/api/transcribe", files={"file": ("a.webm", b"audio")}, data=form, headers=h).status_code,
    ]


def test_a_session_from_an_invite_code_works_everywhere(_isolated):
    sid = client.get("/api/start?code=GOODCODE").json()["session_id"]
    assert len(sid) <= 64
    assert use_every_paid_endpoint(sid) == [200, 200, 200]
    assert _isolated == ["chat", "save", "transcribe"]


def _tampered():
    sid = main._new_session_id()
    uid, issued, sig = sid[:36], sid[37:45], sid[46:]
    later = f"{int(issued, 16) + 9999:08x}"
    return [
        None, "", "-", "--", "never-issued", "11111111-2222-3333-4444-555555555555",
        f"{uid}-{issued}", f"{uid}-{issued}-{'0' * 18}", f"{uid}-{later}-{sig}", f"x{sid[1:]}",
        f"{uid}-{issued}-" + "\u00e9" * 18,
    ]


@pytest.mark.parametrize("sid", _tampered())
def test_anything_else_is_refused_before_any_work(sid, _isolated):
    assert use_every_paid_endpoint(sid) == [401, 401, 401]
    assert _isolated == []


def test_a_session_expires(monkeypatch):
    sid = main._new_session_id()
    assert main._session_is_valid(sid)
    now = time.time()
    monkeypatch.setattr(main.time, "time", lambda: now + main.SESSION_TTL_SECONDS + 1)
    assert not main._session_is_valid(sid)


def test_a_session_survives_a_restart_but_not_a_different_secret():
    sid = main._new_session_id()
    code = ("import os,sys; os.environ['SESSION_SECRET']=sys.argv[2]; os.environ['GROQ_API_KEY']='test-key';"
            "from app import main; print(main._session_is_valid(sys.argv[1]))")
    import os
    same = os.environ.get("SESSION_SECRET", "")
    for secret, expected in ((same, "True"), ("another", "False")):
        out = subprocess.run([sys.executable, "-c", code, sid, secret], capture_output=True, text=True,
                             cwd=str(main._BACKEND_DIR)).stdout
        assert out.strip().endswith(expected), out


def test_one_session_cannot_make_unlimited_calls_from_many_addresses():
    sid = main._new_session_id()
    codes = [client.post("/api/chat", json={"session_id": sid, "message": "m"},
                         headers={"X-Forwarded-For": f"2.2.2.{i}"}).status_code for i in range(70)]
    assert codes.count(200) == 60 and codes[-1] == 429


# ── Client address ────────────────────────────────────────────────────────

def _guess(headers, password="wrong"):
    return client.post("/api/admin/verify", json={"password": password}, headers=headers).status_code


def test_forged_forwarded_for_does_not_reset_the_password_limit(monkeypatch):
    monkeypatch.setattr(main, "_CLIENT_IP_HEADER", "CF-Connecting-IP")   # as on Render
    codes = [_guess({"CF-Connecting-IP": "9.9.9.9", "X-Forwarded-For": f"8.8.8.{i}"}) for i in range(8)]
    assert codes == [401] * 5 + [429] * 3
    assert _guess({"CF-Connecting-IP": "9.9.9.8"}) == 401, "another client is not affected"


def test_only_the_last_forwarded_for_entry_counts():
    codes = [_guess({"X-Forwarded-For": f"8.8.8.{i}, 9.9.9.9"}) for i in range(8)]
    assert codes == [401] * 5 + [429] * 3


def test_no_header_is_trusted_unless_configured(monkeypatch):
    monkeypatch.setattr(main, "_CLIENT_IP_HEADER", "")
    codes = [_guess({"CF-Connecting-IP": f"8.8.8.{i}", "X-Forwarded-For": f"8.8.8.{i}"}) for i in range(8)]
    assert codes == [401] * 5 + [429] * 3


def test_guesses_spread_over_many_addresses_are_capped():
    codes = [_guess({"X-Forwarded-For": f"7.7.{i // 200}.{i % 200}"}) for i in range(110)]
    assert codes == [401] * 100 + [429] * 10


def test_correct_passwords_do_not_use_up_the_shared_cap(monkeypatch):
    monkeypatch.setenv("ADMIN_PASSWORD", "right")
    codes = [_guess({"X-Forwarded-For": f"6.6.{i // 200}.{i % 200}"}, "right") for i in range(110)]
    assert set(codes) == {200}


@pytest.mark.parametrize("stored,typed,status", [
    ("plain", "p\u00e9ss", 401), ("p\u00e4ss\u2713", "p\u00e4ss\u2713", 200), ("p\u00e4ss\u2713", "pass", 401),
])
def test_non_ascii_admin_passwords(monkeypatch, stored, typed, status):
    monkeypatch.setenv("ADMIN_PASSWORD", stored)
    assert _guess({}, typed) == status
