"""Non-answer detection, retried interview turns, and one evaluation per result."""
import threading
import time
from types import SimpleNamespace

import pytest

from app import agent, main, storage
from tests.test_restart_recovery import answers, client, env, flush, save, sheet_row  # noqa: F401


# ── Non-answers ───────────────────────────────────────────────────────────

@pytest.mark.parametrize("text", [
    "My passion is building data products that help people.",
    "We passed the scaler fitted on train into the pipeline.",
    "I pass the fitted scaler to the test data.",
    "In a forward pass the inputs go through each layer.",
    "Skip connections let gradients flow through deep networks.",
    "I'm not sure of the exact name, but bagging reduces variance by averaging many trees.",
    "I don't know the formula by heart, though precision measures how many flagged cases were right.",
    "I would compare both groups and check the sample size first.",
])
def test_real_answers_are_not_non_answers(text):
    assert not agent._looks_like_non_answer(text)


@pytest.mark.parametrize("text", [
    "", "Pass.", "Skip this question.", "I'll pass on this one, thank you.", "Can we skip this one please?",
    "I don't know.", "I don\u2019t know how to answer that.", "Sorry, I really don't know the answer to this question.",
    "I'm not sure about that.", "I have no idea, let's move on to the next question.",
    "I haven't learned that yet.", "I'm not familiar with transformers.",
])
def test_non_answers_are_recognised(text):
    assert agent._looks_like_non_answer(text)


# ── Failed and repeated turns ─────────────────────────────────────────────

GOOD = "Good. What is a window function?\nQUALITY: STRONG\nTOPIC: SQL"
ANSWER = "A substantive answer about the topic at hand."


class Chain:
    def __init__(self, *replies, delay=0):
        self.replies, self.calls, self.delay = list(replies), 0, delay

    def invoke(self, payload, config=None):
        self.calls += 1
        time.sleep(self.delay)
        history = agent.get_session_history(config["configurable"]["session_id"])
        reply = self.replies.pop(0) if self.replies else GOOD
        if isinstance(reply, Exception):
            raise reply
        history.add_user_message(payload["input"])
        history.add_ai_message(reply)
        return SimpleNamespace(content=reply)


@pytest.fixture
def use(monkeypatch):
    agent._sessions.clear()

    def _use(*chains):
        monkeypatch.setattr(agent, "_PROVIDERS", [(f"p{i}", c) for i, c in enumerate(chains)])
    yield _use
    agent._sessions.clear()


def progress(sid):
    s = agent._sessions[sid]
    return (s.question_count, s.total_questions, dict(s.required_covered), s.performance,
            s.difficulty, len(s.history.messages))


def turn(n, sid="t"):
    return agent.run_agent_turn(ANSWER, sid, domain="datascience", question_number=n)


@pytest.mark.parametrize("failure", [RuntimeError("down"), "", "QUALITY: STRONG\nTOPIC: SQL"])
def test_a_failed_turn_changes_nothing(use, failure):
    use(Chain())
    turn(1)
    before = progress("t")
    use(Chain(failure))
    with pytest.raises(Exception):
        turn(2)     # question 3, where the first SQL question is due
    assert progress("t") == before

    use(Chain())
    turn(2)
    assert progress("t")[0] == 2
    assert progress("t")[2] == {"SQL": 1}


def test_empty_reply_falls_through_to_the_next_provider(use):
    use(Chain(""), Chain())
    assert turn(1)["question"] == "Good. What is a window function?"
    assert progress("t")[0] == 1
    assert progress("t")[5] == 2, "the empty exchange is not kept in the history"


def test_repeating_a_turn_returns_the_same_question(use):
    chain = Chain()
    use(chain)
    first = turn(1)
    before = progress("t")
    assert turn(1) == first
    assert chain.calls == 1 and progress("t") == before


def test_retry_while_the_first_request_is_still_running(use):
    chain = Chain(delay=0.2)
    use(chain)
    threads = [threading.Thread(target=turn, args=(1,)) for _ in range(2)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert chain.calls == 1
    assert progress("t")[0] == 1


def test_same_words_for_different_questions_are_separate_turns(use):
    use(Chain())
    turn(1)
    turn(2)
    assert progress("t")[0] == 2


def test_chat_endpoint_passes_the_question_number(use):
    chain = Chain()
    use(chain)
    main._rate_buckets.clear()
    body = {"session_id": "t", "message": ANSWER, "domain": "datascience", "question_number": 1}
    assert client.post("/api/chat", json=body).json() == client.post("/api/chat", json=body).json()
    assert chain.calls == 1


# ── Evaluations ───────────────────────────────────────────────────────────

def nine(sid="s"):
    for n in range(1, 10):
        save(sid, n)


def test_two_viewers_at_once_cause_one_evaluation(env):
    nine()
    env.on_llm = lambda: time.sleep(0.2)
    results = []
    threads = [threading.Thread(target=lambda: results.append(client.get("/api/log/s").json())) for _ in range(3)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert env.llm_calls == 1
    assert results[0] == results[1] == results[2]
    assert results[0]["score"] == 8.0


def test_result_reopened_after_a_restart_is_identical_and_free(env):
    nine()
    first = client.get("/api/log/s").json()
    flush()
    assert sheet_row(env, "s")["Feedback"].startswith("## Overall Performance")
    env.restart()
    env.score = 2.0
    assert client.get("/api/log/s").json() == first
    assert env.llm_calls == 1


def test_old_row_without_feedback_keeps_its_score_and_is_evaluated_once(env):
    for n in range(1, 4):
        save("s", n)
    flush()
    row = next(r for r in env.sheet.rows if r[0] == "s")
    row[storage.CSV_HEADERS.index("Score")] = "6.1"
    env.restart()

    first = client.get("/api/log/s").json()
    assert first["score"] == 6.1
    assert "originally recorded" in first["feedback"]
    flush()
    env.restart()
    assert client.get("/api/log/s").json() == first
    assert env.llm_calls == 1


def test_new_answer_after_a_restart_discards_the_old_evaluation(env):
    for n in range(1, 9):
        save("s", n)
    client.get("/api/log/s")
    flush()
    env.restart()
    save("s", 9)
    flush()
    row = sheet_row(env, "s")
    assert (row["Score"], row["Feedback"]) == ("", "")
    assert client.get("/api/log/s").json()["score"] == 8.0
    assert len(answers(row)) == 9


def test_empty_evaluation_is_an_error_and_is_not_stored(env, monkeypatch):
    nine()
    empty = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=""))])
    with monkeypatch.context() as m:
        m.setattr(main, "_get_groq", lambda: SimpleNamespace(
            chat=SimpleNamespace(completions=SimpleNamespace(create=lambda **k: empty))))
        assert client.get("/api/log/s").status_code == 502
    assert client.get("/api/log/s").json()["score"] == 8.0


# ── Agent state after a restart ───────────────────────────────────────────

class Recorder(Chain):
    def invoke(self, payload, config=None):
        self.prompt = payload["system_prompt"]
        self.seen = [m.content for m in agent.get_session_history(config["configurable"]["session_id"]).messages]
        return super().invoke(payload, config)


ASKED = [("Introduce yourself.", "I am Asha"), ("What is overfitting?", "a2"),
         ("In SQL, what does a LEFT JOIN do?", "a3"), ("Why fit a pandas scaler on train only?", "a4"),
         ("What is a p-value?", "a5")]


def test_a_lost_session_resumes_where_it_was(use):
    chain = Recorder()
    use(chain)
    r = agent.run_agent_turn(ANSWER, "t", domain="datascience", question_number=5, asked=ASKED)
    state = agent._sessions["t"]
    assert state.question_count == 5 and not r["is_last_question"]
    assert "Current question: 6 of 9" in chain.prompt
    for question, _ in ASKED[1:]:
        assert question in chain.prompt
    # The question being answered comes last; its answer is this turn's message.
    assert chain.seen[-1] == "What is a p-value?"
    assert "a4" in chain.seen and "a5" not in chain.seen


def test_required_topics_already_asked_are_not_asked_again(use):
    use(Chain())
    for n in range(5, 9):
        agent.run_agent_turn(ANSWER, "t", domain="datascience", question_number=n, asked=ASKED)
    assert agent._sessions["t"].required_covered == {"SQL": 2, "Python": 2}


def test_an_extended_interview_ends_after_a_restart_rather_than_restarting(use):
    use(Chain())
    long = [(f"q{i}", f"a{i}") for i in range(1, 13)]
    r = agent.run_agent_turn(ANSWER, "t", domain="hr", question_number=12, asked=long)
    assert r["is_last_question"] and r["total_questions"] == 12


def test_a_live_session_ignores_the_saved_answers(use):
    use(Chain())
    turn(1)
    agent.run_agent_turn(ANSWER, "t", question_number=2, asked=ASKED)
    assert agent._sessions["t"].question_count == 2


def test_a_failed_first_turn_after_a_restart_can_be_retried(use):
    use(Chain(RuntimeError("down")))
    with pytest.raises(RuntimeError):
        agent.run_agent_turn(ANSWER, "t", domain="hr", question_number=5, asked=ASKED)
    use(Chain())
    agent.run_agent_turn(ANSWER, "t", domain="hr", question_number=5, asked=ASKED)
    assert agent._sessions["t"].question_count == 5


def test_chat_after_a_restart_reads_the_interview_back_from_the_sheet(env, use):
    for n in range(1, 4):
        save("s", n)
    flush()
    env.restart()
    chain = Recorder()
    use(chain)
    r = client.post("/api/chat", json={"session_id": "s", "message": "answer 3", "domain": "hr", "question_number": 3})
    assert r.status_code == 200
    assert "Current question: 4 of 9" in chain.prompt
    assert "q2" in chain.seen and chain.seen[-1] == "q3"
