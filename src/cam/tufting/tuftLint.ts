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
 *   - the gun never turns with the needle in, beyond what the machine allows
 *     (a gun that turns in place may turn any amount, standing still);
 *   - the gun is never sent to an angle it can't reach;
 *   - every stitch runs the way the gun is pointing;
 *   - no stitch lands outside the frame;
 *   - every arc is one the controller will draw: its end on its circle, in
 *     the XY plane, with I/J from its start (GRBL's error 33 otherwise).
 */

import { lexWords } from "../gcodeWords";
import type { LintFinding } from "../lint";
import { flipA, gunAlignedWith, plannerFrame, type TuftMachine } from "./tuftMachine";

export interface TuftLintContext {
  /** The frame (stock) in emitted coordinates. */
  bounds: { xMin: number; xMax: number; yMin: number; yMax: number };
  machine: TuftMachine;
}

/** Program coordinates are written to 0.001mm, so a smaller step is formatting, not motion. */
const EPS = 0.0005;

/**
 * How far a posted stitch can sit from where it was planned, mm: both ends
 * rounded to 0.001mm. Judged over a short stitch, that is an angle — a 3mm
 * stitch planned exactly at the edge of a stop's reach can read back 0.03°
 * past it — so the pre-flight allows it rather than report its own rounding.
 */
const ROUNDING = 0.0015;

/** The angle, degrees, that {@link ROUNDING} can turn a stitch this long by. */
const roundingSlack = (len: number): number => (Math.asin(Math.min(1, ROUNDING / len)) * 180) / Math.PI;

/**
 * Stitches shorter than this are not judged for direction, mm: rounded to
 * 0.001mm, a move this short no longer says which way it was going.
 */
const MIN_ALIGN_MOVE = 0.05;

/** Arcs are walked in chords this long, mm: fine enough to see a 0.1mm bulge cross the frame. */
const ARC_CHORD = 0.25;

interface Hit {
  count: number;
  line: number;
}

const r = (v: number): string => parseFloat(v.toFixed(2)).toString();

interface Vec {
  x: number;
  y: number;
}

/** The most chords an arc is walked in: a typo such as I5000 for I5 must not hang the export. */
const MAX_ARC_STEPS = 4096;

/**
 * Where GRBL puts an R-word arc's centre: on the side that makes the short arc
 * for a positive R and the long one for a negative R. Null when no circle of
 * that radius reaches both ends — the controller refuses the line.
 */
function centreFromR(x0: number, y0: number, x1: number, y1: number, rr: number, cw: boolean): Vec | null {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const d = Math.hypot(dx, dy);
  const h2 = 4 * rr * rr - dx * dx - dy * dy;
  if (d < EPS || h2 < 0) return null;
  let k = -Math.sqrt(h2) / d;
  if (!cw) k = -k;
  if (rr < 0) k = -k;
  return { x: x0 + 0.5 * (dx - dy * k), y: y0 + 0.5 * (dy + dx * k) };
}

/**
 * Does an I/J arc's end lie on the circle its start describes, as closely as
 * GRBL and grblHAL demand? They stop with error 33 otherwise — mid-program,
 * with the needle in the cloth.
 */
function endOnCircle(x0: number, y0: number, x1: number, y1: number, c: Vec): boolean {
  const r0 = Math.hypot(x0 - c.x, y0 - c.y);
  const dr = Math.abs(Math.hypot(x1 - c.x, y1 - c.y) - r0);
  return dr <= 0.005 || (dr <= 0.5 && dr <= 0.001 * r0);
}

/**
 * An arc as points along it, ending exactly at its end point, no further apart
 * than {@link ARC_CHORD} (or {@link MAX_ARC_STEPS} pieces, for a huge one).
 */
function arcPoints(x0: number, y0: number, x1: number, y1: number, c: Vec, cw: boolean): Vec[] {
  const rad = Math.hypot(x0 - c.x, y0 - c.y);
  const t0 = Math.atan2(y0 - c.y, x0 - c.x);
  let sweep = Math.atan2(y1 - c.y, x1 - c.x) - t0;
  if (cw) {
    while (sweep >= -1e-12) sweep -= 2 * Math.PI;
  } else {
    while (sweep <= 1e-12) sweep += 2 * Math.PI;
  }
  // Start and end at one point is a whole circle, which is how GRBL reads it.
  if (Math.hypot(x1 - x0, y1 - y0) < EPS) sweep = cw ? -2 * Math.PI : 2 * Math.PI;
  const steps = Math.min(MAX_ARC_STEPS, Math.max(2, Math.ceil((Math.abs(sweep) * rad) / ARC_CHORD)));
  // An end a hair off the circle (rounding allows up to 0.005mm) is reached
  // the way the controller reaches it, by easing the radius along the arc —
  // not by a kink in the last chord, which would read as a turn.
  const rEnd = Math.hypot(x1 - c.x, y1 - c.y);
  const pts: Vec[] = [{ x: x0, y: y0 }];
  for (let k = 1; k < steps; k++) {
    const t = t0 + (sweep * k) / steps;
    const rk = rad + ((rEnd - rad) * k) / steps;
    pts.push({ x: c.x + rk * Math.cos(t), y: c.y + rk * Math.sin(t) });
  }
  pts.push({ x: x1, y: y1 });
  return pts;
}

export function lintTuftProgram(gcode: string, ctx: TuftLintContext): LintFinding[] {
  // The rules are in the planner's frame, so an A word is read into it as it
  // comes off the page, and reported back in the machine's own numbers.
  const m = plannerFrame(ctx.machine);
  const fromWord = (v: number): number => (ctx.machine.aZeroLeft ? flipA(v) : v);
  // "In the cloth" is the work side of halfway between the two Z positions, so
  // it holds whichever way the machine's Z is signed.
  const mid = (m.workZ + m.clearZ) / 2;
  const side = Math.sign(m.workZ - m.clearZ) || -1;
  const inCloth = (z: number | null): boolean => z !== null && (z - mid) * side > 0;
  const reachable = (a: number): boolean =>
    m.turn === "free"
      ? a >= m.aMin - EPS && a <= m.aMax + EPS
      : m.stops.some((s) => Math.abs(s - a) <= EPS);
  const b = ctx.bounds;
  const offFrame = (p: Vec): boolean =>
    p.x < b.xMin - EPS || p.x > b.xMax + EPS || p.y < b.yMin - EPS || p.y > b.yMax + EPS;

  let motion: number | null = null;
  // The arc state a program can change: the plane (G17/G18/G19), and whether
  // I/J are offsets from the start (G91.1, the default) or absolute (G90.1).
  let plane = 17;
  let ijAbsolute = false;
  let x: number | null = null;
  let y: number | null = null;
  let z: number | null = null;
  let a: number | null = null;
  // Carried from move to move while the needle stays in, so a stitch broken
  // into many tiny moves is judged as the line it adds up to: the point the
  // direction was last measured from (dropped whenever the gun's angle
  // changes), and the highest Y reached since the needle went in.
  let alignFrom: Vec | null = null;
  let yTop = -Infinity;
  const hit = (h: Hit | null, line: number): Hit => (h ? { count: h.count + 1, line: h.line } : { count: 1, line });
  let rapidIn: Hit | null = null;
  let yDown: Hit | null = null;
  let turnIn: Hit | null = null;
  let badAngle: Hit | null = null;
  let badAngleValue = 0;
  let misaligned: Hit | null = null;
  let outside: Hit | null = null;
  let badArc: Hit | null = null;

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
    let namesXY = false;
    let ci: number | null = null;
    let cj: number | null = null;
    let cr: number | null = null;
    for (const w of words) {
      if (w.letter === "G") {
        if ([0, 1, 2, 3].includes(w.value)) motion = w.value;
        else if ([17, 18, 19].includes(w.value)) plane = w.value;
        else if (Math.abs(w.value - 90.1) < 1e-9) ijAbsolute = true;
        else if (Math.abs(w.value - 91.1) < 1e-9) ijAbsolute = false;
        continue;
      }
      if (w.letter === "X" || w.letter === "Y") namesXY = true;
      if (w.letter === "X") nx = w.value;
      else if (w.letter === "Y") ny = w.value;
      else if (w.letter === "Z") nz = w.value;
      else if (w.letter === "A") na = fromWord(w.value);
      else if (w.letter === "I") ci = w.value;
      else if (w.letter === "J") cj = w.value;
      else if (w.letter === "R") cr = w.value;
      else continue;
      moved = true;
    }
    if (!moved || motion === null) {
      x = nx;
      y = ny;
      z = nz;
      a = na;
      continue;
    }
    const isArc = motion === 2 || motion === 3;

    if (na !== null && na !== a && !reachable(na)) {
      if (!badAngle) badAngleValue = fromWord(na);
      badAngle = hit(badAngle, lineNo);
    }

    // An arc's centre as the controller will read it — or a reason it can't.
    let centre: Vec | null = null;
    if (isArc && nx !== null && ny !== null && x !== null && y !== null) {
      // No X or Y is no arc at all to GRBL (error 26), not a whole circle.
      if (plane !== 17 || ijAbsolute || !namesXY) {
        badArc = hit(badArc, lineNo);
      } else if (ci !== null || cj !== null) {
        centre = { x: x + (ci ?? 0), y: y + (cj ?? 0) };
        if (!endOnCircle(x, y, nx, ny, centre)) badArc = hit(badArc, lineNo);
      } else if (cr !== null) {
        centre = centreFromR(x, y, nx, ny, cr, motion === 2);
        if (!centre) badArc = hit(badArc, lineNo);
      } else {
        badArc = hit(badArc, lineNo);
      }
    }

    // The needle is in for any part of this move if it starts or ends in the
    // cloth — a move that travels while it comes out still drags.
    const engaged = inCloth(z) || inCloth(nz);
    // A first position the program never named is still a move: nothing says
    // the gun was standing there.
    const xyMoves =
      (nx !== null && (x === null || Math.abs(nx - x) > EPS)) ||
      (ny !== null && (y === null || Math.abs(ny - y) > EPS));
    const turned = na !== null && a !== null && Math.abs(na - a) > EPS;
    // A turn on the spot: A moves, nothing else does. A gun that turns in
    // place does that with the needle in, at whatever speed A rapids at. An
    // arc back to its own start is a whole circle, never a turn on the spot.
    const zMoves = nz !== null && z !== null && Math.abs(nz - z) > EPS;
    const pivot = m.pivotInCloth && turned && !xyMoves && !zMoves && !isArc;
    if (!engaged) {
      alignFrom = null;
      yTop = -Infinity;
    } else if (pivot || motion === 0 || (turned && m.turn !== "free")) {
      // A free gun turns as it stitches, so its tiny moves are gathered up
      // across the turn too — reset there, a gun that wobbles its A on every
      // 0.04mm step would never have its direction judged at all.
      alignFrom = null;
    }
    if (engaged && !pivot) {
      if (motion === 0 && (xyMoves || turned)) rapidIn = hit(rapidIn, lineNo);
      if (motion !== 0) {
        if (turned) {
          const allowed = m.turn === "free" ? Math.abs((na as number) - (a as number)) <= m.liftAngle + EPS : false;
          if (!allowed) turnIn = hit(turnIn, lineNo);
        }
        // Where the stitch goes, as straight pieces: the move itself, or an
        // arc walked in short chords so its bulge and its turning are seen.
        let path: Vec[] = [];
        if (nx !== null && ny !== null && x !== null && y !== null) {
          path = isArc && centre ? arcPoints(x, y, nx, ny, centre, motion === 2) : [{ x, y }, { x: nx, y: ny }];
        }
        let down = false;
        let off = false;
        // The end is checked even when the start isn't known: a custom block
        // can put the needle in before the program ever names a position.
        // Each axis on its own: X past the frame is outside whatever Y is.
        let out =
          (nx !== null && (nx < b.xMin - EPS || nx > b.xMax + EPS)) ||
          (ny !== null && (ny < b.yMin - EPS || ny > b.yMax + EPS));
        if (path.length > 0) {
          if (yTop === -Infinity) yTop = path[0].y;
          if (!alignFrom) alignFrom = path[0];
        }
        // Y never down. The posted ends are exact; the points between an arc's
        // ends are computed from a centre rounded like everything else, so they
        // get the rounding allowance — and must not crest above the arc's end,
        // which would be Y coming back down before it gets there.
        const last = path.length - 1;
        let crest = -Infinity;
        for (let k = 1; k < path.length; k++) {
          const p = path[k];
          if (k < last) {
            if (p.y < yTop - ROUNDING) down = true;
            crest = Math.max(crest, p.y);
          } else {
            if (p.y < yTop - EPS || crest > p.y + ROUNDING) down = true;
            yTop = Math.max(yTop, p.y);
          }
          // The gun holds `na` through this stitch (a free gun finishes turning
          // to it on the way), so that is the angle the stitch must run along.
          // Moves too short to say which way they go are gathered up until
          // they do — across lines as well as along an arc.
          const from = alignFrom as Vec;
          const dx = p.x - from.x;
          const dy = p.y - from.y;
          const len = Math.hypot(dx, dy);
          if (na !== null && len >= MIN_ALIGN_MOVE) {
            if (!gunAlignedWith(m, na, dx, dy, roundingSlack(len))) off = true;
            alignFrom = p;
          }
          if (offFrame(p)) out = true;
        }
        if (m.yUpOnly && down) yDown = hit(yDown, lineNo);
        if (off) misaligned = hit(misaligned, lineNo);
        if (out) outside = hit(outside, lineNo);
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
      // Four English shapes, one per kind of gun and whether it turns in
      // place; the localized templates are keyed per shape.
      i18nKey:
        m.turn === "free"
          ? m.pivotInCloth
            ? "tuft-turn-in-cloth-free-pivot"
            : "tuft-turn-in-cloth-free"
          : m.pivotInCloth
            ? "tuft-turn-in-cloth-stops-pivot"
            : "tuft-turn-in-cloth-stops",
      severity: "error",
      line: turnIn.line,
      message:
        `${turnIn.count} move${s(turnIn.count)} turn${turnIn.count > 1 ? "" : "s"} the gun with the needle in the cloth (first at line ${turnIn.line}). ` +
        (m.turn === "free"
          ? m.pivotInCloth
            ? `This gun stops to turn more than ${r(m.liftAngle)} degrees.`
            : `This gun lifts to turn more than ${r(m.liftAngle)} degrees.`
          : m.pivotInCloth
            ? `This gun only turns standing still.`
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
  if (badArc)
    out.push({
      code: "tuft-arc-unreadable",
      severity: "error",
      line: badArc.line,
      message:
        `${badArc.count} arc move${s(badArc.count)} the controller can't draw as written (first at line ${badArc.line}). ` +
        `An arc has to end on its own circle, in the XY plane (G17), with I and J measured from its start.`,
      params: { count: badArc.count, line: badArc.line },
    });
  if (outside) {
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
