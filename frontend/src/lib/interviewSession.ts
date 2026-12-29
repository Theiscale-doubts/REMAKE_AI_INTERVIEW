// Keeps an interview in progress across a page refresh. The invite code is
// spent the moment the interview starts, so without this a refresh (which the
// camera error messages ask for) would end the interview for good.
//
// sessionStorage, not localStorage: it survives a refresh but goes when the
// tab closes, so one candidate's details are not left on a shared computer.

const KEY = "voxhire.interview";
// Mirrors SESSION_TTL_SECONDS on the backend.
const MAX_AGE_MS = 6 * 60 * 60 * 1000;

export interface InterviewProgress {
  currentQuestion: string;
  questionCount: number;
  totalQuestions: number;
  transcript: string;
  /** The current answer is already stored; only the next question is owed. */
  answerSaved: boolean;
  interviewComplete: boolean;
  elapsedSeconds: number;
  tabSwitches: number;
  copyAttempts: number;
  proctorStats: {
    faceLostCount: number;
    faceLostSeconds: number;
    multipleFacesCount: number;
    movementEvents: number;
  };
  photoSent: boolean;
  /** Multi-face evidence frames not yet sent. */
  pendingEvidence: string[];
}

export interface SavedInterview {
  sessionId: string;
  user: { name: string; email: string; photo: string | null; role: string };
  consentAcceptedAt: string | null;
  progress: InterviewProgress;
}

export function saveInterview(interview: SavedInterview): void {
  const write = (value: SavedInterview) =>
    sessionStorage.setItem(KEY, JSON.stringify({ ...value, savedAt: Date.now() }));
  try {
    write(interview);
  } catch {
    // Most likely over quota. The images are the only large part, and losing
    // them is far better than losing the interview.
    try {
      write({
        ...interview,
        user: { ...interview.user, photo: null },
        progress: { ...interview.progress, pendingEvidence: [] },
      });
    } catch {
      // Storage is unavailable; the interview still works, it just can't resume.
    }
  }
}

export function loadInterview(): SavedInterview | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
    if (!saved?.sessionId || !saved.user || !saved.progress?.currentQuestion) return null;
    if (!(Date.now() - saved.savedAt < MAX_AGE_MS)) {
      clearInterview();
      return null;
    }
    return saved;
  } catch {
    return null;
  }
}

export function clearInterview(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing was stored if storage is unavailable.
  }
}
