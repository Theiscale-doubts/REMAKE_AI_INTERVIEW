// Camera proctoring: turns per-frame face detections into proctoring events.
//
// The detector runs every tick and is noisy frame to frame, so every signal
// here must PERSIST before it counts. Counting raw frame transitions (the
// previous approach) turned a blink, a nod or a hand to the face into "left
// view" and "movement" events.

/** A detected face as fractions of the frame (0-1), independent of resolution. */
export interface Face {
  x: number;
  y: number;
  w: number;
  h: number;
}

type Point = { x: number; y: number };

export const PROCTOR = {
  tickMs: 500,
  // Background tabs throttle timers to one tick a second, and after a few
  // minutes to one a minute. Two samples further apart than this say nothing
  // about what happened between them, so signals not yet confirmed restart
  // instead of confirming across the gap. Kept well above the 1s throttle and
  // any main-thread stall, or a busy machine would never confirm anything.
  maxTickGapMs: 3000,
  // Detector confidence and minimum face width (fraction of frame width).
  // Tiny, low-confidence boxes are almost always patterns or posters.
  minFaceScore: 0.6,
  minFaceWidth: 0.05,

  // Second look at each face when more than one is reported. The model shrinks
  // the whole frame to 128px, so a chair, curtain or lamp can pass for a small
  // face. Re-running it on an enlarged crop (recheckPad x the box) gives it
  // enough detail to tell. Raising minFaceScore instead would miss many real
  // second people, whose full-frame scores overlap with those of objects.
  recheckPad: 3,
  recheckScore: 0.7,
  recheckSize: 256,

  // Leaving the frame: the face must be gone this long to count. Shorter
  // absences are missed detections or a quick glance down.
  faceLostGraceMs: 2000,
  // The live "No face detected" status waits this long, so it does not flicker.
  faceStatusGraceMs: 1000,

  // Second face: must be in view this long to count as one incident. The
  // detector often drops a real second face for a frame or two, so a gap
  // shorter than multiFaceGapMs does not restart the clock. The incident ends
  // once no second face has been seen for multiFaceClearMs, so one flickering
  // detection is not counted over and over.
  multiFaceConfirmMs: 1500,
  multiFaceGapMs: 1000,
  multiFaceClearMs: 3000,
  // Evidence frames per interview, and the minimum gap between them.
  // Mirrors storage.MAX_MULTI_FACE_PHOTOS on the backend.
  maxEvidencePhotos: 3,
  evidenceGapMs: 20_000,
  // A Google Sheets cell holds 50,000 characters, and each image (evidence
  // frame or candidate snapshot) gets one cell. Mirrors the backend's
  // storage.SHEET_CELL_IMAGE_LIMIT, which drops anything larger from the sheet.
  maxSheetImageChars: 45_000,

  // Movement. The face centre is smoothed, then compared with the
  // candidate's settled position, which itself follows slow posture changes.
  // Only a large shift (a fifth of the frame) held for moveSustainMs, or the
  // face drifting to the frame edge, counts, with a cooldown between counts.
  smoothAlpha: 0.5,
  baselineAlpha: 0.05,
  moveThreshold: 0.2,
  edgeMargin: 0.08,
  moveSustainMs: 1500,
  moveCooldownMs: 5000,
  // A shift held this long is a new seating position, not movement: adopt it
  // as the settled position (it has already been counted once).
  resettleMs: 8000,
  // Sustained movement episodes before movement is raised as a flag.
  // Mirrors storage.MOVEMENT_FLAG_THRESHOLD on the backend.
  movementFlagThreshold: 3,
} as const;

export interface ProctorTracker {
  lastTickAt: number;
  seenFace: boolean;
  absentSince: number | null;
  absenceCounted: boolean;
  multiSince: number | null;
  multiLastSeen: number;
  multiActive: boolean;
  evidenceTaken: number;
  lastEvidenceAt: number;
  smooth: Point | null;
  baseline: Point | null;
  excursionSince: number | null;
  excursionCounted: boolean;
  lastMovementAt: number;
}

export interface ProctorFrameEvents {
  /** Whether the live status should read "Face detected". */
  faceVisible: boolean;
  /** The candidate has just been out of frame for faceLostGraceMs. */
  leftFrame: boolean;
  /** Set on return from a counted absence: how long it lasted. */
  returnedAfterSeconds: number | null;
  /** A second face has just been confirmed (once per incident). */
  multipleFaces: boolean;
  /** Take an evidence frame now. */
  captureEvidence: boolean;
  /** A sustained movement episode has just been confirmed. */
  movement: boolean;
}

export function newProctorTracker(): ProctorTracker {
  return {
    lastTickAt: -Infinity,
    seenFace: false,
    absentSince: null,
    absenceCounted: false,
    multiSince: null,
    multiLastSeen: -Infinity,
    multiActive: false,
    evidenceTaken: 0,
    lastEvidenceAt: -Infinity,
    smooth: null,
    baseline: null,
    excursionSince: null,
    excursionCounted: false,
    lastMovementAt: -Infinity,
  };
}

/** Seconds of a counted absence that is still in progress (0 if none). */
export function ongoingAbsenceSeconds(t: ProctorTracker, now: number): number {
  return t.absenceCounted && t.absentSince !== null ? (now - t.absentSince) / 1000 : 0;
}

const lerp = (a: Point, b: Point, k: number): Point => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });

/** Whether the centre of `b` lies inside `a`. */
function containsCentre(a: Face, b: Face): boolean {
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  return cx >= a.x && cx <= a.x + a.w && cy >= a.y && cy <= a.y + a.h;
}

/**
 * Drop background objects and duplicate boxes from one frame's detections.
 * `faces` must be sorted largest first. A lone face is returned untouched, so
 * this can only ever affect the second-person check, never whether the
 * candidate themselves is seen.
 */
export function confirmFaces(faces: Face[], isRealFace: (f: Face) => boolean): Face[] {
  if (faces.length < 2) return faces;
  const kept: Face[] = [];
  for (const f of faces) {
    if (isRealFace(f) && !kept.some((k) => containsCentre(k, f))) kept.push(f);
  }
  // Something was detected, so the candidate still counts as present.
  return kept.length > 0 ? kept : [faces[0]];
}

/** The part of MediaPipe's FaceDetector (IMAGE mode) the re-check needs. */
export interface CropDetector {
  detect(image: HTMLCanvasElement): {
    detections: {
      categories: { score: number }[];
      boundingBox?: { originX: number; originY: number; width: number; height: number };
    }[];
  };
}

/** Build the re-check for confirmFaces: detect again on an enlarged crop. */
export function createFaceRecheck(detector: CropDetector, video: HTMLVideoElement): (f: Face) => boolean {
  const size = PROCTOR.recheckSize;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  return (f) => {
    if (!ctx) return true;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const side = Math.max(f.w * vw, f.h * vh) * PROCTOR.recheckPad;
    const left = (f.x + f.w / 2) * vw - side / 2;
    const top = (f.y + f.h / 2) * vh - side / 2;
    // Anything past the frame edge stays black.
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(video, left, top, side, side, 0, 0, size, size);
    // The face must be found again where it was, at a similar size: a
    // neighbour's face elsewhere in the crop does not vouch for this one.
    const expected = size / PROCTOR.recheckPad;
    return detector.detect(canvas).detections.some((d) => {
      const b = d.boundingBox;
      if (!b || (d.categories[0]?.score ?? 0) < PROCTOR.recheckScore) return false;
      const off = Math.hypot(b.originX + b.width / 2 - size / 2, b.originY + b.height / 2 - size / 2);
      return off < expected / 2 && b.width > expected / 2;
    });
  };
}

/**
 * Advance the tracker by one detection frame. `faces` must be sorted largest
 * first; the largest face is taken to be the candidate.
 */
export function trackProctorFrame(t: ProctorTracker, faces: Face[], now: number): ProctorFrameEvents {
  const ev: ProctorFrameEvents = {
    faceVisible: true,
    leftFrame: false,
    returnedAfterSeconds: null,
    multipleFaces: false,
    captureEvidence: false,
    movement: false,
  };

  if (now - t.lastTickAt > PROCTOR.maxTickGapMs) {
    if (!t.absenceCounted) t.absentSince = null;
    if (!t.multiActive) t.multiSince = null;
    t.excursionSince = null;
  }
  t.lastTickAt = now;

  // ── Presence ──
  if (faces.length === 0) {
    t.absentSince ??= now;
    const absentFor = now - t.absentSince;
    ev.faceVisible = t.seenFace && absentFor < PROCTOR.faceStatusGraceMs;
    // Only once a face has been seen: sitting down at the start is not leaving.
    if (t.seenFace && !t.absenceCounted && absentFor >= PROCTOR.faceLostGraceMs) {
      ev.leftFrame = true;
      t.absenceCounted = true;
    }
    // After a real absence, re-establish the settled position on return, so
    // coming back slightly off from where they left is not also counted as
    // movement. A brief miss must NOT reset it: a lean that makes detection
    // flicker would otherwise re-anchor the position to the lean every few
    // frames and never be counted.
    if (absentFor >= PROCTOR.faceLostGraceMs) {
      t.smooth = null;
      t.baseline = null;
      t.excursionSince = null;
      t.excursionCounted = false;
    }
  } else {
    if (t.absenceCounted && t.absentSince !== null) {
      ev.returnedAfterSeconds = (now - t.absentSince) / 1000;
    }
    t.absentSince = null;
    t.absenceCounted = false;
    t.seenFace = true;
  }

  // ── Second face ──
  if (faces.length > 1) {
    t.multiLastSeen = now;
    t.multiSince ??= now;
    if (!t.multiActive && now - t.multiSince >= PROCTOR.multiFaceConfirmMs) {
      t.multiActive = true;
      ev.multipleFaces = true;
      if (t.evidenceTaken < PROCTOR.maxEvidencePhotos && now - t.lastEvidenceAt >= PROCTOR.evidenceGapMs) {
        ev.captureEvidence = true;
        t.evidenceTaken += 1;
        t.lastEvidenceAt = now;
      }
    }
  } else {
    const sinceSeen = now - t.multiLastSeen;
    if (!t.multiActive && sinceSeen > PROCTOR.multiFaceGapMs) t.multiSince = null;
    if (t.multiActive && sinceSeen >= PROCTOR.multiFaceClearMs) {
      t.multiActive = false;
      t.multiSince = null;
    }
  }

  // ── Movement ──
  // Only with exactly one face: with two in view the "largest" can swap
  // between them, which would read as a jump. That case is flagged above.
  if (faces.length === 1) {
    const f = faces[0];
    const centre = { x: f.x + f.w / 2, y: f.y + f.h / 2 };
    const smooth = t.smooth ? lerp(t.smooth, centre, PROCTOR.smoothAlpha) : centre;
    t.smooth = smooth;
    t.baseline ??= smooth;

    const m = PROCTOR.edgeMargin;
    const atEdge = smooth.x < m || smooth.x > 1 - m || smooth.y < m || smooth.y > 1 - m;
    const shifted = Math.hypot(smooth.x - t.baseline.x, smooth.y - t.baseline.y) > PROCTOR.moveThreshold;

    if (atEdge || shifted) {
      t.excursionSince ??= now;
      const held = now - t.excursionSince;
      if (!t.excursionCounted && held >= PROCTOR.moveSustainMs && now - t.lastMovementAt >= PROCTOR.moveCooldownMs) {
        ev.movement = true;
        t.excursionCounted = true;
        t.lastMovementAt = now;
      }
      if (held >= PROCTOR.resettleMs) {
        t.baseline = smooth;
        t.excursionSince = null;
      }
    } else {
      t.excursionSince = null;
      t.excursionCounted = false;
      t.baseline = lerp(t.baseline, smooth, PROCTOR.baselineAlpha);
    }
  }

  return ev;
}

/**
 * Grab the current camera frame with every detected face boxed, as a JPEG
 * data URL small enough for one spreadsheet cell. Returns null on any failure
 * so evidence capture can never disrupt the interview.
 */
export function captureEvidenceFrame(video: HTMLVideoElement, faces: Face[]): string | null {
  if (!video.videoWidth || !video.videoHeight) return null;
  try {
    for (const [width, quality] of [[480, 0.6], [360, 0.5], [280, 0.45]] as const) {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = Math.round((video.videoHeight * width) / video.videoWidth);
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = "#ff2d3a";
      ctx.lineWidth = Math.max(2, width / 160);
      for (const f of faces) {
        ctx.strokeRect(f.x * canvas.width, f.y * canvas.height, f.w * canvas.width, f.h * canvas.height);
      }
      const stamp = `${faces.length} faces · ${new Date().toLocaleString()}`;
      ctx.font = `${Math.round(width / 32)}px sans-serif`;
      ctx.fillStyle = "rgba(0,0,0,.6)";
      ctx.fillRect(0, canvas.height - width / 18, canvas.width, width / 18);
      ctx.fillStyle = "#fff";
      ctx.fillText(stamp, 6, canvas.height - width / 64);
      const dataUrl = canvas.toDataURL("image/jpeg", quality);
      if (dataUrl.length <= PROCTOR.maxSheetImageChars) return dataUrl;
    }
    return null;
  } catch {
    return null;
  }
}
