/**
 * Finger Joint Fit Test: the cut that finds a finger joint's clearance.
 *
 * Pairs of boards with a finger joint between them, from the smallest clearance to
 * the largest by a step, and the clearance cut into both boards of each pair. The
 * first pair that goes together by hand is the figure for Project Settings.
 *
 * Why it is not the Fit Test Coupon (./fitTest.ts): the coupon's key is the board's
 * own face, so only the slot is cut, which is what a dado or a groove is. Both sides
 * of a finger joint are cut, so a bit that leaves too much wood tightens it twice.
 * Here both are, by the same outside profile a real joint gets.
 *
 * The comb is the Finger Joint tool's own (`jointProfile`), so a pair marked 0.30 mm
 * is the joint that tool draws at 0.30 mm. The corners are relieved by the toolpath,
 * to suit whatever bit cuts it. Tabs keep off the comb by themselves (cam/jointTabs.ts),
 * for which a finger has to be wider than the board is thick.
 *
 * The number is whole thousandths of an inch, or hundredths of a millimetre: a
 * decimal point is hopeless with a joint-cutting bit. Every clearance is rounded to
 * one, so the number on a board is always the clearance it was cut with.
 */

import { type FingerJointSettings, type JointRole, jointProfile } from "../model/fingerJoint";
import type { Generator } from "./index";
import type { Handle, Pt, Sketch } from "./sketch";

const MAX_PAIRS = 12;
/** Between two boards (mm): placeOnStock's PART_GAP, two cuts of a 6 mm bit side by side. */
const GAP = 13;
/** Board behind the joint (mm): room for the number, and a grip. */
const BODY = 32;
const DIGIT_W = 9;
const DIGIT_H = 16;
/** From one digit to the next: a 6 mm bit's strokes stay apart. */
const DIGIT_PITCH = 18;
const LABEL_DEPTH = -0.5;

/** Each digit as one stroke, on a grid 1 wide and 2 high from its lower left. The 0 is closed. */
const STROKES: readonly (readonly (readonly [number, number])[])[] = [
  [[0, 0], [1, 0], [1, 2], [0, 2]],
  [[0.5, 0], [0.5, 2]],
  [[0, 2], [1, 2], [1, 1], [0, 1], [0, 0], [1, 0]],
  [[0, 2], [1, 2], [1, 1], [0, 1], [1, 1], [1, 0], [0, 0]],
  [[0, 2], [0, 1], [1, 1], [1, 2], [1, 0]],
  [[1, 2], [0, 2], [0, 1], [1, 1], [1, 0], [0, 0]],
  [[1, 2], [0, 2], [0, 0], [1, 0], [1, 1], [0, 1]],
  [[0, 2], [1, 2], [1, 0]],
  [[0, 1], [0, 2], [1, 2], [1, 1], [0, 1], [0, 0], [1, 0], [1, 1]],
  [[1, 1], [0, 1], [0, 2], [1, 2], [1, 0], [0, 0]],
];

/** The clearances to cut, in whole marks, smallest first; `more` when the range has too many. */
function clearanceMarks(from: number, to: number, step: number, mark: number): { marks: number[]; more: boolean } {
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  const marks: number[] = [];
  for (let i = 0; lo + i * step <= hi + 1e-6; i++) {
    const m = Math.round((lo + i * step) / mark);
    if (m === marks[marks.length - 1]) continue;
    if (marks.length === MAX_PAIRS) return { marks, more: true };
    marks.push(m);
  }
  return { marks, more: false };
}

/** One board, its lower left at `at`: fingers on its right edge, or slots in its left one. */
function board(role: JointRole, at: Pt, w: number, h: number, joint: FingerJointSettings): Pt[] {
  const comb = jointProfile(h, joint, role);
  if (!comb.ok) throw new Error(`finger fit test: ${comb.problem}`);
  // Along the edge is up the board, and into the wood is away from the joint.
  const joined = [comb.start, ...comb.parts.map((p) => p.b)].map((p) => ({
    x: at.x + (role === "fingers" ? w - p.y : p.y),
    y: at.y + p.x,
  }));
  const back = at.x + (role === "fingers" ? 0 : w);
  return [...joined, { x: back, y: at.y + h }, { x: back, y: at.y }];
}

/** `text` in the middle of a board's body, its foot towards the joint (`side` 1: to the right). */
function label(s: Sketch, key: string, text: string, middle: Pt, side: 1 | -1): Handle[] {
  const width = (text.length - 1) * DIGIT_PITCH + DIGIT_W;
  return [...text].map((ch, k) => {
    const pts = STROKES[Number(ch)].map(([u, v]) => {
      const along = k * DIGIT_PITCH + u * DIGIT_W - width / 2;
      const up = (v - 1) * (DIGIT_H / 2);
      return { x: middle.x - side * up, y: middle.y + side * along };
    });
    s.key(`${key}-digit-${k + 1}`);
    return s.polyline(pts, { closed: ch === "0" });
  });
}

export const fingerFitTest: Generator = {
  id: "finger-fit-test",
  name: "Finger Joint Fit Test",
  description:
    "Pairs of finger-jointed boards over a range of clearances, each marked with its own: the first pair that fits gives your Joint clearance.",
  build(s) {
    const inch = s.displayUnit === "in";
    const mark = inch ? 0.0254 : 0.01;
    const t = s.param("thickness", 6, { unit: "len", min: 1, label: "Material thickness" });
    const from = s.param("minClearance", inch ? 0.127 : 0.1, {
      unit: "len",
      min: 0,
      max: 5,
      label: "Smallest clearance",
    });
    const to = s.param("maxClearance", inch ? 0.762 : 0.6, {
      unit: "len",
      min: 0,
      max: 5,
      label: "Largest clearance",
    });
    const step = s.param("step", inch ? 0.127 : 0.1, { unit: "len", min: 0.01, max: 2, label: "Step between pairs" });

    const { marks, more } = clearanceMarks(from, to, step, mark);
    // Wider than the board is thick, or the comb is not told from a notched corner.
    const finger = Math.max(inch ? 12.7 : 12, 1.25 * t);
    const w = BODY + t;
    const h = 8 * finger;

    const boards: Handle[] = [];
    const digits: Handle[] = [];
    marks.forEach((m, i) => {
      const joint: FingerJointSettings = {
        fingerW: finger,
        gapW: finger,
        borderW: finger / 2,
        allowance: m * mark,
        depthA: t,
        depthB: t,
        depthFromSheet: false,
        fillet: "none",
        filletR: 0,
      };
      const x = i * (w + GAP);
      for (const [role, y, side] of [
        ["fingers", h + GAP, 1],
        ["slots", 0, -1],
      ] as const) {
        const key = `${role}-${i + 1}`;
        s.key(key);
        boards.push(s.polyline(board(role, { x, y }, w, h, joint), { closed: true }));
        const middle = { x: x + (side > 0 ? BODY / 2 : t + BODY / 2), y: y + h / 2 };
        digits.push(...label(s, key, String(m), middle, side));
      }
    });

    // One bit for it all: half the board, at most 6 mm, as the coupon chooses it.
    const bit = { toolDiameter: Math.min(6, t / 2), maxToolDiameter: finger - 0.01 };
    s.suggestOp({ name: "Fit test numbers — Engrave", kind: "engrave", targets: digits, depth: LABEL_DEPTH, ...bit });
    s.suggestOp({
      name: "Fit test boards — Profile (outside)",
      kind: "profile-outside",
      targets: boards,
      depth: "through",
      cornerStyle: "dogbone",
      ...bit,
    });

    const list = marks.join(", ");
    if (inch)
      s.note(`Each pair is marked with its clearance in thousandths of an inch: ${list}.`, {
        key: "fingerFitInch",
        params: { list },
      });
    else
      s.note(`Each pair is marked with its clearance in hundredths of a millimetre: ${list}.`, {
        key: "fingerFitMm",
        params: { list },
      });
    if (more)
      s.note(`The range has more steps than that. Only the first ${MAX_PAIRS} pairs are drawn: make the step larger.`, {
        key: "fingerFitCapped",
        params: { n: MAX_PAIRS },
      });
    s.note(
      "Cut it with the bit, pass depth and finishing pass you use for your joints. The first pair that goes together by hand has your Joint clearance. Set it in Project Settings.",
      { key: "fingerFitHowTo" },
    );
    return [...boards, ...digits];
  },
};
