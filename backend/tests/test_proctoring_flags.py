"""Proctoring counters must survive the whole path: /api/save -> storage ->
the candidate's report AND the admin results list.

Two regressions motivated these:
  1. session_summary() dropped every counter, so the admin results list — the
     one screen a reviewer uses to judge candidates — showed a score with no
     integrity signal beside it.
  2. Tab switches and blocked copy attempts had been merged into a single
     number, which made it impossible to tell which had actually happened.

Google Sheets is stubbed by conftest (VOXHIRE_SKIP_DOTENV); nothing here
touches the network.
"""
import json

from app import main
from app import storage


def _save(session_id, **counters):
    storage.save_qa_tool(
        counters.pop("question", "Q?"), counters.pop("answer", "A."),
        session_id, name="Case", email="c@e.com", role="SWE", **counters,
    )


def test_counters_reach_the_candidate_report():
    sid = "proctor-report"
    _save(sid, tab_switches=1, copy_attempts=0, face_lost_count=0,
          face_lost_seconds=0, multiple_faces_count=0, movement_events=0)
    _save(sid, tab_switches=4, copy_attempts=5, face_lost_count=2,
          face_lost_seconds=12, multiple_faces_count=1, movement_events=7)

    rows = json.loads(storage._extract_from_csv(sid))
    res = main._build_result(rows, rows[0], 6.5, "## Communication (65%)")

    # Cumulative on the client, so the final report takes the highest seen.
    assert res.tab_switches == 4
    assert res.copy_attempts == 5
    assert res.face_lost_count == 2
    assert res.face_lost_seconds == 12
    assert res.multiple_faces_count == 1
    assert res.movement_events == 7


def test_tab_switches_and_copy_attempts_stay_distinct():
    """Merging them hid which behaviour actually occurred."""
    sid = "proctor-distinct"
    _save(sid, tab_switches=2, copy_attempts=9)
    rows = json.loads(storage._extract_from_csv(sid))
    res = main._build_result(rows, rows[0], 5.0, "")
    assert (res.tab_switches, res.copy_attempts) == (2, 9)


def test_admin_summary_includes_every_counter():
    sid = "proctor-admin"
    _save(sid, tab_switches=3, copy_attempts=4, face_lost_count=1,
          face_lost_seconds=8, multiple_faces_count=2, movement_events=6)

    row = next(r for r in storage._read_csv_rows(storage._csv_file())
               if r["Session_id"] == sid)
    summary = storage.session_summary(row)

    assert summary["tab_switches"] == 3
    assert summary["copy_attempts"] == 4
    assert summary["face_lost_count"] == 1
    assert summary["face_lost_seconds"] == 8
    assert summary["multiple_faces_count"] == 2
    assert summary["movement_events"] == 6


def test_clean_interview_reports_zeros_not_missing_keys():
    """The UI reads these unconditionally; absent keys would render blank."""
    sid = "proctor-clean"
    _save(sid)
    row = next(r for r in storage._read_csv_rows(storage._csv_file())
               if r["Session_id"] == sid)
    summary = storage.session_summary(row)
    for key in ("tab_switches", "copy_attempts", "face_lost_count",
                "face_lost_seconds", "multiple_faces_count", "movement_events"):
        assert summary[key] == 0, key


def test_copy_attempts_column_sits_after_the_qa_pairs():
    """Placement is load-bearing: _ensure_sheet_headers rewrites row 1 in place,
    so inserting a column mid-schema would silently re-label every existing
    sheet row's cells. New columns therefore go after the Q/A block — this
    asserts that invariant rather than pinning CopyAttempts to the very end,
    which stops being true the moment another column is added after it."""
    assert storage.CSV_HEADERS.index("CopyAttempts") > storage.CSV_HEADERS.index("A20")
    # Q/A pairs start immediately after BASE_HEADERS and must not have shifted.
    assert storage.CSV_HEADERS.index("Q1") == len(storage.BASE_HEADERS)


def test_save_endpoint_accepts_and_stores_copy_attempts():
    from fastapi.testclient import TestClient
    client = TestClient(main.app)
    sid = "proctor-endpoint"
    r = client.post("/api/save", json={
        "question": "Q?", "answer": "A.", "session_id": sid,
        "name": "Case", "email": "c@e.com", "role": "SWE",
        "tab_switches": 2, "copy_attempts": 7,
    })
    assert r.status_code == 200
    entry = main._session_qa[sid][0]
    assert entry["TabSwitches"] == 2
    assert entry["CopyAttempts"] == 7


# ── Movement flag and multi-face evidence ─────────────────────────────────

_JPEG = "data:image/jpeg;base64,"


def _row(sid):
    return next(r for r in storage._read_csv_rows(storage._csv_file())
                if r["Session_id"] == sid)


def test_movement_is_a_flag_raised_only_at_threshold():
    """A couple of sustained shifts is normal behaviour and must not be flagged."""
    below, at = "move-below", "move-at"
    _save(below, movement_events=storage.MOVEMENT_FLAG_THRESHOLD - 1)
    _save(at, movement_events=storage.MOVEMENT_FLAG_THRESHOLD)

    assert _row(below)["MovementFlag"] == "NO"
    assert _row(at)["MovementFlag"] == "YES"
    assert storage.session_summary(_row(below))["movement_flagged"] is False
    assert storage.session_summary(_row(at))["movement_flagged"] is True

    rows = json.loads(storage._extract_from_csv(at))
    assert main._build_result(rows, rows[0], 5.0, "").movement_flagged is True


def test_multi_face_photos_fill_slots_without_duplicates_or_overflow():
    sid = "multi-face-slots"
    a, b, c, d = (f"{_JPEG}{x}" for x in "abcd")
    _save(sid, multi_face_photos=[a])
    _save(sid, question="Q2", multi_face_photos=[a, b])   # a is a retry resend
    _save(sid, question="Q3", multi_face_photos=[c, d])   # d exceeds the cap

    row = _row(sid)
    assert [row[h] for h in storage.MULTI_FACE_PHOTO_HEADERS] == [a, b, c]
    assert storage.session_summary(row)["multi_face_photo_count"] == 3

    rows = json.loads(storage._extract_from_csv(sid))
    assert main._build_result(rows, rows[0], 5.0, "").multi_face_photo_count == 3


def test_new_columns_are_tail_appended():
    """Same invariant as CopyAttempts: nothing may shift the Q/A block."""
    for h in ["MovementFlag", *storage.MULTI_FACE_PHOTO_HEADERS]:
        assert storage.CSV_HEADERS.index(h) > storage.CSV_HEADERS.index("ConsentAcceptedAt")


def test_save_endpoint_filters_invalid_and_oversized_evidence():
    from fastapi.testclient import TestClient
    client = TestClient(main.app)
    sid = "multi-face-endpoint"
    good = _JPEG + "ok"
    r = client.post("/api/save", json={
        "question": "Q?", "answer": "A.", "session_id": sid,
        "multi_face_photos": [good, "javascript:alert(1)", _JPEG + "x" * 50_000],
    })
    assert r.status_code == 200
    assert main._session_qa[sid][0]["MultiFacePhotos"] == [good]
    assert storage.multi_face_photos(_row(sid)) == [good]

    rows = main._session_qa[sid]
    assert main._build_result(rows, rows[0], 5.0, "").multi_face_photo_count == 1


def test_csv_with_older_prefix_header_is_kept_not_archived(tmp_path, monkeypatch):
    """Tail-appended columns must not archive the live log."""
    path = tmp_path / "interview_log.csv"
    old = storage.CSV_HEADERS[:-4]
    path.write_text(",".join(old) + "\n" + ",".join(["old-sid"] + [""] * (len(old) - 1)) + "\n")
    storage._archive_if_stale(str(path))
    assert path.exists()
    assert storage._read_csv_rows(str(path))[0]["Session_id"] == "old-sid"


def test_oversized_images_are_kept_off_the_sheet_row():
    """One cell over the Sheets limit fails the whole row write."""
    sid = "oversized-images"
    big = _JPEG + "x" * storage.SHEET_CELL_IMAGE_LIMIT
    _save(sid, photo=big, multi_face_photos=[big])
    row = _row(sid)
    assert row["Photo"] == ""
    assert storage.multi_face_photos(row) == []
    assert row["A1"] == "A."   # the answer itself is still recorded


def test_duplicate_save_still_keeps_new_evidence():
    """A resubmit after a lost response is answered "ok, duplicate" and the
    client then drops its queued frames — so the server must keep them."""
    from fastapi.testclient import TestClient
    client = TestClient(main.app)
    sid = "multi-face-duplicate"
    first, later = _JPEG + "first", _JPEG + "later"
    body = {"question": "Q?", "answer": "A.", "session_id": sid}

    assert client.post("/api/save", json={**body, "multi_face_photos": [first]}).json() == {"status": "ok"}
    r = client.post("/api/save", json={**body, "multi_face_photos": [first, later]})
    assert r.json()["duplicate"] is True

    assert len(main._session_qa[sid]) == 1                 # answer not repeated
    assert main._session_qa[sid][0]["MultiFacePhotos"] == [first, later]
    row = _row(sid)
    assert storage.multi_face_photos(row) == [first, later]
    assert row["QuestionsAnswered"] == "1"


def test_interviews_from_before_the_flag_are_not_flagged():
    """Old MovementEvents came from a much noisier detector; without a stored
    MovementFlag they must not be reported as excessive movement."""
    sid = "move-legacy"
    _save(sid, movement_events=9)
    rows = storage._read_csv_rows(storage._csv_file())
    for r in rows:
        if r["Session_id"] == sid:
            r["MovementFlag"] = ""          # as on a row written before the column
    storage._write_csv_rows(storage._csv_file(), rows)

    row = _row(sid)
    assert storage.session_summary(row)["movement_flagged"] is False
    assert storage.session_summary(row)["movement_events"] == 9
    entries = json.loads(storage._extract_from_csv(sid))
    assert main._build_result(entries, entries[0], 5.0, "").movement_flagged is False

    # Same for an in-memory session saved before the flag existed.
    legacy = [{"Question": "Q", "Answer": "A", "MovementEvents": 9}]
    assert main._build_result(legacy, legacy[0], 5.0, "").movement_flagged is False


def test_evidence_photos_are_admin_only():
    from fastapi.testclient import TestClient
    client = TestClient(main.app)
    sid = "multi-face-admin"
    photo = _JPEG + "evidence"
    client.post("/api/save", json={"question": "Q?", "answer": "A.", "session_id": sid,
                                   "multi_face_photos": [photo]})

    # Not in the public report model at all.
    assert "multi_face_photos" not in main.InterviewResult.model_fields

    url = f"/api/admin/evidence/{sid}"
    assert client.get(url).status_code == 401
    assert client.get(url, headers={"X-Admin-Token": "nope"}).status_code == 401
    ok = client.get(url, headers={"X-Admin-Token": main._issue_admin_token()})
    assert ok.status_code == 200 and ok.json() == {"photos": [photo]}

    # Falls back to the durable store when the in-memory session is gone.
    main._session_qa.pop(sid)
    storage.invalidate_rows_cache()
    ok = client.get(url, headers={"X-Admin-Token": main._issue_admin_token()})
    assert ok.json() == {"photos": [photo]}


def test_too_many_evidence_photos_never_block_the_answer():
    """Photos are optional; an over-long list must be trimmed, not rejected
    along with the answer it rides with."""
    from fastapi.testclient import TestClient
    client = TestClient(main.app)
    sid = "multi-face-overflow"
    photos = [f"{_JPEG}{i}" for i in range(5)]
    r = client.post("/api/save", json={"question": "Q?", "answer": "A.",
                                       "session_id": sid, "multi_face_photos": photos})
    assert r.status_code == 200
    assert main._session_qa[sid][0]["Answer"] == "A."
    assert main._session_qa[sid][0]["MultiFacePhotos"] == photos[:storage.MAX_MULTI_FACE_PHOTOS]
    assert storage.multi_face_photos(_row(sid)) == photos[:storage.MAX_MULTI_FACE_PHOTOS]
