import { useState, useEffect, useRef } from "react";
import { useLocation } from "wouter";
import {
  Shield,
  ChevronDown,
  ArrowRight,
  User,
  Mail,
  Briefcase,
  Upload,
  Mic,
  StopCircle,
  RotateCcw,
  Send,
  CheckCircle2,
  Headphones,
  Loader2,
  Camera,
  CameraOff,
  Volume2,
  Clock,
  ListChecks,
  AlertTriangle,
  Eye,
} from "lucide-react";
import PoweredByIScale from "@/components/PoweredByIScale";
import SiteFooter from "@/components/SiteFooter";
import { ROLES, DEFAULT_ROLE, roleLabel } from "@/roles";
import { apiFetch, friendlyMessage } from "@/lib/api";
import {
  PROCTOR,
  type Face,
  confirmFaces,
  createFaceRecheck,
  newProctorTracker,
  trackProctorFrame,
  ongoingAbsenceSeconds,
  captureEvidenceFrame,
} from "@/lib/proctoring";
import { type InterviewProgress, clearInterview, loadInterview, saveInterview } from "@/lib/interviewSession";
const API_BASE_URL = `${(import.meta.env.VITE_API_URL || "http://127.0.0.1:8000").replace(/\/$/, "")}/api`;
// Matches backend/agent.py's MIN_QUESTIONS/MAX_QUESTIONS — the actual
// per-session total is decided server-side and reported on every /api/chat
// response; these two are only used for display before that's known yet.
const MIN_QUESTIONS = 9;
const MAX_QUESTIONS = 15;
// One answer stops recording by itself after this long.
const MAX_RECORDING_SECONDS = 120;
const IS_MAC = typeof navigator !== "undefined" && /Mac|iPod|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const FULLSCREEN_SHORTCUT = IS_MAC ? "Control + Command + F" : "F11";

export default function VoxHireApp() {
  const [, setLocation] = useLocation();
  // An interview that was in progress when the page was refreshed.
  const [resumed, setResumed] = useState(loadInterview);
  const [showInterview, setShowInterview] = useState(!!resumed);
  const [userDetails, setUserDetails] = useState(
    resumed?.user ?? {
      name: "",
      email: "",
      photo: null as string | null,
      role: DEFAULT_ROLE,
    },
  );
  const [sessionId, setSessionId] = useState(resumed?.sessionId ?? "");
  const [inviteCode, setInviteCode] = useState("");
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  // Recorded the moment the candidate ticks the consent box, and held here
  // rather than in SetupPage because that component unmounts once the
  // interview starts — and the timestamp has to outlive it to be saved.
  const [consentAcceptedAt, setConsentAcceptedAt] = useState<string | null>(resumed?.consentAcceptedAt ?? null);

  const startNewSession = async () => {
    setStarting(true);
    setStartError(null);
    // Render free tier sleeps after inactivity — first request can take ~1 minute
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 90000);
    try {
      const codeParam = inviteCode.trim() ? `?code=${encodeURIComponent(inviteCode.trim())}` : "";
      const response = await fetch(`${API_BASE_URL}/start${codeParam}`, { signal: controller.signal });
      if (!response.ok) {
        // The server answered — show its actual message (e.g. invalid invite code)
        const data = await response.json().catch(() => ({}));
        setStartError(data.detail || "Something went wrong while starting your interview. Please try again.");
        return;
      }
      const data = await response.json();
      if (!data.session_id) throw new Error("No session_id in response");
      setSessionId(data.session_id);
      setShowInterview(true);
    } catch (error: any) {
      console.error("Failed to start session:", error);
      setStartError(
        error?.name === "AbortError"
          ? "The connection is taking longer than expected. Please try again in a moment."
          : "We couldn't reach the interview service. Please check your internet connection and try again."
      );
    } finally {
      clearTimeout(timeoutId);
      setStarting(false);
    }
  };

  if (showInterview) {
    return (
      <InterviewPage
        name={userDetails.name}
        email={userDetails.email}
        photo={userDetails.photo}
        role={userDetails.role}
        sessionId={sessionId}
        consentAcceptedAt={consentAcceptedAt}
        resume={resumed?.progress ?? null}
        onBack={() => {
          clearInterview();
          setResumed(null);
          setConsentAcceptedAt(null);
          setShowInterview(false);
          setSessionId("");
        }}
        onFinishInterview={(finalSessionId) => {
          clearInterview();
          setLocation(`/results/${finalSessionId}`);
        }}
      />
    );
  }

  return (
    <SetupPage
      userDetails={userDetails}
      setUserDetails={setUserDetails}
      onStart={startNewSession}
      starting={starting}
      startError={startError}
      inviteCode={inviteCode}
      setInviteCode={setInviteCode}
      onConsentChange={setConsentAcceptedAt}
    />
  );
}

// --- SetupPage (No changes) ---
function SetupPage({
  userDetails,
  setUserDetails,
  onStart,
  starting,
  startError,
  inviteCode,
  setInviteCode,
  onConsentChange,
}: {
  userDetails: { name: string; email: string; photo: string | null; role: string };
  setUserDetails: (details: any) => void;
  onStart: () => void;
  starting: boolean;
  startError: string | null;
  inviteCode: string;
  setInviteCode: (code: string) => void;
  onConsentChange: (acceptedAt: string | null) => void;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Explicit, opt-in consent. Starts false on every visit and is never
  // persisted — a candidate must actively accept each time rather than
  // inheriting an earlier session's agreement, which is what makes this a
  // real record of consent rather than a checkbox they never saw.
  const [consentAccepted, setConsentAccepted] = useState(false);

  const handlePhotoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onloadend = () => {
        setUserDetails({ ...userDetails, photo: reader.result as string });
      };
      reader.readAsDataURL(file);
    }
  };

  const showCustomAlert = (message: string) => {

    console.warn("Validation Error:", message);
    
    alert(message); // Re-adding alert as per original code, but modal is preferred
  };

  const handleStartInterview = () => {
    if (!userDetails.name.trim()) {
      showCustomAlert("Please enter your name");
      return;
    }
    if (!userDetails.email.trim()) {
      showCustomAlert("Please enter your email");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(userDetails.email)) {
      showCustomAlert("Please enter a valid email address");
      return;
    }
    // Consent is checked last so the candidate has already filled everything
    // else in — and checked in the handler as well as via the disabled button,
    // because a disabled attribute alone is trivially removed in devtools and
    // this is the one gate that must not be bypassable.
    if (!consentAccepted) {
      showCustomAlert(
        "Please read and accept the consent notice before starting the interview."
      );
      document.getElementById("consent-card")?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    // Request fullscreen here, inside the click handler — browsers only allow
    // requestFullscreen() in direct response to a user gesture like this one.
    document.documentElement.requestFullscreen?.().catch(() => {});
    onStart();
  };

  const roleTitle = roleLabel(userDetails.role);

  return (
    <div className="min-h-screen bg-ink text-txt-hi font-display antialiased selection:bg-acc-cyan/40">
      <header className="sticky top-0 z-20 backdrop-blur-xl bg-ink/[.82] border-b border-hairline">
        <div className="max-w-6xl mx-auto px-4 sm:px-7 h-16 flex items-center justify-between gap-3">
          <div className="flex flex-col leading-tight">
            <span className="text-[15px] font-bold tracking-[0.1em]">VOXHIRE</span>
            <span className="text-[9.5px] font-medium tracking-[0.2em] text-txt-low uppercase">AI Interview Platform</span>
          </div>
          <PoweredByIScale />
        </div>
      </header>

      {/* Top padding is deliberately smaller than the bottom: the header rule
          already provides visual separation, so a symmetric py- left a dead
          gap under it before the step badge. */}
      <main className="max-w-6xl mx-auto px-4 sm:px-7 pt-4 sm:pt-5 pb-6 sm:pb-8">
        <div className="max-w-[620px] mb-7 animate-fade-up">
          <div className="vh-badge mb-4">
            <span className="h-1.5 w-1.5 rounded-full bg-acc-cyan animate-pulse" />
            Step 1 of 2 · Interview setup
          </div>
          <h1 className="text-[2.1rem] md:text-[38px] tracking-[-0.03em] font-semibold leading-[1.08]">
            Set up your interview
          </h1>
          <p className="mt-3 text-base text-txt-mid leading-relaxed">
            Complete your details and pick a role. Your AI interviewer will speak
            each question aloud and listen to your answers.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-[1fr_0.85fr] gap-6 items-start">
          {/* Left: candidate details */}
          <section className="vh-card-raised animate-fade-up" style={{ animationDelay: "0.08s" }}>
            <div className="px-5 sm:px-7 pt-6 pb-5 border-b border-hairline">
              <h2 className="text-[17px] tracking-[-0.01em] font-semibold">Your details</h2>
              <p className="text-[13px] text-txt-mid mt-1">Tell us about yourself</p>
            </div>
            <div className="p-7 space-y-6">
              <div className="flex items-center gap-5">
                <div className="h-[76px] w-[76px] rounded-[14px] border border-hairline-strong bg-surface-2 overflow-hidden flex items-center justify-center flex-shrink-0">
                  {userDetails.photo ? (
                    <img src={userDetails.photo} alt="Profile" className="h-full w-full object-cover" />
                  ) : (
                    <User className="h-[26px] w-[26px] text-txt-low" />
                  )}
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-txt-hi mb-2">Profile photo <span className="text-txt-low font-normal">(optional)</span></label>
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    className="vh-btn-ghost px-4 py-2.5 text-[13px]"
                  >
                    <Upload className="h-3.5 w-3.5 text-txt-mid" />
                    Upload photo
                    <input type="file" accept="image/*" onChange={handlePhotoUpload} ref={fileInputRef} className="hidden" />
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-[13px] font-medium text-txt-hi mb-2">Full name <span className="text-[#C81D25]">*</span></label>
                <div className="relative">
                  <User className="absolute left-3.5 top-1/2 -translate-y-1/2 h-[15px] w-[15px] text-txt-low" />
                  <input
                    type="text"
                    value={userDetails.name}
                    onChange={(e) => setUserDetails({ ...userDetails, name: e.target.value })}
                    placeholder="Enter your full name"
                    className="vh-input text-[13.5px] pl-10 pr-4 py-3.5"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[13px] font-medium text-txt-hi mb-2">Email address <span className="text-[#C81D25]">*</span></label>
                <div className="relative">
                  <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-[15px] w-[15px] text-txt-low" />
                  <input
                    type="email"
                    value={userDetails.email}
                    onChange={(e) => setUserDetails({ ...userDetails, email: e.target.value })}
                    placeholder="you@example.com"
                    className="vh-input text-[13.5px] pl-10 pr-4 py-3.5"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[13px] font-medium text-txt-hi mb-2">Invite code</label>
                <div className="relative">
                  <Shield className="absolute left-3.5 top-1/2 -translate-y-1/2 h-[15px] w-[15px] text-txt-low" />
                  <input
                    type="text"
                    value={inviteCode}
                    onChange={(e) => setInviteCode(e.target.value)}
                    placeholder="Enter the invite code you received"
                    className="vh-input text-[13.5px] pl-10 pr-4 py-3.5"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[13px] font-medium text-txt-hi mb-2">Job role <span className="text-[#C81D25]">*</span></label>
                <div className="relative">
                  <Briefcase className="absolute left-3.5 top-1/2 -translate-y-1/2 h-[15px] w-[15px] text-txt-low z-10" />
                  <select
                    value={userDetails.role}
                    onChange={(e) => setUserDetails({ ...userDetails, role: e.target.value })}
                    className="vh-input appearance-none text-[13.5px] pl-10 pr-10 py-3.5"
                  >
                    {ROLES.map((r) => (
                      <option key={r.value} value={r.value}>{r.label}</option>
                    ))}
                  </select>
                  <ChevronDown className="absolute right-3.5 top-1/2 -translate-y-1/2 h-[15px] w-[15px] text-txt-low pointer-events-none" />
                </div>
                <p className="mt-2.5 text-[11.5px] text-txt-low leading-relaxed">
                  {roleTitle} — AI-generated questions tailored to this role, answered by voice.
                </p>
              </div>
            </div>

            <div className="px-5 sm:px-7 py-6 border-t border-hairline bg-[rgba(5,5,5,.45)]">
              <button
                onClick={handleStartInterview}
                disabled={starting || !consentAccepted}
                aria-describedby={!consentAccepted ? "consent-required-hint" : undefined}
                className="vh-btn-primary w-full px-8 py-3.5 text-[15px] disabled:opacity-45 disabled:cursor-not-allowed"
              >
                {starting ? (
                  <>
                    <Loader2 className="h-4.5 w-4.5 animate-spin" />
                    Starting your interview…
                  </>
                ) : (
                  <>
                    <Mic className="h-4.5 w-4.5" />
                    Start interview
                    <ArrowRight className="h-4 w-4" />
                  </>
                )}
              </button>
              {/* Says why the button is inert. A disabled control with no
                  explanation reads as a broken page. */}
              {!consentAccepted && !starting && (
                <p id="consent-required-hint" className="mt-3.5 text-center text-[12.5px] text-txt-low leading-relaxed">
                  Please accept the consent notice above to continue.
                </p>
              )}
              {starting && (
                <p className="mt-3.5 text-center text-sm text-txt-mid vh-shimmer-text">
                  Preparing your secure interview session — this can take up to a minute…
                </p>
              )}
              {startError && (
                <div className="mt-4 flex items-start gap-3 text-sm text-[#E05860] border border-[rgba(177,18,38,.3)] bg-[rgba(177,18,38,.08)] rounded-xl px-4 py-3.5">
                  <AlertTriangle className="h-4 w-4 mt-0.5 flex-shrink-0" />
                  <span>{startError}</span>
                </div>
              )}
            </div>
          </section>

          {/* Right: what to expect */}
          <div className="space-y-6 animate-fade-up" style={{ animationDelay: "0.16s" }}>
            <section className="vh-card p-7">
              <h2 className="text-[17px] tracking-[-0.01em] font-semibold mb-5">What to expect</h2>
              <div className="grid grid-cols-1 xs:grid-cols-2 gap-3">
                {[
                  { icon: ListChecks, label: "Questions", value: `${MIN_QUESTIONS}-${MAX_QUESTIONS} adaptive` },
                  { icon: Clock, label: "Duration", value: "≈ 15–20 min" },
                  { icon: Volume2, label: "AI interviewer", value: "Speaks aloud" },
                  { icon: Mic, label: "Your answers", value: `Voice, up to ${MAX_RECORDING_SECONDS / 60} min each` },
                ].map(({ icon: Icon, label, value }) => (
                  <div key={label} className="rounded-xl border border-hairline bg-bg-2 p-4">
                    <Icon className="h-[15px] w-[15px] text-txt-low mb-2.5" />
                    <p className="text-[10px] uppercase tracking-[0.14em] text-txt-low">{label}</p>
                    <p className="text-[13.5px] font-medium text-txt-hi mt-0.5">{value}</p>
                  </div>
                ))}
              </div>
              <div className="mt-5 space-y-2.5">
                <div className="flex items-center gap-2.5 text-[13px] text-txt-mid">
                  <Camera className="h-[15px] w-[15px] text-acc-emerald flex-shrink-0" />
                  Camera & microphone access is requested when the interview begins
                </div>
                <div className="flex items-center gap-2.5 text-[13px] text-txt-mid">
                  <CheckCircle2 className="h-[15px] w-[15px] text-acc-emerald flex-shrink-0" />
                  Works best in Chrome or Edge on desktop
                </div>
                {/* Kept from the old preparation-tips card: the two pointers
                    that are practical advice rather than data disclosure. The
                    rest of that card is now covered by the consent notice. */}
                <div className="flex items-center gap-2.5 text-[13px] text-txt-mid">
                  <Mic className="h-[15px] w-[15px] text-acc-emerald flex-shrink-0" />
                  Answer out loud in full sentences — explain the why, not just the what
                </div>
                <div className="flex items-center gap-2.5 text-[13px] text-txt-mid">
                  <Volume2 className="h-[15px] w-[15px] text-acc-emerald flex-shrink-0" />
                  Replay any question with the speaker button
                </div>
              </div>
            </section>

            {/* Consent notice. Replaces the old "Preparation tips" card: the
                candidate must be told exactly what is recorded, and must
                actively agree, before any camera, microphone or proctoring
                data is collected. Each item below describes something the app
                genuinely does — keep this list in step with the code if the
                data collected ever changes. */}
            <section id="consent-card" className="vh-card p-7">
              <div className="flex items-center gap-2 mb-3">
                <Shield className="h-[15px] w-[15px] text-[#C81D25] flex-shrink-0" />
                <h2 className="text-[14px] tracking-[-0.01em] font-semibold">
                  Consent &amp; data notice
                </h2>
              </div>

              {/* Bare icons on a fixed 14px column, nudged to sit on the first
                  text line — this matches the "What to expect" card above and
                  keeps every title and body flush on the same left edge. */}
              <ul className="space-y-2">
                {[
                  { icon: Camera, title: "Photo", body: "Your camera stays on and a photo may be taken at any time and saved with your report." },
                  // Wording is deliberate: the audio is not kept, only the text
                  // it produces, so this says recorded-and-saved-as-a-transcript
                  // rather than claiming the recording itself is stored.
                  { icon: Mic, title: "Audio", body: "Your spoken answers are recorded and saved as a transcript." },
                  { icon: Eye, title: "Proctoring", body: "Tab switches, copy attempts, face and movement are recorded." },
                ].map(({ icon: Icon, title, body }) => (
                  <li key={title} className="flex items-start gap-2.5">
                    <span className="w-4 flex justify-center flex-shrink-0 mt-[2px]">
                      <Icon className="h-[14px] w-[14px] text-txt-low" />
                    </span>
                    <p className="text-[12px] leading-[1.5] text-txt-mid min-w-0">
                      <span className="font-medium text-txt-hi">{title}.</span> {body}
                    </p>
                  </li>
                ))}
              </ul>

              {/* The label wraps the checkbox so the whole row is a hit target,
                  and htmlFor/id keep it reachable by keyboard and screen reader. */}
              <label
                htmlFor="consent-accept"
                className={`mt-5 -mx-3.5 flex items-start gap-2.5 px-3.5 py-3 rounded-xl border cursor-pointer transition-colors duration-200 ${
                  consentAccepted
                    ? "border-acc-emerald/45 bg-acc-emerald/[0.07]"
                    : "border-hairline-strong bg-surface-1 hover:border-[rgba(200,29,37,.45)]"
                }`}
              >
                <input
                  id="consent-accept"
                  type="checkbox"
                  checked={consentAccepted}
                  onChange={(e) => {
                    const accepted = e.target.checked;
                    setConsentAccepted(accepted);
                    onConsentChange(accepted ? new Date().toISOString() : null);
                  }}
                  className="mt-0.5 h-4 w-4 flex-shrink-0 accent-[#C81D25] cursor-pointer"
                />
                <span className="text-[12px] leading-snug text-txt-hi">
                  I have read and accept the above, and consent to being recorded and proctored.
                </span>
              </label>
            </section>
          </div>
        </div>
      </main>

      <SiteFooter maxWidth="max-w-6xl" />
    </div>
  );
}

function InterviewPage({
  name,
  email,
  photo,
  role,
  sessionId,
  consentAcceptedAt,
  resume,
  onBack,
  onFinishInterview
}: {
  name: string;
  email: string;
  photo: string | null;
  role: string;
  sessionId: string;
  consentAcceptedAt: string | null;
  resume: InterviewProgress | null;
  onBack: () => void;
  onFinishInterview: (sessionId: string) => void;
}) {
  const [currentQuestion, setCurrentQuestion] = useState(resume?.currentQuestion ?? "Introduce yourself.");
  const [isRecording, setIsRecording] = useState(false);
  const [transcript, setTranscript] = useState(resume?.transcript ?? "");
  const [isProcessing, setIsProcessing] = useState(false);
  const [statusText, setStatusText] = useState(resume?.transcript ? "Your answer was kept — review and submit." : "Ready");
  const [totalSeconds, setTotalSeconds] = useState(0);
  const [elapsedSeconds, setElapsedSeconds] = useState(resume?.elapsedSeconds ?? 0);
  const [submitted, setSubmitted] = useState(false);
  const [interviewComplete, setInterviewComplete] = useState(resume?.interviewComplete ?? false);
  const [confirmingExit, setConfirmingExit] = useState(false);
  const [questionCount, setQuestionCount] = useState(resume?.questionCount ?? 0);
  // Starts at the guaranteed minimum; the backend can raise this (up to a
  // hard cap) after each answer if the interview is going well, and reports
  // the current decided value on every /api/chat response.
  const [totalQuestions, setTotalQuestions] = useState(resume?.totalQuestions ?? MIN_QUESTIONS);
  const [isSpeaking, setIsSpeaking] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const intervalIdRef = useRef<number | null>(null);
  const elapsedIntervalRef = useRef<number | null>(null);
  const isRecordingRef = useRef(false);
  const recordingLimitRef = useRef<number | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  // Interview-time webcam snapshot: captured once, sent once with the first save.
  const capturedPhotoRef = useRef<string | null>(null);
  const photoSentRef = useRef(resume?.photoSent ?? false);
  // True once THIS turn's answer is safely stored server-side. Latches the
  // save step so pressing Submit again after a failed next-question fetch
  // retries only what actually failed.
  const answerSavedRef = useRef(resume?.answerSaved ?? false);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const levelIntervalRef = useRef<number | null>(null);
  const peakLevelRef = useRef(0);
  const [micLevels, setMicLevels] = useState<number[]>(Array(20).fill(0));

  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [tabSwitches, setTabSwitches] = useState(resume?.tabSwitches ?? 0);
  // Kept separate from tabSwitches: leaving the interview and trying to copy
  // the question are different behaviours, and a reviewer needs to tell them
  // apart rather than read one merged number.
  const [copyAttempts, setCopyAttempts] = useState(resume?.copyAttempts ?? 0);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(() => !!document.fullscreenElement);
  const [faceStatus, setFaceStatus] = useState<"loading" | "detected" | "none" | "unavailable">("loading");
  const faceDetectorRef = useRef<{ close: () => void } | null>(null);
  const [proctorStats, setProctorStats] = useState(resume?.proctorStats ?? {
    faceLostCount: 0,
    faceLostSeconds: 0,
    multipleFacesCount: 0,
    movementEvents: 0,
  });
  // Per-frame tracking state for the detector (refs, not state: it changes
  // every tick and nothing renders from it directly).
  const proctorRef = useRef(newProctorTracker());
  // Multi-face evidence frames not yet saved. Sent with the next /save and
  // removed only once that save succeeds, so a failed save loses nothing.
  const pendingEvidenceRef = useRef<string[]>(resume?.pendingEvidence ?? []);

  // Save progress so a refresh resumes here instead of ending the interview.
  // Held in a ref so event handlers always save the latest render's values.
  const saveProgress = () =>
    saveInterview({
      sessionId,
      user: { name, email, photo, role },
      consentAcceptedAt,
      progress: {
        currentQuestion,
        questionCount,
        totalQuestions,
        transcript,
        answerSaved: answerSavedRef.current,
        interviewComplete,
        elapsedSeconds,
        tabSwitches,
        copyAttempts,
        proctorStats: {
          ...proctorStats,
          // Tracking restarts after a refresh, so count an absence so far.
          faceLostSeconds:
            proctorStats.faceLostSeconds + ongoingAbsenceSeconds(proctorRef.current, performance.now()),
        },
        photoSent: photoSentRef.current,
        pendingEvidence: pendingEvidenceRef.current,
      },
    });
  const saveProgressRef = useRef(saveProgress);
  saveProgressRef.current = saveProgress;
  useEffect(() => {
    saveProgressRef.current();
  }, [currentQuestion, questionCount, totalQuestions, transcript, interviewComplete, tabSwitches, copyAttempts, proctorStats]);

  // The final save on the way out picks up what changes without a re-save above
  // (the clock, frames just captured). The prompt catches an accidental refresh;
  // it is skipped when the page itself has told the candidate to refresh.
  useEffect(() => {
    const onPageHide = () => saveProgressRef.current();
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!interviewComplete && !cameraError) e.preventDefault();
    };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [interviewComplete, cameraError]);

  // Proctoring: face presence, second person in view, and movement.
  //
  // Each signal must PERSIST before it counts. The detector runs on every
  // tick and single-frame misses are common (a blink, a hand to the face,
  // bad light), and counting raw frame transitions meant ordinary behaviour
  // racked up "left view" and "movement" events. Recording is blocked while
  // no face is visible; everything degrades gracefully (recording allowed)
  // if the detector fails to load.
  useEffect(() => {
    if (!cameraStream) return;
    let cancelled = false;
    let intervalId: number | undefined;
    (async () => {
      try {
        const vision = await import("@mediapipe/tasks-vision");
        const fileset = await vision.FilesetResolver.forVisionTasks(
          "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22-rc.20250304/wasm"
        );
        const baseOptions = {
          modelAssetPath:
            "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite",
        };
        const detector = await vision.FaceDetector.createFromOptions(fileset, {
          baseOptions,
          runningMode: "VIDEO",
          minDetectionConfidence: PROCTOR.minFaceScore,
        });
        if (cancelled) {
          detector.close();
          return;
        }
        // Registered before the next await so an unmount in between closes it.
        faceDetectorRef.current = detector;
        // Second instance for still crops: confirms extra faces are people
        // and not background objects.
        const cropDetector = await vision.FaceDetector.createFromOptions(fileset, {
          baseOptions,
          runningMode: "IMAGE",
          minDetectionConfidence: PROCTOR.recheckScore,
        });
        if (cancelled) {
          cropDetector.close();
          return;
        }
        faceDetectorRef.current = {
          close: () => {
            detector.close();
            cropDetector.close();
          },
        };
        let recheck: { video: HTMLVideoElement; isRealFace: (f: Face) => boolean } | null = null;
        proctorRef.current = newProctorTracker();
        intervalId = window.setInterval(() => {
          const video = videoRef.current;
          if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
          let faces: Face[];
          try {
            faces = detector
              .detectForVideo(video, performance.now())
              .detections.flatMap((d) => {
                const b = d.boundingBox;
                if (!b) return [];
                const face = {
                  x: b.originX / video.videoWidth,
                  y: b.originY / video.videoHeight,
                  w: b.width / video.videoWidth,
                  h: b.height / video.videoHeight,
                };
                // Tiny boxes are almost always false positives (patterns,
                // posters); a real person anywhere in shot is larger.
                return face.w >= PROCTOR.minFaceWidth ? [face] : [];
              })
              .sort((a, b) => b.w * b.h - a.w * a.h);
            if (recheck?.video !== video) {
              recheck = { video, isRealFace: createFaceRecheck(cropDetector, video) };
            }
            faces = confirmFaces(faces, recheck.isRealFace);
          } catch {
            return; // Detection hiccup on a single frame — keep previous state
          }
          const events = trackProctorFrame(proctorRef.current, faces, performance.now());

          setFaceStatus(events.faceVisible ? "detected" : "none");
          if (events.leftFrame || events.returnedAfterSeconds !== null || events.multipleFaces || events.movement) {
            setProctorStats((s) => ({
              faceLostCount: s.faceLostCount + (events.leftFrame ? 1 : 0),
              faceLostSeconds: s.faceLostSeconds + (events.returnedAfterSeconds ?? 0),
              multipleFacesCount: s.multipleFacesCount + (events.multipleFaces ? 1 : 0),
              movementEvents: s.movementEvents + (events.movement ? 1 : 0),
            }));
          }
          if (events.captureEvidence) {
            const shot = captureEvidenceFrame(video, faces);
            if (shot) pendingEvidenceRef.current.push(shot);
          }
        }, PROCTOR.tickMs);
      } catch (err) {
        console.error("Face detection unavailable:", err);
        if (!cancelled) setFaceStatus("unavailable");
      }
    })();
    return () => {
      cancelled = true;
      if (intervalId) clearInterval(intervalId);
      faceDetectorRef.current?.close();
      faceDetectorRef.current = null;
    };
  }, [cameraStream]);

  // Proctoring: count how many times the candidate leaves the interview.
  //
  // "document.hidden" alone is not enough. A macOS three/four-finger swipe to
  // another Space (or to another app already in fullscreen) leaves this page
  // *visible* in its own Space — it is simply no longer frontmost — so
  // visibilitychange never fires and the candidate could read notes on a second
  // desktop undetected. Losing keyboard focus is the signal that does fire for
  // a Space swipe, so window blur is tracked alongside visibility, with a
  // document.hasFocus() poll as a backstop for the cases where neither event
  // is delivered (browsers differ, and some drop blur when a swipe is very
  // fast).
  //
  // All three sources feed one "is the candidate away right now" flag rather
  // than incrementing directly, because a single Cmd-Tab fires blur *and*
  // visibilitychange and must still count as one departure.
  const awayRef = useRef(false);

  useEffect(() => {
    if (interviewComplete) return;
    // Chrome's camera/mic permission bubble takes focus away from the document
    // while it is open, which would otherwise register a departure on the very
    // first second of every interview. Wait for that prompt to resolve — either
    // outcome is fine — then let focus settle before arming the detector.
    if (!cameraStream && !cameraError) return;

    let armed = false;
    const armTimer = window.setTimeout(() => {
      armed = true;
    }, 2000);

    const flagAway = () => {
      if (!armed || awayRef.current) return;
      awayRef.current = true;
      setTabSwitches((c) => c + 1);
    };
    const clearAway = () => {
      awayRef.current = false;
    };

    const onVisibilityChange = () => (document.hidden ? flagAway() : clearAway());
    const onBlur = () => flagAway();
    const onFocus = () => clearAway();

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    // Catches a Space swipe that delivered no event at all: hasFocus() goes
    // false the moment this window stops being the key window.
    const poll = window.setInterval(() => {
      if (document.hidden || !document.hasFocus()) flagAway();
      else clearAway();
    }, 1000);

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      clearInterval(poll);
      clearTimeout(armTimer);
    };
  }, [interviewComplete, cameraStream, cameraError]);

  // Keep the questions off the clipboard. A candidate who can copy the question
  // can paste it into another model and read back an answer, so copy/cut, the
  // context menu, and the keyboard shortcuts that reach the same place are all
  // blocked — and each attempt is recorded, since trying is itself a signal.
  useEffect(() => {
    if (interviewComplete) return;

    const flagCopyAttempt = (e: Event) => {
      e.preventDefault();
      setCopyAttempts((c) => c + 1);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      // c/x copy the question, a selects it first, s/p save or print the page
      // to get at the text, u opens the source.
      if (["c", "x", "a", "s", "p", "u"].includes(e.key.toLowerCase())) {
        // Never block typing in the candidate's own inputs.
        const el = e.target as HTMLElement | null;
        if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
        flagCopyAttempt(e);
      }
    };

    document.addEventListener("copy", flagCopyAttempt);
    document.addEventListener("cut", flagCopyAttempt);
    document.addEventListener("contextmenu", flagCopyAttempt);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("copy", flagCopyAttempt);
      document.removeEventListener("cut", flagCopyAttempt);
      document.removeEventListener("contextmenu", flagCopyAttempt);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [interviewComplete]);

  // Fullscreen-only mode: the interview is blocked (see the overlay in the
  // render below) whenever the candidate is not in fullscreen — this fires
  // on Esc, F11, swiping away, or the browser exiting fullscreen for any
  // other reason.
  useEffect(() => {
    const onFullscreenChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onFullscreenChange);
    // The change may have fired between the first render and this listener.
    onFullscreenChange();
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  const requestFullscreen = () => {
    document.documentElement.requestFullscreen?.().catch(() => {});
  };

  // If the candidate exits fullscreen mid-answer, stop the recording rather
  // than letting it keep running behind the blocking overlay.
  useEffect(() => {
    if (!isFullscreen && isRecordingRef.current) {
      stopRecording();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isFullscreen]);

  const roleTitle = roleLabel(role);

  // Progress is deliberately monotonic. The interview length is adaptive and
  // decided server-side, so a raw questionCount/totalQuestions bar slid
  // BACKWARDS the moment the interview extended (question 9 of 9 is 100%, then
  // the total becomes 10 and the same answer is suddenly 90%). Keeping the
  // high-water mark means the bar only ever advances, and it never discloses
  // how many questions remain — which the candidate is not told by design.
  const progressHighWater = useRef(0);
  progressHighWater.current = Math.max(
    progressHighWater.current,
    Math.min(96, ((questionCount + 1) / Math.max(totalQuestions, 1)) * 100),
  );
  const progressPct = interviewComplete ? 100 : progressHighWater.current;

 
  const showCustomAlert = (message: string) => {
    console.warn("Alert:", message);
 
    alert(message); 
  };

  // Initialize camera + microphone for proctoring (single combined permission prompt)
  useEffect(() => {
    let stream: MediaStream | null = null;

    if (!window.isSecureContext) {
      setCameraError("Camera/microphone need a secure (HTTPS) connection. Open the site over https://");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError("Your browser does not support camera/microphone access. Please use Chrome or Edge.");
      return;
    }

    navigator.mediaDevices.getUserMedia({ video: true, audio: true })
      .then((s) => {
        stream = s;
        // Keep video tracks on the visible stream, immediately stop audio tracks
        // so the SpeechRecognition API can take over the mic cleanly.
        s.getAudioTracks().forEach((t) => t.stop());
        const videoOnly = new MediaStream(s.getVideoTracks());
        // If the camera is turned off / unplugged / permission revoked
        // mid-interview, the track ends — surface it so recording is blocked.
        s.getVideoTracks().forEach((t) => {
          t.onended = () => {
            setCameraError("Your camera turned off. Please re-enable it and refresh the page — your progress is kept.");
          };
        });
        setCameraStream(videoOnly);
        if (videoRef.current) {
          videoRef.current.srcObject = videoOnly;
        }
      })
      .catch((err: any) => {
        const name = err?.name || "";
        if (name === "NotAllowedError" || name === "PermissionDeniedError") {
          setCameraError("Permission denied. Click the camera icon in the address bar and allow camera + microphone, then refresh.");
        } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
          setCameraError("No camera or microphone detected. Please connect a device and refresh.");
        } else if (name === "NotReadableError" || name === "TrackStartError") {
          setCameraError("Camera or microphone is in use by another app. Close it and refresh.");
        } else {
          setCameraError("Failed to access camera/microphone for monitoring.");
        }
      });
    return () => {
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  // Attach stream to video element once both are ready
  useEffect(() => {
    if (videoRef.current && cameraStream) {
      videoRef.current.srcObject = cameraStream;
    }
  }, [cameraStream]);

  const pickVoice = (): SpeechSynthesisVoice | null => {
    const voices = window.speechSynthesis.getVoices();
    // Prefer the most natural-sounding English voices available on this browser
    const preferred = [
      "Google US English",
      "Microsoft Aria",
      "Microsoft Jenny",
      "Microsoft Zira",
      "Google UK English Female",
    ];
    for (const name of preferred) {
      const match = voices.find((v) => v.name.includes(name));
      if (match) return match;
    }
    return voices.find((v) => v.lang?.startsWith("en")) || null;
  };

  const speakQuestion = (text: string) => {
    if (!text || !("speechSynthesis" in window)) return;
    const doSpeak = () => {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      const voice = pickVoice();
      if (voice) utterance.voice = voice;
      utterance.lang = "en-US";
      utterance.rate = 0.95;
      utterance.onstart = () => setIsSpeaking(true);
      utterance.onend = () => setIsSpeaking(false);
      utterance.onerror = () => setIsSpeaking(false);
      window.speechSynthesis.speak(utterance);
    };
    // Chrome loads voices asynchronously; wait for them once so the first
    // question uses the natural voice instead of the robotic default.
    if (window.speechSynthesis.getVoices().length === 0) {
      window.speechSynthesis.onvoiceschanged = () => {
        window.speechSynthesis.onvoiceschanged = null;
        doSpeak();
      };
      // Fallback in case voiceschanged never fires
      setTimeout(() => {
        if (window.speechSynthesis.onvoiceschanged) {
          window.speechSynthesis.onvoiceschanged = null;
          doSpeak();
        }
      }, 1500);
      return;
    }
    doSpeak();
  };

  const stopSpeaking = () => {
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setIsSpeaking(false);
  };

  // Speak each question aloud when it appears; stop speech when leaving the page
  useEffect(() => {
    if (!interviewComplete) speakQuestion(currentQuestion);
    return () => stopSpeaking();
  }, [currentQuestion, interviewComplete]);

  // Clean up on unmount
  useEffect(() => {
    return () => {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        try { mediaRecorderRef.current.stop(); } catch (_) {}
      }
      if (intervalIdRef.current) clearInterval(intervalIdRef.current);
      if (recordingLimitRef.current) clearTimeout(recordingLimitRef.current);
    };
  }, []);

  // Continuous interview clock — counts total elapsed time from the start of
  // the interview, independent of per-question recording. Stops when complete.
  useEffect(() => {
    if (interviewComplete) {
      if (elapsedIntervalRef.current) {
        clearInterval(elapsedIntervalRef.current);
        elapsedIntervalRef.current = null;
      }
      return;
    }
    elapsedIntervalRef.current = window.setInterval(() => {
      setElapsedSeconds((s) => s + 1);
    }, 1000);
    return () => {
      if (elapsedIntervalRef.current) {
        clearInterval(elapsedIntervalRef.current);
        elapsedIntervalRef.current = null;
      }
    };
  }, [interviewComplete]);

  const formatTime = (sec: number) => {
    const m = Math.floor(sec / 60).toString().padStart(2, "0");
    const s = Math.floor(sec % 60).toString().padStart(2, "0");
    return `${m}:${s}`;
  };

  const startRecording = async () => {
    // Proctoring requires the camera. The button stays clickable so the
    // candidate always gets this warning — but recording never proceeds
    // until the camera is back, no matter how many times they click.
    if (cameraError) {
      showCustomAlert(
        "Your camera is required for this proctored interview. Please enable camera access and refresh the page before recording."
      );
      return;
    }
    if (faceStatus === "none") {
      showCustomAlert(
        "No face detected. Please turn on your camera and sit facing it with good lighting, then try again."
      );
      return;
    }

    // Silence the interviewer voice so the mic doesn't pick it up
    stopSpeaking();

    if (!window.isSecureContext) {
      showCustomAlert("Recording requires a secure (HTTPS) connection. Please open this site over https://");
      return;
    }

    let micStream: MediaStream;
    try {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (err: any) {
      const name = err?.name || "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        showCustomAlert("Microphone permission was denied. Click the lock icon in the address bar, allow microphone access, and refresh.");
      } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
        showCustomAlert("No microphone detected. Please connect one and try again.");
      } else if (name === "NotReadableError" || name === "TrackStartError") {
        showCustomAlert("Microphone is being used by another app. Close it and try again.");
      } else {
        showCustomAlert("Could not access the microphone. Please check your browser permissions.");
      }
      return;
    }

    audioChunksRef.current = [];
    const mimeType = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "audio/ogg";
    const recorder = new MediaRecorder(micStream, { mimeType });

    // Live mic level meter so the user can see the mic is actually picking up sound
    try {
      const audioCtx = new AudioContext();
      const source = audioCtx.createMediaStreamSource(micStream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      audioCtxRef.current = audioCtx;
      const data = new Uint8Array(analyser.frequencyBinCount);
      levelIntervalRef.current = window.setInterval(() => {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / data.length);
        peakLevelRef.current = Math.max(peakLevelRef.current, rms);
        setMicLevels((prev) => [...prev.slice(1), Math.min(1, rms * 4)]);
      }, 100);
    } catch (_) {
      // Meter is cosmetic; recording still works without it
    }

    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) audioChunksRef.current.push(e.data);
    };

    recorder.onstop = async () => {
      micStream.getTracks().forEach((t) => t.stop());
      if (levelIntervalRef.current) {
        clearInterval(levelIntervalRef.current);
        levelIntervalRef.current = null;
      }
      audioCtxRef.current?.close().catch(() => {});
      audioCtxRef.current = null;
      setMicLevels(Array(20).fill(0));

      // If the mic never registered any sound, don't bother Whisper — it would
      // hallucinate filler like "Thank you." on silent audio.
      if (peakLevelRef.current < 0.02) {
        setTranscript("");
        setStatusText("Your microphone recorded only silence. Check Chrome is using your real mic (site settings), then retake.");
        return;
      }

      const audioBlob = new Blob(audioChunksRef.current, { type: mimeType });
      setStatusText("Transcribing your answer...");

      try {
        const formData = new FormData();
        formData.append("session_id", sessionId);
        formData.append("file", audioBlob, `recording.${mimeType === "audio/webm" ? "webm" : "ogg"}`);
        const res = await fetch(`${API_BASE_URL}/transcribe`, { method: "POST", body: formData });
        if (!res.ok) throw new Error("Transcription request failed");
        const data = await res.json();
        if (data.warning === "no_speech_detected" || !data.transcript) {
          setTranscript("");
          setStatusText("No speech detected — check your microphone and retake.");
          return;
        }
        setTranscript(data.transcript);
        setStatusText(
          hitTimeLimit
            ? "Time limit reached — review what was recorded and submit."
            : "Transcription complete — review and submit.",
        );
      } catch (err) {
        console.error("Transcription error:", err);
        setStatusText("Transcription failed. Please retake and try again.");
        isRecordingRef.current = false;
        setIsRecording(false);
      }
    };

    mediaRecorderRef.current = recorder;
    let hitTimeLimit = false;
    recordingLimitRef.current = window.setTimeout(() => {
      hitTimeLimit = true;
      stopRecording();
    }, MAX_RECORDING_SECONDS * 1000);
    peakLevelRef.current = 0;
    recorder.start();
    isRecordingRef.current = true;
    setIsRecording(true);
    setTranscript("");
    setTotalSeconds(0);
    setSubmitted(false);
    setStatusText("Recording — speak your answer...");

    intervalIdRef.current = window.setInterval(() => {
      setTotalSeconds((prev) => prev + 1);
    }, 1000);
  };

  const stopRecording = () => {
    if (recordingLimitRef.current) {
      clearTimeout(recordingLimitRef.current);
      recordingLimitRef.current = null;
    }
    if (intervalIdRef.current) {
      clearInterval(intervalIdRef.current);
      intervalIdRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    }
    isRecordingRef.current = false;
    setIsRecording(false);
  };

  const retake = () => {
    setTranscript("");
    setTotalSeconds(0);
    setStatusText("Ready to record");
    setSubmitted(false);
  };

  // Grab a single downscaled JPEG frame from the live proctoring feed. Cached so
  // it only runs once, and fully guarded so any failure just yields null (no
  // photo) rather than disrupting the interview.
  const captureSnapshot = (): string | null => {
    if (capturedPhotoRef.current) return capturedPhotoRef.current;
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return null;
    try {
      const targetW = 320;
      const scale = targetW / video.videoWidth;
      const canvas = document.createElement("canvas");
      canvas.width = targetW;
      canvas.height = Math.round(video.videoHeight * scale);
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      // Step quality down until it fits one Google Sheets cell; the backend
      // keeps a larger photo off the sheet, which loses it on a restart.
      let dataUrl = "";
      for (const quality of [0.7, 0.55, 0.4]) {
        dataUrl = canvas.toDataURL("image/jpeg", quality);
        if (dataUrl.length <= PROCTOR.maxSheetImageChars) break;
      }
      capturedPhotoRef.current = dataUrl;
      return dataUrl;
    } catch {
      return null;
    }
  };

  const submitAnswer = async () => {
    if (!transcript.trim()) {
      showCustomAlert("Please record an answer before submitting.");
      return;
    }

    setIsProcessing(true);
    setSubmitted(true); // Lock submit button
    setStatusText("Submitting...");

    // Capture the verification snapshot once, and only attach it to a single
    // save so we don't re-upload the image on every answer.
    // Marked as sent only after the save that carries it succeeds — setting the
    // flag at capture time meant a failed save burned the snapshot, and the
    // retry uploaded nothing, leaving the report with no photo at all.
    let photoForThisSave: string | null = null;
    if (!photoSentRef.current) {
      photoForThisSave = captureSnapshot();
    }
    const evidenceForThisSave = pendingEvidenceRef.current.slice();
    // An absence still in progress has not been added to the total yet
    // (that happens when the face returns); report it as it stands.
    const faceLostSecondsNow = proctorStats.faceLostSeconds + ongoingAbsenceSeconds(proctorRef.current, performance.now());

    // Retrying after a failure must not repeat work already committed. The
    // previous version re-ran the save AND re-incremented the question count
    // on every retry, so one hiccup could duplicate the answer and desync the
    // progress counter from the backend's. Each step is now latched.
    const answerForThisTurn = transcript;

    try {
      // ---- Step 1: persist the answer (skipped if a prior attempt got it in)
      if (!answerSavedRef.current) {
        await apiFetch(`${API_BASE_URL}/save`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            question: currentQuestion,
            answer: answerForThisTurn,
            session_id: sessionId,
            name: name,
            email: email,
            role: role,
            tab_switches: tabSwitches,
            copy_attempts: copyAttempts,
            consent_accepted_at: consentAcceptedAt,
            face_lost_count: proctorStats.faceLostCount,
            face_lost_seconds: Math.round(faceLostSecondsNow),
            multiple_faces_count: proctorStats.multipleFacesCount,
            movement_events: proctorStats.movementEvents,
            photo: photoForThisSave,
            multi_face_photos: evidenceForThisSave,
          })
        }, {
          onRetry: () => setStatusText("Saving your answer — retrying…"),
        });
        answerSavedRef.current = true;
        if (photoForThisSave) photoSentRef.current = true;
        // Frames captured while this save was in flight stay queued.
        pendingEvidenceRef.current = pendingEvidenceRef.current.slice(evidenceForThisSave.length);
        // A refresh while the next question loads must not save this one again.
        saveProgressRef.current();
      }

      // ---- Step 2: work out the new count
      // Applied only together with the next question (or completion), so a
      // failure or a refresh in between resumes from the right question.
      const newQuestionCount = questionCount + 1;

      // Check if this was the last question (against the most recently
      // decided total — the backend may have already extended it based on
      // how earlier answers went, or may extend it further in this call).
      if (newQuestionCount >= totalQuestions) {
        setQuestionCount(newQuestionCount);
        setInterviewComplete(true);
        setStatusText("Interview complete!");
        setIsProcessing(false); // Stop processing
        return; // Stop here, don't fetch another question
      }

      // ---- Step 3: fetch the next question
      setStatusText("Preparing the next question…");
      const data = await apiFetch<{ question?: string; total_questions?: number }>(
        `${API_BASE_URL}/chat`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            session_id: sessionId,
            message: answerForThisTurn,
            domain: role,
            name,
            question_number: newQuestionCount,
          })
        },
        { onRetry: () => setStatusText("Connection hiccup — retrying…") },
      );

      // A 2xx with no usable question would previously blank the interview
      // screen silently; treat it as the failure it is.
      if (!data.question || typeof data.question !== "string") {
        throw new Error("The interviewer did not return a question.");
      }

      if (typeof data.total_questions === "number") {
        setTotalQuestions(data.total_questions);
      }
      setQuestionCount(newQuestionCount);
      setCurrentQuestion(data.question);
      // This turn is fully committed — arm the latch for the next answer.
      answerSavedRef.current = false;
      setTranscript("");
      setTotalSeconds(0);
      setSubmitted(false);
      isRecordingRef.current = false;
      setIsRecording(false);
      setStatusText("Ready to record");

    } catch (error) {
      console.error('Failed to submit answer:', error);
      showCustomAlert(friendlyMessage(
        error,
        "We couldn't reach the interview service. Your answer is still here — please press Submit again.",
      ));
      setStatusText("Couldn't submit — press Submit to retry");
      setSubmitted(false); // Allow resubmission on error
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div className="min-h-screen bg-ink text-txt-hi font-display antialiased selection:bg-acc-cyan/40">
      {/* Fullscreen gate — blocks the entire interview whenever the candidate
          is not in fullscreen. Sits above everything else (z-50) so nothing
          underneath is reachable until fullscreen is restored. */}
      {!isFullscreen && !interviewComplete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/95 backdrop-blur-md px-6">
          <div className="vh-card max-w-md w-full p-7 text-center">
            <div className="mx-auto mb-4 h-12 w-12 rounded-full bg-[rgba(177,18,38,.1)] border border-[rgba(177,18,38,.25)] flex items-center justify-center">
              <AlertTriangle className="h-6 w-6 text-[#E05860]" />
            </div>
            <h2 className="text-[17px] font-bold text-txt-hi">Fullscreen required</h2>
            <p className="mt-2 text-[13.5px] leading-relaxed text-txt-low">
              This interview only runs in fullscreen mode to keep proctoring active. Recording is paused while you're out of fullscreen — return to continue.
            </p>
            <button
              onClick={requestFullscreen}
              className="mt-5 w-full px-5 py-3 text-[13.5px] rounded-xl font-semibold vh-btn-primary"
            >
              Enter Fullscreen
            </button>
            <p className="mt-3 text-[11.5px] text-txt-low">
              Or press <span className="font-semibold text-txt-mid">{FULLSCREEN_SHORTCUT}</span> on your keyboard
            </p>
          </div>
        </div>
      )}

      {/* An in-page dialog: a native confirm() would drop out of fullscreen. */}
      {confirmingExit && !interviewComplete && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="exit-title"
          aria-describedby="exit-body"
          className="fixed inset-0 z-40 flex items-center justify-center bg-ink/95 backdrop-blur-md px-6"
        >
          <div className="vh-card max-w-md w-full p-7 text-center">
            <h2 id="exit-title" className="text-[17px] font-bold text-txt-hi">Exit the interview?</h2>
            <p id="exit-body" className="mt-2 text-[13.5px] leading-relaxed text-txt-low">
              You won't be able to come back to it. Your invite code has been used, so starting again may need a new one.
            </p>
            <button
              autoFocus
              onClick={() => setConfirmingExit(false)}
              className="mt-5 w-full px-5 py-3 text-[13.5px] rounded-xl font-semibold vh-btn-primary"
            >
              Continue interview
            </button>
            <button onClick={onBack} className="mt-3 w-full vh-btn-ghost justify-center px-5 py-3 text-[13.5px]">
              Exit interview
            </button>
          </div>
        </div>
      )}

      {/* Proctoring monitor — fixed top-right */}
      <div className="fixed top-[72px] sm:top-[84px] right-2 sm:right-4 z-10 w-[112px] xs:w-[136px] sm:w-[180px] md:w-[212px] vh-card overflow-hidden">
        <div className="px-2 sm:px-3.5 py-1.5 sm:py-2.5 flex items-center justify-between gap-1 border-b border-hairline bg-surface-2/70">
          <span className="flex items-center gap-1.5 sm:gap-2 text-[9px] sm:text-[11px] font-medium text-txt-mid uppercase tracking-[0.1em]">
            <Camera className="h-3 w-3 sm:h-3.5 sm:w-3.5 text-txt-low flex-shrink-0" />
            Proctoring
          </span>
          {!cameraError && faceStatus === "detected" && (
            <span className="h-1.5 w-1.5 rounded-full bg-acc-emerald animate-pulse" />
          )}
        </div>
        <div className="relative bg-black h-[84px] xs:h-[100px] sm:h-[128px] md:h-[150px]">
          {cameraError ? (
            <div className="h-full flex flex-col items-center justify-center gap-2 px-2">
              <CameraOff className="h-5 w-5 sm:h-7 sm:w-7 text-[#E05860]/60" />
              <span className="text-[10px] sm:text-xs text-[#E05860] text-center leading-tight">Camera unavailable</span>
            </div>
          ) : (
            <video ref={videoRef} autoPlay muted playsInline className="w-full h-full object-cover" />
          )}
        </div>
        {cameraError && (
          <div className="px-2 sm:px-3.5 py-1.5 sm:py-2 bg-[rgba(177,18,38,.1)] border-t border-[rgba(177,18,38,.2)]">
            <p className="text-[9.5px] sm:text-[11px] leading-snug text-[#DFA2A8]">{cameraError}</p>
          </div>
        )}
        {!cameraError && (
          <div className={`px-2 sm:px-3.5 py-1 sm:py-1.5 border-t border-hairline ${
            faceStatus === "detected" ? "bg-[rgba(95,164,127,.06)]" : faceStatus === "none" ? "bg-[rgba(177,18,38,.1)]" : "bg-surface-2/50"
          }`}>
            <p className={`text-[9.5px] sm:text-[11px] leading-tight ${
              faceStatus === "detected" ? "text-acc-emerald" : faceStatus === "none" ? "text-[#E05860]" : "text-txt-low"
            }`}>
              {faceStatus === "detected" && "Face detected"}
              {faceStatus === "none" && "No face detected"}
              {faceStatus === "loading" && "Starting face check…"}
              {faceStatus === "unavailable" && "Face check unavailable"}
            </p>
          </div>
        )}
        {/* Tab switches and copy attempts are shown as separate figures: one is
            leaving the interview (tab, app, or a macOS Space swipe), the other
            is trying to lift the question text. Merging them hid which had
            actually happened. */}
        <div className={`px-2 sm:px-3.5 py-1 sm:py-1.5 border-t border-hairline ${tabSwitches > 0 || copyAttempts > 0 ? "bg-amber-500/10" : "bg-surface-2/50"}`}>
          <p className={`text-[9.5px] sm:text-[11px] leading-tight ${tabSwitches > 0 || copyAttempts > 0 ? "text-amber-400" : "text-txt-low"}`}>
            Tab switches: {tabSwitches} · Copy attempts: {copyAttempts}
          </p>
        </div>
        {(proctorStats.faceLostCount > 0 || proctorStats.multipleFacesCount > 0 || proctorStats.movementEvents >= PROCTOR.movementFlagThreshold) && (
          <div className="px-2 sm:px-3.5 py-1 sm:py-1.5 border-t border-hairline bg-amber-500/10">
            <p className="text-[9.5px] sm:text-[11px] leading-relaxed text-amber-400">
              {proctorStats.faceLostCount > 0 && `Left view: ${proctorStats.faceLostCount}× `}
              {proctorStats.multipleFacesCount > 0 && `· Multiple faces: ${proctorStats.multipleFacesCount}× `}
              {proctorStats.movementEvents >= PROCTOR.movementFlagThreshold && `· Movement flagged`}
            </p>
          </div>
        )}
      </div>

      <header className="sticky top-0 z-20 backdrop-blur-xl bg-ink/[.82] border-b border-hairline">
        <div className="max-w-6xl mx-auto px-4 sm:px-7 h-16 flex items-center justify-between gap-3">
          <div className="flex flex-col leading-tight">
            <span className="text-[15px] font-bold tracking-[0.1em]">VOXHIRE</span>
            <span className="text-[9.5px] font-medium tracking-[0.2em] text-txt-low uppercase truncate">{roleTitle} interview</span>
          </div>
          <div className="flex items-center gap-5">
            <span className="hidden md:inline-flex vh-badge tabular-nums">
              <span className="h-1.5 w-1.5 rounded-full bg-acc-cyan animate-pulse" />
              {formatTime(elapsedSeconds)}
            </span>
            <div className="hidden sm:flex items-center gap-3">
              {photo && <img src={photo} alt={name} className="h-8 w-8 rounded-full object-cover border border-hairline-strong" />}
              <div className="text-right leading-tight">
                <p className="text-[13.5px] font-medium">{name}</p>
                <p className="text-[11px] text-txt-low">{email}</p>
              </div>
            </div>
            <button onClick={() => (interviewComplete ? onBack() : setConfirmingExit(true))} className="text-[13px] text-txt-mid hover:text-txt-hi transition-colors">Exit</button>
          </div>
        </div>
        {/* Progress */}
        {!interviewComplete && (
          <div className="h-0.5 bg-surface-2">
            <div
              className="h-full transition-all duration-700 ease-out"
              style={{
                width: `${progressPct}%`,
                background: "linear-gradient(90deg,#6E0F1E,#B11226)",
              }}
            />
          </div>
        )}
      </header>

      <main className="max-w-6xl mx-auto px-4 sm:px-7 py-6 sm:py-10 space-y-6 pr-[124px] xs:pr-[150px] sm:pr-[196px] md:pr-[248px] lg:pr-[264px]">
        {isProcessing && !currentQuestion && !interviewComplete ? (
          <div className="vh-card-raised p-12 text-center animate-fade-up">
            <Loader2 className="h-8 w-8 animate-spin mx-auto mb-5 text-acc-cyan" />
            <p className="text-txt-mid vh-shimmer-text">Preparing your interview…</p>
          </div>
        ) : (
          <>
            {!interviewComplete && (
              <div key={questionCount} className="animate-fade-up space-y-6">
                {/* Question — the centerpiece */}
                <div className="vh-card-raised overflow-hidden">
                  <div className="px-5 sm:px-8 pt-6 sm:pt-8 pb-6 sm:pb-7">
                    <div className="flex items-center gap-3 mb-5">
                      <span className="inline-flex items-center gap-2 rounded-full border border-[rgba(177,18,38,.4)] bg-[rgba(177,18,38,.08)] px-3.5 py-1.5 text-[11.5px] font-semibold text-[#E05860] tabular-nums tracking-[0.04em]">
                        QUESTION {questionCount + 1}
                      </span>
                      <span className="text-xs text-txt-low">Voice answer</span>
                    </div>
                    <div className="flex items-start gap-4">
                      {/* select-none so the question cannot be highlighted and
                          dragged out; the copy/context-menu handlers above
                          cover the keyboard and right-click routes. */}
                      <h3 className="flex-1 min-w-0 text-lg sm:text-2xl md:text-[26px] leading-[1.35] tracking-[-0.02em] font-semibold text-txt-hi select-none">
                        {currentQuestion}
                      </h3>
                      <button
                        onClick={() => (isSpeaking ? stopSpeaking() : speakQuestion(currentQuestion))}
                        disabled={isRecording}
                        title={isSpeaking ? "Stop speaking" : "Replay question"}
                        className={`flex-shrink-0 h-11 w-11 grid place-items-center rounded-xl border transition-all duration-200 disabled:opacity-40 disabled:cursor-not-allowed ${
                          isSpeaking
                            ? "border-[rgba(200,29,37,.5)] bg-surface-1 text-txt-hi"
                            : "border-hairline-strong bg-surface-1 text-txt-mid hover:border-[rgba(200,29,37,.5)] hover:text-txt-hi"
                        }`}
                      >
                        <Volume2 className="h-4.5 w-4.5" />
                      </button>
                    </div>
                    {isSpeaking && (
                      <p className="mt-3 text-xs text-txt-mid flex items-center gap-2">
                        <span className="h-1.5 w-1.5 rounded-full bg-acc-cyan animate-pulse" />
                        Interviewer is speaking…
                      </p>
                    )}
                  </div>

                  {/* Waveform stage */}
                  <div className="px-5 sm:px-8 pb-6 sm:pb-8">
                    <div
                      className="rounded-2xl border transition-colors duration-500"
                      style={{
                        borderColor: isRecording ? "rgba(177,18,38,.28)" : "rgba(255,255,255,0.06)",
                        background: isRecording
                          ? "radial-gradient(80% 100% at 50% 0%, rgba(177,18,38,.06), transparent 70%), #0B0B0C"
                          : "#0B0B0C",
                      }}
                    >
                      <div className="flex items-end justify-center gap-[3px] sm:gap-[5px] h-16 sm:h-24 px-3 sm:px-6 pt-4 sm:pt-5 overflow-hidden">
                        {micLevels.map((level, i) => (
                          <span
                            key={i}
                            className="w-1.5 sm:w-2 rounded-full transition-colors duration-300"
                            style={{
                              height: `${8 + level * 92}%`,
                              transition: "height 0.1s ease-out, background 0.3s",
                              background: isRecording ? `rgba(200,29,37,${(0.35 + level * 0.65).toFixed(2)})` : "#1E1F23",
                            }}
                          />
                        ))}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 px-4 sm:px-5 py-3 border-t border-hairline/60 mt-4 bg-[rgba(5,5,5,.35)]">
                        <span
                          className="inline-flex items-center gap-2 text-xs font-medium"
                          style={{
                            color: isRecording
                              ? "#DFA2A8"
                              : isProcessing || statusText.includes("Transcribing")
                                ? "#B3B3B8"
                                : "#7C7C84",
                          }}
                        >
                          {isRecording && (
                            <span
                              className="h-2 w-2 rounded-full bg-acc-cyan animate-pulse"
                              style={{ boxShadow: "0 0 0 3px rgba(177,18,38,.15)" }}
                            />
                          )}
                          {(isProcessing || statusText.includes("Transcribing")) && <Loader2 className="h-3 w-3 animate-spin" />}
                          {statusText}
                        </span>
                        {isRecording && (
                          <span className="inline-flex items-center gap-2 rounded-full border border-[rgba(177,18,38,.3)] bg-[rgba(177,18,38,.07)] px-3 py-1 text-[10.5px] font-semibold tracking-[0.12em] text-[#C4818A]">
                            REC
                            <span className="tabular-nums font-medium tracking-[0.04em] text-[#DFA2A8]">{formatTime(totalSeconds)} / {formatTime(MAX_RECORDING_SECONDS)}</span>
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Controls */}
                    <div className="mt-6 grid grid-cols-2 sm:flex sm:items-center gap-3 sm:flex-wrap">
                      <button
                        onClick={startRecording}
                        disabled={isRecording || submitted || isProcessing || !isFullscreen}
                        className={`px-5 py-3 text-[13.5px] rounded-xl font-semibold inline-flex items-center gap-2 transition-all duration-200 disabled:opacity-40 disabled:cursor-not-allowed ${
                          isRecording
                            ? "bg-[rgba(177,18,38,.08)] border border-[rgba(177,18,38,.4)] text-[#DFA2A8]"
                            : "vh-btn-primary"
                        }`}
                      >
                        <Mic className="h-4 w-4" />
                        {isRecording ? "Recording…" : "Start recording"}
                      </button>
                      <button
                        onClick={stopRecording}
                        disabled={!isRecording}
                        className="vh-btn-ghost px-5 py-3 text-[13.5px]"
                      >
                        <StopCircle className="h-4 w-4 text-txt-mid" />
                        Stop
                      </button>
                      <button
                        onClick={retake}
                        disabled={!transcript || isRecording || submitted}
                        className="vh-btn-ghost px-4 py-3 text-[13.5px]"
                      >
                        <RotateCcw className="h-4 w-4 text-txt-mid" />
                        Retake
                      </button>
                      <div className="hidden sm:block sm:flex-1" />
                      <button
                        onClick={submitAnswer}
                        disabled={!transcript || submitted || isProcessing || isRecording}
                        className="vh-btn-primary px-6 py-3 text-[13.5px]"
                      >
                        {isProcessing ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin" />
                            Processing…
                          </>
                        ) : (
                          <>
                            <Send className="h-4 w-4" />
                            Submit answer
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Transcript */}
                {transcript && (
                  <div className="vh-card p-6 animate-fade-up">
                    <div className="flex items-center justify-between mb-3">
                      <span className="flex items-center gap-2.5 text-[13.5px] font-semibold text-txt-hi">
                        <Headphones className="h-4 w-4 text-acc-emerald" />
                        Your answer
                      </span>
                      <span className="vh-badge tabular-nums">{transcript.trim().split(" ").length} words</span>
                    </div>
                    <div className="max-h-44 overflow-y-auto text-[14.5px] text-txt-mid leading-[1.7]">
                      {transcript}
                    </div>
                  </div>
                )}
              </div>
            )}

            {interviewComplete && (
              <div className="vh-card-raised p-10 text-center animate-fade-up">
                <div className="mx-auto h-16 w-16 rounded-2xl bg-[rgba(95,164,127,.08)] border border-[rgba(95,164,127,.3)] grid place-items-center mb-6">
                  <CheckCircle2 className="h-[30px] w-[30px] text-acc-emerald" />
                </div>
                <h4 className="text-2xl tracking-[-0.02em] font-semibold">Interview complete</h4>
                <p className="mt-3 max-w-md mx-auto text-[14.5px] leading-relaxed text-txt-mid">
                  Thank you, {name}! Your responses have been saved and your
                  evaluation is ready to generate.
                </p>
                <button
                  onClick={() => onFinishInterview(sessionId)}
                  className="vh-btn-primary mt-8 px-8 py-3.5 text-[15px]"
                >
                  View my results
                  <ArrowRight className="h-4 w-4" />
                </button>
                <div className="mt-6 flex justify-center"><PoweredByIScale /></div>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}
