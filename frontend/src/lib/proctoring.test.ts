import { describe, expect, it } from "vitest";
import { PROCTOR, type Face, confirmFaces, newProctorTracker, trackProctorFrame, ongoingAbsenceSeconds } from "./proctoring";

const face = (cx: number, cy: number, w = 0.3): Face => ({ x: cx - w / 2, y: cy - w / 2, w, h: w });

/** Feed `frames` (one per tick) and total up the events. */
function run(frames: Face[][]) {
  const t = newProctorTracker();
  const totals = { left: 0, returnedSeconds: 0, multi: 0, evidence: 0, movement: 0 };
  frames.forEach((faces, i) => {
    const ev = trackProctorFrame(t, faces, i * PROCTOR.tickMs);
    totals.left += ev.leftFrame ? 1 : 0;
    totals.returnedSeconds += ev.returnedAfterSeconds ?? 0;
    totals.multi += ev.multipleFaces ? 1 : 0;
    totals.evidence += ev.captureEvidence ? 1 : 0;
    totals.movement += ev.movement ? 1 : 0;
  });
  return { t, totals };
}

const ticks = (ms: number) => Math.ceil(ms / PROCTOR.tickMs);
const repeat = <T,>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i));
const still = (n: number, cx = 0.5, cy = 0.5) => repeat(n, () => [face(cx, cy)]);

describe("leaving the frame", () => {
  it("ignores brief detection misses", () => {
    const { totals } = run([...still(10), [], [], ...still(10), [], ...still(10)]);
    expect(totals.left).toBe(0);
  });

  it("counts a sustained absence once and times it on return", () => {
    const away = ticks(6000);
    const { totals } = run([...still(10), ...repeat(away, () => []), ...still(5)]);
    expect(totals.left).toBe(1);
    expect(totals.returnedSeconds).toBeCloseTo((away * PROCTOR.tickMs) / 1000, 5);
  });

  it("does not count the time before the candidate first sits down", () => {
    const { totals } = run([...repeat(20, () => []), ...still(10)]);
    expect(totals.left).toBe(0);
  });

  it("reports an absence still in progress", () => {
    const { t } = run([...still(4), ...repeat(ticks(5000), () => [])]);
    expect(ongoingAbsenceSeconds(t, ticks(5000) * PROCTOR.tickMs + 4 * PROCTOR.tickMs)).toBeGreaterThan(4);
  });
});

describe("multiple faces", () => {
  const two = () => [face(0.4, 0.5), face(0.8, 0.4, 0.15)];

  it("ignores a one-frame phantom second face", () => {
    const { totals } = run([...still(5), two(), ...still(5), two(), ...still(5)]);
    expect(totals.multi).toBe(0);
  });

  it("counts a sustained second face once and captures evidence", () => {
    const { totals } = run([...still(5), ...repeat(ticks(10_000), two), ...still(5)]);
    expect(totals.multi).toBe(1);
    expect(totals.evidence).toBe(1);
  });

  it("does not recount a second face that flickers within one incident", () => {
    const flicker = repeat(ticks(10_000), (i) => (i % 3 === 0 ? [face(0.4, 0.5)] : two()));
    const { totals } = run([...still(5), ...flicker]);
    expect(totals.multi).toBe(1);
  });

  it("caps evidence frames per interview", () => {
    const incident = [...repeat(ticks(3000), two), ...still(ticks(PROCTOR.evidenceGapMs + 5000))];
    const { totals } = run(repeat(PROCTOR.maxEvidencePhotos + 2, () => incident).flat());
    expect(totals.multi).toBe(PROCTOR.maxEvidencePhotos + 2);
    expect(totals.evidence).toBe(PROCTOR.maxEvidencePhotos);
  });
});

describe("movement", () => {
  it("ignores small head movement and jitter", () => {
    const jitter = repeat(200, (i) => [face(0.5 + 0.08 * Math.sin(i), 0.5 + 0.05 * Math.cos(i * 1.3))]);
    expect(run(jitter).totals.movement).toBe(0);
  });

  it("ignores a quick lean that returns before it is sustained", () => {
    const { totals } = run([...still(10), [face(0.85, 0.5)], [face(0.85, 0.5)], ...still(10)]);
    expect(totals.movement).toBe(0);
  });

  it("absorbs slow posture drift", () => {
    const drift = repeat(400, (i) => [face(0.5 + (0.3 * i) / 400, 0.5)]);
    expect(run(drift).totals.movement).toBe(0);
  });

  it("counts a large sustained shift once", () => {
    const { totals } = run([...still(10), ...still(ticks(4000), 0.85, 0.5), ...still(10)]);
    expect(totals.movement).toBe(1);
  });

  it("treats a long-held new position as a re-seat, not repeated movement", () => {
    const { totals } = run([...still(10), ...still(ticks(30_000), 0.8, 0.5)]);
    expect(totals.movement).toBe(1);
  });

  it("counts a sustained lean itself when detection flickers during it", () => {
    // No return to centre afterwards: the lean alone must be counted, not
    // only the move back once the lean has been mistaken for the resting spot.
    const lean = repeat(ticks(6000), (i) => (i % 3 === 2 ? [] : [face(0.85, 0.5)]));
    expect(run([...still(10), ...lean]).totals.movement).toBe(1);
  });

  it("does not add a movement event on returning from outside the frame", () => {
    const { totals } = run([...still(10), ...repeat(ticks(4000), () => []), ...still(20, 0.75, 0.5)]);
    expect(totals.left).toBe(1);
    expect(totals.movement).toBe(0);
  });
});

describe("throttled background ticks", () => {
  it("does not confirm signals across a long gap between samples", () => {
    const t = newProctorTracker();
    const two = [face(0.4, 0.5), face(0.8, 0.4, 0.15)];
    let now = 0;
    for (let i = 0; i < 10; i++) trackProctorFrame(t, [face(0.5, 0.5)], (now += PROCTOR.tickMs));
    // One sample a minute, as in a throttled tab: each is a lone phantom.
    const seen = { multi: 0, left: 0 };
    for (let i = 0; i < 5; i++) {
      const ev1 = trackProctorFrame(t, two, (now += 60_000));
      const ev2 = trackProctorFrame(t, [], (now += 60_000));
      seen.multi += ev1.multipleFaces ? 1 : 0;
      seen.left += ev2.leftFrame ? 1 : 0;
    }
    expect(seen).toEqual({ multi: 0, left: 0 });
  });
});

describe("confirming extra faces", () => {
  const candidate = face(0.4, 0.5);
  const other = face(0.8, 0.4, 0.15);

  it("drops a background object that fails the re-check, however long it is there", () => {
    const frames = repeat(ticks(60_000), () => confirmFaces([candidate, other], (f) => f === candidate));
    expect(run(frames).totals.multi).toBe(0);
  });

  it("keeps the candidate when the object is the larger box", () => {
    const object = face(0.8, 0.5, 0.4);
    expect(confirmFaces([object, candidate], (f) => f === candidate)).toEqual([candidate]);
  });

  it("still reports a real second person", () => {
    const frames = repeat(ticks(5000), () => confirmFaces([candidate, other], () => true));
    expect(run(frames).totals.multi).toBe(1);
  });

  it("merges two boxes on the same face", () => {
    expect(confirmFaces([candidate, face(0.42, 0.52, 0.2)], () => true)).toEqual([candidate]);
  });

  it("never re-checks a lone face or reports the candidate absent", () => {
    expect(confirmFaces([candidate], () => false)).toEqual([candidate]);
    expect(confirmFaces([candidate, other], () => false)).toEqual([candidate]);
  });
});
