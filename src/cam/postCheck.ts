/**
 * The post check: a plugin post's program, held against the GRBL program it was
 * translated from, before it can reach a machine.
 *
 * A post plugin (cam/postprocessors/dialect.ts) prints the GRBL program again in
 * its own dialect, and may bring hooks that print moves themselves. Nothing about
 * that is trusted. This parses both programs with one modal-aware reader and walks
 * them in lock-step: the same moves, in the same order, in the same mode, to the
 * same coordinates and arc centres, at the same feed, with the same spindle,
 * coolant and tool in force at each one. It also requires the spindle to stop and
 * the program to end, plain ASCII, no word a post may not add, and that the
 * preview's own reader (cam/gcodePath.ts) draws the two programs the same.
 *
 * Findings are pre-flight ERRORS, shown with the rest and, by the owner's decision
 * (2026-12-19), with the usual "Export anyway". Each rule has a test that breaks it
 * on purpose (test/postCheck.test.ts).
 */

import { parseGcodePath } from "./gcodePath";
import { lexWords } from "./gcodeWords";
import type { LintFinding } from "./lint";
import { gNumber, POST_ALLOWED_G, POST_ALLOWED_M, PRINTABLE_ASCII } from "./postprocessors/dialect";

/** Two numbers are one when they print the same to 6 places: a post may write more digits, never different ones. */
const TOL = 1e-6;
const same = (a: number | undefined, b: number | undefined) =>
  a === undefined || b === undefined ? a === b : Math.abs(a - b) <= TOL;

interface State {
  line: number;
  g: 0 | 1 | 2 | 3;
  x: number;
  y: number;
  z: number;
  i?: number;
  j?: number;
  f: number;
  s: number;
  spindle: boolean;
  coolant: "off" | "mist" | "flood";
  tool: number | null;
}

interface Read {
  moves: State[];
  /** Line of the first M30/M2, or null. */
  endLine: number | null;
  /** First line after the end that carries a word. */
  afterEnd: number | null;
  /** The spindle was off when the program ended. */
  stoppedAtEnd: boolean;
  /** Every word in the program, as `G17`, `M6`, `T` (letters other than G/M are listed bare). */
  words: Set<string>;
}

function read(gcode: string): Read {
  const out: Read = { moves: [], endLine: null, afterEnd: null, stoppedAtEnd: false, words: new Set() };
  let g: 0 | 1 | 2 | 3 | null = null;
  let x = 0,
    y = 0,
    z = 0,
    f = 0,
    s = 0;
  let spindle = false;
  let coolant: State["coolant"] = "off";
  let tool: number | null = null;
  const lines = gcode.split(/\r?\n/);
  for (let n = 0; n < lines.length; n++) {
    const words = lexWords(lines[n]);
    if (words.length === 0) continue;
    if (out.endLine !== null) {
      out.afterEnd ??= n + 1;
      continue;
    }
    let i: number | undefined;
    let j: number | undefined;
    let coord = false;
    let ended = false;
    for (const w of words) {
      out.words.add(w.letter === "G" || w.letter === "M" ? `${w.letter}${gNumber(w.value)}` : w.letter);
      switch (w.letter) {
        case "G":
          if ([0, 1, 2, 3].includes(w.value)) g = w.value as 0 | 1 | 2 | 3;
          break;
        case "M":
          if (w.value === 3 || w.value === 4) spindle = true;
          else if (w.value === 5) spindle = false;
          else if (w.value === 7) coolant = "mist";
          else if (w.value === 8) coolant = "flood";
          else if (w.value === 9) coolant = "off";
          else if (w.value === 30 || w.value === 2) ended = true;
          break;
        case "T":
          tool = w.value;
          break;
        case "S":
          s = w.value;
          break;
        case "F":
          f = w.value;
          break;
        case "X":
          x = w.value;
          coord = true;
          break;
        case "Y":
          y = w.value;
          coord = true;
          break;
        case "Z":
          z = w.value;
          coord = true;
          break;
        case "I":
          i = w.value;
          break;
        case "J":
          j = w.value;
          break;
      }
    }
    if (coord && g !== null) {
      const m: State = { line: n + 1, g, x, y, z, f, s, spindle, coolant, tool };
      if (g === 2 || g === 3) {
        m.i = i ?? 0;
        m.j = j ?? 0;
      }
      out.moves.push(m);
    }
    if (ended) {
      out.endLine = n + 1;
      out.stoppedAtEnd = !spindle;
    }
  }
  return out;
}

const fmt = (v: number | null | undefined) =>
  v === null || v === undefined ? "none" : String(Math.round(v * 1e6) / 1e6);

/** What differs between two moves, in words, or null when they are one move. */
function difference(a: State, b: State): { what: string; grbl: string; post: string } | null {
  if (a.g !== b.g) return { what: "motion", grbl: `G${a.g}`, post: `G${b.g}` };
  for (const k of ["x", "y", "z", "i", "j"] as const) {
    if (!same(a[k], b[k])) return { what: k.toUpperCase(), grbl: fmt(a[k]), post: fmt(b[k]) };
  }
  if (!same(a.f, b.f)) return { what: "feed", grbl: fmt(a.f), post: fmt(b.f) };
  if (a.spindle !== b.spindle) return { what: "spindle", grbl: a.spindle ? "on" : "off", post: b.spindle ? "on" : "off" };
  if (a.spindle && !same(a.s, b.s)) return { what: "spindle speed", grbl: fmt(a.s), post: fmt(b.s) };
  if (a.coolant !== b.coolant) return { what: "coolant", grbl: a.coolant, post: b.coolant };
  if (a.tool !== b.tool) return { what: "tool", grbl: fmt(a.tool), post: fmt(b.tool) };
  return null;
}

const finding = (
  code: string,
  message: string,
  params: Record<string, string | number>,
  line?: number,
): LintFinding => ({ code, severity: "error", message, params, ...(line ? { line } : {}) });

/** Words any program here may carry: motion, and the axis and value letters of a mill program. */
const MOTION_WORDS = new Set(["G0", "G1", "G2", "G3", "X", "Y", "Z", "I", "J", "F", "S", "T", "P", "N"]);

/**
 * Check `posted` (a plugin post's program) against `grbl` (the program it was
 * translated from). `post` names the post in every message.
 */
export function checkPostedProgram(grbl: string, posted: string, post: string): LintFinding[] {
  const findings: LintFinding[] = [];
  const ref = read(grbl);
  const got = read(posted);

  // Non-ASCII: a controller reads bytes, and a byte above 127 is a guess.
  const lines = posted.split(/\r?\n/);
  const bad = lines.findIndex((l) => !PRINTABLE_ASCII.test(l.replace(/\t/g, " ")));
  if (bad >= 0) {
    findings.push(
      finding(
        "post-not-ascii",
        `The post "${post}" wrote a character that is not plain ASCII on line ${bad + 1}. Many controllers stop at it or read it as something else.`,
        { post, line: bad + 1 },
        bad + 1,
      ),
    );
  }

  // Moves, lock-step.
  const n = Math.min(ref.moves.length, got.moves.length);
  let first: { at: number; d: { what: string; grbl: string; post: string } } | null = null;
  let differing = 0;
  for (let k = 0; k < n; k++) {
    const d = difference(ref.moves[k], got.moves[k]);
    if (!d) continue;
    differing++;
    first ??= { at: k, d };
  }
  if (first) {
    const line = got.moves[first.at].line;
    findings.push(
      finding(
        "post-move-differs",
        `The post "${post}" changed the toolpath: on line ${line}, move ${first.at + 1} has ${first.d.what} ${first.d.post} where the GRBL program has ${first.d.grbl}` +
          (differing > 1 ? `, and ${differing - 1} more ${differing - 1 === 1 ? "move differs" : "moves differ"}` : "") +
          ". The machine would not cut what the preview shows.",
        { post, line, move: first.at + 1, what: first.d.what, grbl: first.d.grbl, got: first.d.post, more: differing - 1 },
        line,
      ),
    );
  }
  if (ref.moves.length !== got.moves.length) {
    const missing = ref.moves.length > got.moves.length;
    const at = missing ? got.moves.length : ref.moves.length;
    const line = missing ? (got.moves[at - 1]?.line ?? 1) : got.moves[at].line;
    findings.push(
      finding(
        missing ? "post-moves-missing" : "post-moves-added",
        missing
          ? `The post "${post}" left out ${ref.moves.length - got.moves.length} of the GRBL program's ${ref.moves.length} moves, from move ${at + 1} on. The machine would not cut what the preview shows.`
          : `The post "${post}" added ${got.moves.length - ref.moves.length} moves the GRBL program does not have, the first on line ${line}. The machine would not cut what the preview shows.`,
        { post, line, n: Math.abs(ref.moves.length - got.moves.length), total: ref.moves.length, move: at + 1 },
        line,
      ),
    );
  }

  // The end.
  if (got.endLine === null) {
    findings.push(
      finding(
        "post-no-program-end",
        `The post "${post}" never ends the program (M30 or M2). Some controllers then wait, or run on with the spindle in whatever state it was left.`,
        { post },
      ),
    );
  } else {
    if (!got.stoppedAtEnd) {
      findings.push(
        finding(
          "post-no-spindle-stop",
          `The post "${post}" ends the program with the spindle still on: there is no M5 before line ${got.endLine}.`,
          { post, line: got.endLine },
          got.endLine,
        ),
      );
    }
    if (got.afterEnd !== null) {
      findings.push(
        finding(
          "post-after-end",
          `The post "${post}" writes commands after the program ends (line ${got.afterEnd}). A controller never runs them, or runs them as a second program.`,
          { post, line: got.afterEnd },
          got.afterEnd,
        ),
      );
    }
  }

  // Words a post may not add.
  const allowed = new Set([
    ...MOTION_WORDS,
    ...POST_ALLOWED_G.map((g) => `G${g}`),
    ...POST_ALLOWED_M.map((m) => `M${m}`),
  ]);
  const foreign = [...got.words].filter((w) => !allowed.has(w) && !ref.words.has(w));
  if (foreign.length > 0) {
    const word = foreign[0];
    const line = lines.findIndex((l) =>
      lexWords(l).some((w) => (w.letter === "G" || w.letter === "M" ? `${w.letter}${gNumber(w.value)}` : w.letter) === word),
    );
    findings.push(
      finding(
        "post-unknown-word",
        `The post "${post}" adds ${foreign.join(", ")}, which the GRBL program does not use and a post may not add (first on line ${line + 1}). It may move the machine or change what the numbers mean.`,
        { post, words: foreign.join(", "), line: line + 1 },
        line + 1,
      ),
    );
  }

  // The preview: its own reader must draw the posted program as it draws GRBL's.
  // Only worth asking when the moves agree; otherwise that finding already says it.
  if (!first && ref.moves.length === got.moves.length) {
    const a = parseGcodePath(grbl).segments;
    const b = parseGcodePath(posted).segments;
    const segSame = (k: number) =>
      a[k].rapid === b[k].rapid &&
      !!a[k].plunge === !!b[k].plunge &&
      a[k].pts.length === b[k].pts.length &&
      a[k].pts.every((p, q) => same(p.x, b[k].pts[q].x) && same(p.y, b[k].pts[q].y));
    let k = 0;
    while (k < Math.min(a.length, b.length) && segSame(k)) k++;
    if (k < a.length || k < b.length) {
      findings.push(
        finding(
          "post-preview-differs",
          `The preview reads the post "${post}"'s program differently from the GRBL one (from drawn segment ${k + 1}), so the picture would not show what this file does.`,
          { post, segment: k + 1 },
        ),
      );
    }
  }
  return findings;
}
