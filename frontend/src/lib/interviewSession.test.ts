import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearInterview, loadInterview, saveInterview, type SavedInterview } from "./interviewSession";

const interview: SavedInterview = {
  sessionId: "abc",
  user: { name: "Asha", email: "a@example.com", photo: "data:photo", role: "datascience" },
  consentAcceptedAt: "2026-01-01T00:00:00Z",
  progress: {
    currentQuestion: "What is overfitting?",
    questionCount: 3,
    totalQuestions: 9,
    transcript: "It is when",
    answerSaved: false,
    interviewComplete: false,
    elapsedSeconds: 120,
    tabSwitches: 1,
    copyAttempts: 0,
    proctorStats: { faceLostCount: 0, faceLostSeconds: 0, multipleFacesCount: 0, movementEvents: 0 },
    photoSent: true,
    pendingEvidence: ["data:frame"],
  },
};

let store: Map<string, string>;
let quota: number;

beforeEach(() => {
  store = new Map();
  quota = Infinity;
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (v.length > quota) throw new Error("QuotaExceededError");
      store.set(k, v);
    },
    removeItem: (k: string) => store.delete(k),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("interview persistence", () => {
  it("restores what was saved", () => {
    saveInterview(interview);
    expect(loadInterview()).toMatchObject(interview);
  });

  it("returns nothing when empty, cleared or corrupt", () => {
    expect(loadInterview()).toBeNull();
    saveInterview(interview);
    clearInterview();
    expect(loadInterview()).toBeNull();
    store.set("voxhire.interview", "{broken");
    expect(loadInterview()).toBeNull();
  });

  it("does not resume an interview the server has forgotten", () => {
    vi.useFakeTimers();
    saveInterview(interview);
    vi.advanceTimersByTime(7 * 60 * 60 * 1000);
    expect(loadInterview()).toBeNull();
    expect(store.size).toBe(0);
  });

  it("drops images rather than progress when storage is full", () => {
    quota = 1500;
    saveInterview({ ...interview, user: { ...interview.user, photo: "x".repeat(5000) } });
    const loaded = loadInterview();
    expect(loaded?.user.photo).toBeNull();
    expect(loaded?.progress.questionCount).toBe(3);
  });

  it("does not throw when storage is unavailable", () => {
    vi.stubGlobal("sessionStorage", undefined);
    expect(() => saveInterview(interview)).not.toThrow();
    expect(loadInterview()).toBeNull();
    expect(() => clearInterview()).not.toThrow();
  });
});
