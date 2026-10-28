/**
 * Pre-flight for a tufting program: read the G-code back and check the machine's
 * rules held, independently of the planner that was supposed to keep them.
 *
 * The planner (tuftPlan.ts) is written to keep every rule, and its tests drive
 * it. This reads what was actually POSTED — the custom start/end blocks a person
 * typed are in it too — and is the one place a broken promise would show before
 * the needle is in the cloth. Each check is a rule from tuftMachine.ts:
 *
 *   - the needle is never in the cloth during a rapid;
 *   - Y never goes down with the needle in, when the machine says so;
 *   - the gun never turns with the needle in, beyond what the machine allows;
 *   - the gun is never sent to an angle it can't reach;
 *   - every stitch runs the way the gun is pointing;
 *   - no stitch lands outside the frame.
 */

import { lexWords } from "../gcodeWords";
import type { LintFinding } from "../lint";
import { gunAlignedWith, type TuftMachine } from "./tuftMachine";

export interface TuftLintContext {
  /** The frame (stock) in emitted coordinates. */
  bounds: { xMin: number; xMax: number; yMin: number; yMax: number };
  machine: TuftMachine;
}

/** Program coordinates are written to 0.001mm, so a smaller step is formatting, not motion. */
const EPS = 0.0005;

/**
 * Stitches shorter than this are not judged for direction, mm: rounded to
 * 0.001mm, a move this short no longer says which way it was going.
 */
const MIN_ALIGN_MOVE = 0.05;

interface Hit {
  count: number;
  line: number;
}

const r = (v: number): string => parseFloat(v.toFixed(2)).toString();

export function lintTuftProgram(gcode: string, ctx: TuftLintContext): LintFinding[] {
  const m = ctx.machine;
  // "In the cloth" is the work side of halfway between the two Z positions, so
  // it holds whichever way the machine's Z is signed.
  const mid = (m.workZ + m.clearZ) / 2;
  const side = Math.sign(m.workZ - m.clearZ) || -1;
  const inCloth = (z: number | null): boolean => z !== null && (z - mid) * side > 0;
  const reachable = (a: number): boolean =>
    m.turn === "free"
      ? a >= m.aMin - EPS && a <= m.aMax + EPS
      : m.stops.some((s) => Math.abs(s - a) <= EPS);

  let motion: number | null = null;
  let x: number | null = null;
  let y: number | null = null;
  let z: number | null = null;
  let a: number | null = null;
  const hit = (h: Hit | null, line: number): Hit => (h ? { count: h.count + 1, line: h.line } : { count: 1, line });
  let rapidIn: Hit | null = null;
  let yDown: Hit | null = null;
  let turnIn: Hit | null = null;
  let badAngle: Hit | null = null;
  let badAngleValue = 0;
  let misaligned: Hit | null = null;
  let outside: Hit | null = null;

  const lines = gcode.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const words = lexWords(lines[i]);
    if (words.length === 0) continue;
    const lineNo = i + 1;
    let nx: number | null = x;
    let ny: number | null = y;
    let nz: number | null = z;
    let na: number | null = a;
    let moved = false;
    for (const w of words) {
      if (w.letter === "G" && [0, 1, 2, 3].includes(w.value)) motion = w.value;
      else if (w.letter === "X") nx = w.value;
      else if (w.letter === "Y") ny = w.value;
      else if (w.letter === "Z") nz = w.value;
      else if (w.letter === "A") na = w.value;
      else continue;
      if (w.letter !== "G") moved = true;
    }
    if (!moved || motion === null) {
      x = nx;
      y = ny;
      z = nz;
      a = na;
      continue;
    }

    if (na !== null && na !== a && !reachable(na)) {
      if (!badAngle) badAngleValue = na;
      badAngle = hit(badAngle, lineNo);
    }
    // The needle is in for any part of this move if it starts or ends in the
    // cloth — a move that travels while it comes out still drags.
    const engaged = inCloth(z) || inCloth(nz);
    const xyMoves =
      (nx !== null && x !== null && Math.abs(nx - x) > EPS) ||
      (ny !== null && y !== null && Math.abs(ny - y) > EPS);
    const turned = na !== null && a !== null && Math.abs(na - a) > EPS;
    if (engaged) {
      if (motion === 0 && (xyMoves || turned)) rapidIn = hit(rapidIn, lineNo);
      if (motion !== 0) {
        if (m.yUpOnly && ny !== null && y !== null && ny < y - EPS) yDown = hit(yDown, lineNo);
        if (turned) {
          const allowed = m.turn === "free" ? Math.abs((na as number) - (a as number)) <= m.liftAngle + EPS : false;
          if (!allowed) turnIn = hit(turnIn, lineNo);
        }
        // The gun holds `na` through this stitch (a free gun finishes turning
        // to it on the way), so that is the angle the stitch must run along.
        if (motion === 1 && na !== null && nx !== null && ny !== null && x !== null && y !== null) {
          const dx = nx - x;
          const dy = ny - y;
          if (Math.hypot(dx, dy) >= MIN_ALIGN_MOVE && !gunAlignedWith(m, na, dx, dy))
            misaligned = hit(misaligned, lineNo);
        }
        const b = ctx.bounds;
        if (
          nx !== null &&
          ny !== null &&
          (nx < b.xMin - EPS || nx > b.xMax + EPS || ny < b.yMin - EPS || ny > b.yMax + EPS)
        )
          outside = hit(outside, lineNo);
      }
    }
    x = nx;
    y = ny;
    z = nz;
    a = na;
  }

  const out: LintFinding[] = [];
  const s = (n: number): string => (n > 1 ? "s" : "");
  if (rapidIn)
    out.push({
      code: "tuft-rapid-in-cloth",
      severity: "error",
      line: rapidIn.line,
      message:
        `${rapidIn.count} rapid move${s(rapidIn.count)} with the needle in the cloth (first at line ${rapidIn.line}). ` +
        `The gun would drag through the cloth at full speed — the needle has to come out first.`,
      params: { count: rapidIn.count, line: rapidIn.line },
    });
  if (yDown)
    out.push({
      code: "tuft-y-down",
      severity: "error",
      line: yDown.line,
      message:
        `${yDown.count} stitch${yDown.count > 1 ? "es" : ""} move${yDown.count > 1 ? "" : "s"} down with the needle in ` +
        `(first at line ${yDown.line}), but this machine's Y may only go up while stitching.`,
      params: { count: yDown.count, line: yDown.line },
    });
  if (turnIn)
    out.push({
      code: "tuft-turn-in-cloth",
      // Two English shapes, one per kind of gun; the localized templates are
      // keyed per shape.
      i18nKey: m.turn === "free" ? "tuft-turn-in-cloth-free" : "tuft-turn-in-cloth-stops",
      severity: "error",
      line: turnIn.line,
      message:
        `${turnIn.count} move${s(turnIn.count)} turn${turnIn.count > 1 ? "" : "s"} the gun with the needle in the cloth (first at line ${turnIn.line}). ` +
        (m.turn === "free"
          ? `This gun lifts to turn more than ${r(m.liftAngle)} degrees.`
          : `This gun only turns with the needle out.`),
      params: { count: turnIn.count, line: turnIn.line, lift: r(m.liftAngle) },
    });
  if (badAngle)
    out.push({
      code: "tuft-angle-unreachable",
      severity: "error",
      line: badAngle.line,
      message:
        `${badAngle.count} move${s(badAngle.count)} turn${badAngle.count > 1 ? "" : "s"} the gun to an angle it can't reach ` +
        `(first at line ${badAngle.line}: A${r(badAngleValue)}). Check the gun angles in Machine Settings.`,
      params: { count: badAngle.count, line: badAngle.line, a: r(badAngleValue) },
    });
  if (misaligned)
    out.push({
      code: "tuft-gun-misaligned",
      severity: "error",
      line: misaligned.line,
      message:
        `${misaligned.count} stitch${misaligned.count > 1 ? "es" : ""} run${misaligned.count > 1 ? "" : "s"} a different way ` +
        `from where the gun is pointing (first at line ${misaligned.line}). The gun has to face the way it travels.`,
      params: { count: misaligned.count, line: misaligned.line },
    });
  if (outside) {
    const b = ctx.bounds;
    out.push({
      code: "tuft-outside-frame",
      severity: "error",
      line: outside.line,
      message:
        `${outside.count} stitch${outside.count > 1 ? "es land" : " lands"} outside the frame ` +
        `(${r(b.xMin)}…${r(b.xMax)} × ${r(b.yMin)}…${r(b.yMax)} mm; first at line ${outside.line}). ` +
        `Move the design inside the frame, or make the frame larger in Project Settings.`,
      params: {
        count: outside.count,
        line: outside.line,
        xMin: r(b.xMin),
        xMax: r(b.xMax),
        yMin: r(b.yMin),
        yMax: r(b.yMax),
      },
    });
  }
  return out;
}
