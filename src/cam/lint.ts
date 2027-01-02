/**
 * Apollo — a pre-flight linter for generated G-code.
 *
 * The generator is trusted, but the *settings* that feed it aren't: a stray
 * plunge rate, a cut that wanders off the stock, a multi-tool job with the
 * manual-change pause left commented out. These are cheap predicates over the
 * motion the program actually commands, and catching them before the file
 * reaches the machine is the difference between a scrapped part (or a snapped
 * cutter) and a caught mistake.
 *
 * The linter parses the emitted text back into position-resolved moves — its own
 * modal-aware pass, NOT {@link ../cam/gcodeMotion}'s tiling parser, because that
 * one treats every commented line as opaque (for byte-preservation) and the
 * generator attaches comments to real moves (`G0 X.. Y.. ; park for tool
 * change`). We must track position *through* those, or a park/return move that
 * wanders off the stock would slip past the bounds check.
 *
 * Everything the checks need is expressed in the SAME emitted coordinates the
 * G-code uses (post origin/offset), assembled by {@link buildLintContext} from
 * the document, so the checks themselves are pure geometry over the move stream
 * and unit-testable with hand-built contexts.
 */

import { featureProblems, outgrownLayouts } from "../generators/index";
import type { PartProblem } from "../generators/sketch";
import type { CADDocument } from "../model/document";
import { runsThrough } from "../core/polygon";
import { drillPastDepth } from "./drillTip";
import { nameInProgram } from "./postprocessors/base";
import { headOf, resolveOrigin, stockBox, stockFootprint, isLaser } from "../model/document";
import { type Bounds, CircleEntity, type Entity, RasterImageEntity } from "../model/entities";
import {
  type CAMOperation,
  cutterKey,
  OP_HONOURS_START_DEPTH,
  opTargetEntityIds,
  isKnownOpType,
  resolveOpTool,
  seversOutline,
  startDepthOf,
} from "./types";
import { expandOpPatternTargets } from "./patternExpand";
import { fixtureHits, LIFT_MARGIN } from "./fixtureLift";
import type { MachineMotion } from "./timeEstimate";
import { SPOILBOARD_NO_BED_NOTE, STOCK_EDGE_NOTHING_NOTE } from "./gcode";
import { regionFacePasses, regionFaceSpan } from "./facing";
import { finishAllowance } from "./finishAllowance";
import { deepestPublishedCut, MATERIAL_NAME_EN, publishedCutFor } from "./materials";
import { circumference, defaultRotarySettings, wrapAngleDeg } from "./klein";
import { emittedFixtures, type Fixture } from "./fixtures";
import { lexWords } from "./gcodeWords";
import { blockHeader, EPS, farPoints, type Move, parseMoves } from "./moveStream";
import { isHalftone } from "./halftone";
import { inlayFitForOp } from "./inlay";
import { FINISH_STEPOVER_FRACTION, cuspReadout } from "./scallop";
import { hiddenOpEntityIds, isMachinable } from "./machinable";
import { reliefBoundaryLoops } from "./reliefBoundary";
import { reliefImageIds, sharedReliefImageIds } from "./reliefOps";
import { reliefFinishRemaining } from "./rest";
import { ringGap } from "./ringGap";
import { DEFAULT_STANDING_TAB, standingTabWidth, tabsStayOn, tabWidthFor } from "./tabs";
import { checkMachinability, nominalSets } from "./machinability";
import { collectClosedLoops, nearlyClosedOutlines, pointInPolygon } from "./loops";
import { intersectPolygonSets, offsetPolygons, signedArea, subtractPolygonSets } from "./offset";
import type { Vec2 } from "../core/vec2";
import { type OpFloor, opStockFloors } from "./stockRasterizer";
import { checkThreads } from "./threadLint";
import { holeDepth } from "./threadOp";
import { lintTuftProgram } from "./tufting/tuftLint";
import { checkPostedProgram } from "./postCheck";
import { sanitizeTuftMachine, type TuftMachine } from "./tufting/tuftMachine";

export type LintSeverity = "error" | "warning";

export interface LintFinding {
  /** Stable machine-readable slug (for analytics / tests). */
  code: string;
  severity: LintSeverity;
  /**
   * Complete, human-readable sentence — shown as-is in the pre-flight dialog,
   * and always what the CLI, MCP server and G-code worker print: this module is
   * headless (`test/i18n.test.ts`'s "headless code stays English" pins it), so
   * it cannot look up a translation itself. `src/ui/lintMessages.ts` is where a
   * GUI surface re-renders this finding in the reader's language, from `params`
   * (and `i18nKey`) below — falling back to this string when it can't.
   */
  message: string;
  /**
   * Values to fill the localized template named by `i18nKey` (or `code`, when
   * `i18nKey` is absent). A `count` entry also selects the template's plural
   * form. Absent entirely on findings the localizer doesn't cover yet — it then
   * falls back to `message` silently, the same as a missing dictionary key.
   */
  params?: Record<string, string | number>;
  /**
   * Overrides `code` as the localization lookup key, for a code whose English
   * is not one sentence but several — built from an if/else in the check, not a
   * count — so each shape needs its own template. Absent means "use `code`".
   */
  i18nKey?: string;
  /**
   * A finding whose English aggregates a variable-length list of independent
   * sub-problems (e.g. relief-pass-mismatch's per-pair mismatches) rather than
   * a fixed sentence — so no single template could name them. Each item is
   * localized on its own, from `lintFindings._items.<key>`, and the results
   * are joined with "; " into the main template's `{problems}` placeholder.
   * `message` still carries the whole pre-joined English for the headless path.
   */
  items?: { key: string; params?: Record<string, string | number>; count?: number }[];
  /**
   * Same idea as {@link items}, for a finding whose English wraps the list in
   * an optional parenthetical — `… uncut (2 boundaries entirely unreachable)`
   * — rather than folding it into the sentence itself. Localized, comma-joined
   * and wrapped as " (…)" (or "" when empty) into the main template's `{extra}`
   * placeholder.
   */
  extraItems?: { key: string; params?: Record<string, string | number>; count?: number }[];
  /** 1-based source line of the first offending move, when applicable. */
  line?: number;
  /** Geometry involved in the finding, for canvas highlight while the
   *  pre-flight dialog is up; absent when not applicable (move-stream checks). */
  entityIds?: string[];
  /**
   * The operation the finding belongs to, for surfaces that show findings
   * beside a specific op (op dialog, op list, 3-D preview) rather than as one
   * flat pre-flight list. Absent on move-stream checks, which see the posted
   * program and not the ops that produced it.
   */
  opId?: string;
  /**
   * A change to the document that makes the finding go away, which a GUI can offer
   * as one click (`src/cam/lintFix.ts` applies it). Data, not a function: a finding
   * is also printed by the CLI and returned by the MCP server. Present only when
   * the change is the right one for the case: a finding with no fix is one where
   * what to do is the owner's call.
   */
  fix?: LintFix;
}

/**
 * A fix a finding offers:
 *
 * `drill-to-profile-inside`: move circles bigger than a Drill toolpath's end mill
 * out of it and into a new Profile (inside) toolpath with the same tool, which
 * cuts each hole to the size drawn. `entityIds` are the circles to move, `opId`
 * the drill they leave.
 *
 * `drill-tip-through`: send the drill's point through the bottom, so a hole drilled
 * through the stock is its full width at the underside.
 */
export type LintFix =
  | { kind: "drill-to-profile-inside"; opId: string; entityIds: string[] }
  | { kind: "drill-tip-through"; opId: string };

export interface LintContext {
  /** Stock/work envelope in emitted (post-origin) XY coordinates. */
  bounds: { xMin: number; xMax: number; yMin: number; yMax: number };
  /** Emitted Z of the stock top (Z the tool reaches the surface at). */
  zTop: number;
  /** Emitted Z of the stock bottom (below this cuts into the spoilboard). */
  zBottom: number;
  /** Workholding keep-outs in emitted (post-origin) coords; empty when none. */
  fixtures?: Fixture[];
  /**
   * Machine travel envelope (mm), or absent when the user hasn't configured one
   * — absent is the default and simply skips the fit check.
   */
  bed?: { width: number; height: number } | null;
  /**
   * The highest retract (mm above the stock top) the owner allows the generator to
   * raise a toolpath to over a clamp, or absent when they have not set one. Only
   * read to make the fixture finding say WHY the lift did not clear it — the lift
   * itself happens in the generator.
   */
  clampCeiling?: number | null;
  /**
   * How far (mm) each toolpath's tool CENTRE may run past the stock edge before the
   * fit check calls it off the stock, keyed by toolpath name (the `Move.op` the
   * program's block headers give). Absent, or no entry for a move, means none.
   * See {@link edgeAllowances}.
   */
  edgeAllowance?: ReadonlyMap<string, number>;
  /**
   * How far (mm) below its own depth each toolpath sends a drill's point because it was
   * asked to, keyed like `edgeAllowance`. That much is not "too deep". The pin holes of a
   * two-sided job are in here too (cam/flipLint.ts).
   */
  pointAllowance?: ReadonlyMap<string, number>;
  /**
   * The whole job, when `doc` holds only one side of it: a tool number that means one
   * cutter on this side and another on the other is still a mistake.
   */
  job?: CADDocument;
  /**
   * The program's tool-change setting is the app's default, not something the owner
   * chose (they have never saved Machine Settings). Read only by
   * {@link checkAssumedToolChanger}; absent means "don't say anything".
   */
  toolChangerAssumed?: boolean;
  /**
   * How fast the owner says the machine can move (Machine Settings), or absent when
   * they have not said: then no feed is called too fast for it.
   */
  motion?: MachineMotion | null;
  machineKind: "mill" | "laser" | "tufting";
  /**
   * Tufting only: the machine the program was posted for — its Z positions,
   * gun angles and whether Y may go down. Absent on a tufting context means the
   * defaults, the same machine the generator assumes when it is given none.
   */
  tufting?: TuftMachine;
  /**
   * The program was written by a plugin post (cam/postprocessors/dialect.ts):
   * the GRBL program it was translated from, and the post's name. The post check
   * (cam/postCheck.ts) then holds it to that program move by move.
   */
  postReference?: PostReference;
  /**
   * Source document, for document-level checks that reason about geometry and
   * operations rather than the move stream (machinability). Optional so
   * hand-built test contexts simply skip those checks. On multi-program jobs
   * (flip sides) the doc-level findings repeat per program — accepted for now
   * (aiCheck dedupes); the once-only home would be postPrograms.
   */
  doc?: CADDocument;
}

// The tolerance lives in moveStream.ts (the clamp-clearance lift needs the very
// same one) and is re-exported here, where {@link ../ui/camBar/dialog/sections/cutSection}
// and others have always imported it from.
export { EPS };

/** How far past the stock bottom a cut may reach before it's worth a warning. A
 *  deliberate through-cut kisses the spoilboard by a fraction of a mm; only a
 *  gross overshoot (wrong depth / units) clears this. */
const OVERCUT_TOLERANCE = 1.0;

/** Round for display without trailing-zero noise. */
function r(v: number): string {
  return parseFloat(v.toFixed(2)).toString();
}

/**
 * ", in toolpath "<name>"" when the move is known to belong to a named toolpath,
 * "" otherwise. Localized by lintMessages' `opPhrase`, from the same `opName` param.
 */
function inToolpath(op: string | undefined): string {
  return op ? `, in toolpath "${op}"` : "";
}

// --- individual checks -------------------------------------------------------

/** ERROR: a rapid (G0) that travels in X or Y while the tool is below the stock
 *  top — the tool ploughs sideways through material (also the tell-tale of a
 *  missing retract / unsafe safe-Z between moves). */
function checkRapidThroughStock(moves: Move[], ctx: LintContext): LintFinding | null {
  let first: Move | null = null,
    count = 0;
  for (const m of moves) {
    if (m.machineFrame) continue; // machine-frame Z says nothing about the stock top
    if (m.motion !== 0) continue;
    if (!m.hasX && !m.hasY) continue; // a pure Z retract is fine
    if (Math.min(m.pz, m.z) < ctx.zTop - EPS) {
      // below the surface during a rapid
      count++;
      if (!first) first = m;
    }
  }
  if (!first) return null;
  return {
    code: "rapid-through-stock",
    severity: "error",
    line: first.line,
    message:
      `${count} rapid move${count > 1 ? "s" : ""} travel sideways below the stock top ` +
      `(first at line ${first.line}${inToolpath(first.op)}, Z${r(Math.min(first.pz, first.z))}). ` +
      `The tool would plough through material at rapid speed — a retract to safe Z is missing.`,
    params: {
      count,
      line: first.line,
      z: r(Math.min(first.pz, first.z)),
      ...(first.op ? { opName: first.op } : {}),
    },
  };
}

/**
 * How far each toolpath's tool centre may legitimately run past the stock edge.
 *
 * The fit check reads the posted program, which carries the tool CENTRE. The
 * everyday "board already cut to width, origin on its corner, part at X0" job
 * profiles outside a part flush with the stock edge: the centre runs a radius
 * past the edge with the cutting edge exactly on it, and a lead-in starts further
 * out, in air. Judged with no allowance, that correct program was an ERROR, "N
 * moves travel outside the stock". Fusion and Vectric do not object to it.
 *
 * So the allowance is the cutter radius plus the reach of that toolpath's leads.
 * A lead is posted `length` back along the path and `length` out to the side
 * (cam/offset.ts `leadInGeo`), so along one axis it reaches at most √2·length.
 * A part that genuinely hangs off the board still trips the check: its cut runs
 * the overhang PLUS the radius past the edge.
 *
 * A slot drawn right across the board and out past both edges (a T-track's, so
 * its ends come out square) is cut that far on purpose: see {@link slotOverrun}.
 *
 * Mill only. A laser's beam has no radius to speak of and its bounds are
 * checked on every move; tufting has its own program linter.
 */
export function edgeAllowances(doc: CADDocument): Map<string, number> {
  const out = new Map<string, number>();
  if (headOf(doc.machineKind) !== "mill") return out;
  for (const raw of doc.operations) {
    const op = resolveOpTool(raw, doc.tools);
    const lead = (l: { type: string; length: number } | undefined): number =>
      l && l.type !== "none" && op.side !== "on" ? Math.SQRT2 * Math.max(0, l.length || 0) : 0;
    const allowance =
      Math.max(0, op.diameter || 0) / 2 + Math.max(lead(op.leadIn), lead(op.leadOut));
    // Two toolpaths can share a name; the program only says which name a move is
    // under, so take the larger allowance rather than guess. Under the name as
    // the program spells it: "Box panels — Profile" is written with a hyphen.
    const name = nameInProgram(op.name);
    const past = op.type === "pocket" ? slotOverrun(doc, op) - Math.max(0, op.diameter || 0) / 2 : 0;
    out.set(name, Math.max(out.get(name) ?? 0, allowance, past));
  }
  return out;
}

/**
 * How far past the stock (mm) a pocket's slots run, when they do so on purpose:
 * out through BOTH opposite edges, by no more than half their width at either.
 * That much is what a round bit needs to leave square ends. 0 for anything else
 * that leaves the stock, a pocket hanging off one side above all, so it is still
 * reported; one such shape among the slots and none of them is excused.
 */
function slotOverrun(doc: CADDocument, op: CAMOperation): number {
  if (doc.isRotary) return 0;
  const s = stockBox(doc);
  const ids = new Set(op.entityIds);
  let most = 0;
  for (const e of doc.entities) {
    if (!ids.has(e.id)) continue;
    const b = e.bounds();
    const west = s.x - b.min.x;
    const east = b.max.x - (s.x + s.width);
    const south = s.y - b.min.y;
    const north = b.max.y - (s.y + s.height);
    const over = Math.max(west, east, south, north);
    if (over <= EPS) continue;
    const alongX = west > EPS && east > EPS && south <= EPS && north <= EPS;
    const alongY = south > EPS && north > EPS && west <= EPS && east <= EPS;
    const width = alongX ? b.max.y - b.min.y : b.max.x - b.min.x;
    if (!(alongX || alongY) || over > width / 2 + EPS) return 0;
    most = Math.max(most, over);
  }
  return most;
}

/**
 * ERROR: a move whose XY leaves the stock envelope *while the tool engages the
 * material*. "Leaves" allows each toolpath its {@link edgeAllowances}. On a mill that means at/below the surface — a safe-Z rapid to a
 * park or end position deliberately off the work is fine and shouldn't nag. A
 * laser has no Z, so every move is in-plane and counts.
 */
function checkOutOfBounds(moves: Move[], ctx: LintContext): LintFinding | null {
  const { xMin, xMax, yMin, yMax } = ctx.bounds;
  const engaged = (m: Move) => isLaser(ctx.machineKind) || Math.min(m.pz, m.z) < ctx.zTop - EPS;
  let first: Move | null = null,
    where: Vec2 | null = null,
    count = 0;
  for (const m of moves) {
    // No hasX/hasY guard: a pure-Z plunge still leaves the tool at (x,y), and
    // that's exactly where an off-stock plunge engages. Aggregation dedupes the
    // noise of repeated moves at one out-of-bounds spot.
    if (m.machineFrame) continue; // machine coordinates, not comparable to the stock
    if (!engaged(m)) continue;
    const tol = EPS + ((m.op !== undefined && ctx.edgeAllowance?.get(m.op)) || 0);
    const out = farPoints(m).find(
      (p) => p.x < xMin - tol || p.x > xMax + tol || p.y < yMin - tol || p.y > yMax + tol,
    );
    if (out) {
      count++;
      if (!first) {
        first = m;
        where = out;
      }
    }
  }
  if (!first || !where) return null;
  return {
    code: "out-of-bounds",
    severity: "error",
    line: first.line,
    message:
      `${count} move${count > 1 ? "s" : ""} travel outside the stock ` +
      `(${r(xMin)}…${r(xMax)} × ${r(yMin)}…${r(yMax)} mm; first at line ${first.line}` +
      `${inToolpath(first.op)}, X${r(where.x)} Y${r(where.y)}). ` +
      `Move the toolpath inside the stock, or make the stock larger in Settings.`,
    params: {
      count,
      xMin: r(xMin),
      xMax: r(xMax),
      yMin: r(yMin),
      yMax: r(yMax),
      line: first.line,
      x: r(where.x),
      y: r(where.y),
      ...(first.op ? { opName: first.op } : {}),
    },
  };
}

/**
 * How far below its depth each toolpath's drill point is meant to go, by the name the
 * program gives it. Two toolpaths that share a name share the smaller: a cut that is
 * too deep must not be excused by a drill that is called the same.
 */
function pointAllowances(doc: CADDocument): Map<string, number> {
  const out = new Map<string, number>();
  for (const raw of doc.operations) {
    const name = nameInProgram(raw.name);
    const past = drillPastDepth(resolveOpTool(raw, doc.tools));
    out.set(name, Math.min(out.get(name) ?? Infinity, past));
  }
  return out;
}

/** WARNING: a cut move dips below the stock bottom — through-cut into the spoilboard. */
function checkOverDeep(moves: Move[], ctx: LintContext): LintFinding | null {
  let first: Move | null = null,
    deepest = Infinity;
  for (const m of moves) {
    if (m.machineFrame) continue; // machine-frame Z is not a depth into the stock
    if (m.motion === 0) continue; // rapids handled elsewhere
    const point = (m.op !== undefined && ctx.pointAllowance?.get(m.op)) || 0;
    if (m.z < ctx.zBottom - point - OVERCUT_TOLERANCE) {
      if (!first) first = m;
      deepest = Math.min(deepest, m.z);
    }
  }
  if (!first) return null;
  const below = ctx.zBottom - deepest;
  return {
    code: "over-deep",
    severity: "warning",
    line: first.line,
    message:
      `Cuts reach ${r(below)}mm below the stock bottom (into the spoilboard) — ` +
      `first at line ${first.line}${inToolpath(first.op)}. Fine for a through-cut on a sacrificial ` +
      `board; otherwise reduce the depth.`,
    params: {
      below: r(below),
      line: first.line,
      ...(first.op ? { opName: first.op } : {}),
    },
  };
}

/**
 * WARNING: a pure vertical plunge fed as fast as (or faster than) the cutting
 * feed. Ramped entries move laterally and are intentionally left alone.
 *
 * The cutting feed is the plunge's OWN toolpath's: the fastest sideways cut in
 * the same block. It used to be the last sideways feed seen anywhere, so an
 * outline after slowly engraved part names was told its F1100 plunge beat a
 * cutting feed of F2190, and a toolpath's first plunge was held against whatever
 * ran before it, or against nothing.
 *
 * A plunge that stops at the stock's top (the way into a ramp) cuts nothing.
 */
function checkFastPlunge(moves: Move[], ctx: LintContext): LintFinding | null {
  const cuttingFeed = new Map<number, number>();
  for (const m of moves) {
    if (m.invTime || m.motion === 0 || !(m.hasX || m.hasY)) continue;
    cuttingFeed.set(m.block, Math.max(cuttingFeed.get(m.block) ?? 0, m.f));
  }
  let first: Move | null = null,
    count = 0;
  // A thread mill goes down the middle of a hole that is already there and cuts nothing
  // on the way. A missing or short hole is cam/threadLint.ts's to report.
  const ops = ctx.doc?.operations ?? [];
  const threads = new Set(ops.filter((o) => o.type === "thread").map((o) => nameInProgram(o.name)));
  for (const o of ops) if (o.type !== "thread") threads.delete(nameInProgram(o.name));
  for (const m of moves) {
    if (m.op && threads.has(m.op)) continue;
    // Under G93 (inverse-time — a rotary combined-move job, cam/klein.ts) F is
    // 1/minutes-for-this-move, not mm/min: a short pure-Z plunge naturally gets a
    // LARGER F than a long lateral move at the same true feed, which read as
    // "at or above the cutting feed" every time and warned on ordinary rotary
    // plunges. Not comparable across moves at all, so skip them outright.
    if (m.invTime) continue;
    const lateral = m.hasX || m.hasY;
    // Pure downward Z feed (no lateral component) = a straight plunge.
    if (m.motion === 1 && m.hasZ && !lateral && m.z < m.pz - EPS && m.z < ctx.zTop - EPS) {
      const feed = cuttingFeed.get(m.block) ?? 0;
      if (feed > 0 && m.f >= feed - EPS) {
        count++;
        if (!first) first = m;
      }
    }
  }
  if (!first) return null;
  return {
    code: "fast-plunge",
    severity: "warning",
    line: first.line,
    message:
      `${count} plunge${count > 1 ? "s" : ""} descend at F${r(first.f)} — at or above the ` +
      `cutting feed (first at line ${first.line}${inToolpath(first.op)}). Plunging straight down ` +
      `this fast loads the tool tip; lower the plunge rate or add a ramp/helix entry.`,
    params: {
      count,
      f: r(first.f),
      line: first.line,
      ...(first.op ? { opName: first.op } : {}),
    },
  };
}

/**
 * WARNING: a cut asks for more speed than the machine has.
 *
 * A controller does not refuse such a feed. It runs the move at the axis's own top
 * speed ($110 to $112 in GRBL) and says nothing, so the job takes longer than it
 * was planned to and each tooth takes a thinner bite than the feed was chosen for.
 *
 * Judged per axis, as the controller does: on a diagonal two axes share the feed,
 * so one that is over on a straight can be within reach there. Only against speeds
 * the owner typed into Machine Settings; nothing is assumed about a machine.
 */
function checkFeedAboveMachine(moves: Move[], ctx: LintContext): LintFinding[] {
  const over = (axis: string, top: number | undefined, share: (m: Move) => number) => {
    if (!top) return [];
    let worst: Move | null = null;
    let first: Move | null = null;
    for (const m of moves) {
      if (m.motion === 0 || m.invTime || m.machineFrame) continue;
      if (!(m.f * share(m) > top + 0.5)) continue;
      first ??= m;
      if (!worst || m.f > worst.f) worst = m;
    }
    if (!first || !worst) return [];
    const finding: LintFinding = {
      code: "feed-above-machine",
      severity: "warning",
      line: first.line,
      message:
        `The program asks for F${r(worst.f)}, and your machine moves at ${r(top)} mm/min at most in ${axis} ` +
        `(Machine Settings; first at line ${first.line}${inToolpath(first.op)}). It will cut at its own top speed ` +
        `instead: the job takes longer, and each tooth takes a thinner bite, which wears the bit. Lower the feed ` +
        `to ${r(top)} and the spindle speed with it, or correct the speed in Machine Settings.`,
      params: {
        f: r(worst.f),
        top: r(top),
        axis,
        line: first.line,
        ...(first.op ? { opName: first.op } : {}),
      },
    };
    return [finding];
  };
  const along = (m: Move, d: number): number => {
    const len = Math.hypot(m.x - m.px, m.y - m.py, m.z - m.pz);
    return len > EPS ? Math.abs(d) / len : 0;
  };
  return [
    // Somewhere on an arc one axis carries nearly all of the feed.
    ...over("X/Y", ctx.motion?.rapidXY, (m) =>
      m.motion !== 1 ? 1 : Math.max(along(m, m.x - m.px), along(m, m.y - m.py)),
    ),
    ...over("Z", ctx.motion?.rapidZ, (m) => (m.motion !== 1 ? 0 : along(m, m.z - m.pz))),
  ];
}

/** WARNING: a manual tool change is required but nothing pauses the machine for it. */
/**
 * ERROR: two operations share a tool number but are not the same tool.
 *
 * {@link distinctCutters} owns what "the same tool" means; this decides what to
 * say about it.
 *
 * `gcode.ts` emits `T… M6` — or the manual-change pause — only where
 * `op.toolNumber` CHANGES between operations. A tool number is therefore a claim
 * that the same cutter is still in the spindle, and nothing has ever checked it
 * against the geometry the ops actually describe.
 *
 * The 3-D Relief job made that claim wrong by default: both stages took
 * `DEFAULTS.toolNumber`, so a ⌀6 end mill roughing pass ran straight into a ⌀6
 * ball-nose finish with no pause, on a job whose own blurb says "one model, two
 * tools". {@link checkMissingToolChange} cannot see it — that one fires when a
 * manual-change MARKER exists without an active pause, and here no marker is
 * emitted at all, because from the emitter's point of view the tool never
 * changed. The defaults are fixed; this catches the class, including a
 * hand-authored `.rcam`, an AI-written one, and anyone who renumbers by hand.
 *
 * Severity is `error`: unlike a wrong feed this one is not recoverable by
 * watching the machine. The first plunge of the finish pass happens with the
 * roughing cutter still fitted.
 */
/**
 * One representative operation per distinct CUTTER among `ops`, each returned
 * already resolved against the document's tool library (so `describe` reports
 * the geometry the machine will actually run).
 *
 * Same number is only a problem when the cutter differs — several profiles
 * sharing one end mill is the normal, correct arrangement — so this is the
 * whole of the check's judgement. It takes two tiers, because neither alone is
 * right:
 *
 *  - **Geometry, resolved.** `toolId` wins over the inline `toolType`/`diameter`
 *    fields at post time ({@link resolveOpTool}), and the inline ones are only a
 *    fallback a file is free to leave stale. Comparing them raw let a ⌀3 ball
 *    nose hide behind a ⌀6 end-mill fallback on one T-number: identical hashes,
 *    no finding, and the post emits the ball nose with the roughing cutter still
 *    fitted — this check's own failure, on the authored-file path its docblock
 *    claims to cover.
 *  - **Then identity, where both sides have one.** Two ⌀6 end mills from the
 *    library are not one tool: different stickout, so different length offsets
 *    under the same T-word, and no geometry hash can see that. An op that never
 *    referenced the library has no id to compare, so it adds no cutter of its own:
 *    a saved tool and the identical numbers someone typed by hand are no collision.
 *    It does not make one out of two saved tools either.
 */
function distinctCutters(ops: CAMOperation[], doc: CADDocument): CAMOperation[] {
  // Shared with generators/suggestOps, which hands out the numbers this check
  // polices — see cutterKey's docblock for why they must be one definition.
  const shape = cutterKey;
  const known = new Set(doc.tools.map((t) => t.id));
  const resolvedId = (o: CAMOperation): string | null =>
    o.toolId && known.has(o.toolId) ? o.toolId : null;

  const byShape = new Map<string, CAMOperation[]>();
  for (const raw of ops) {
    const eff = resolveOpTool(raw, doc.tools);
    const bucket = byShape.get(shape(eff));
    if (bucket) bucket.push(eff);
    else byShape.set(shape(eff), [eff]);
  }

  const out: CAMOperation[] = [];
  for (const bucket of byShape.values()) {
    const byId = new Map<string, CAMOperation>();
    for (const o of bucket) {
      const id = resolvedId(o);
      if (id !== null && !byId.has(id)) byId.set(id, o);
    }
    if (byId.size > 1) out.push(...byId.values());
    else out.push(bucket[0]);
  }
  return out;
}

function checkToolNumberCollision(doc: CADDocument): LintFinding | null {
  const byNumber = new Map<number, CAMOperation[]>();
  for (const op of doc.operations) {
    const list = byNumber.get(op.toolNumber);
    if (list) list.push(op);
    else byNumber.set(op.toolNumber, [op]);
  }

  const clashes: string[] = [];
  const ids = new Set<string>();
  for (const [num, ops] of byNumber) {
    if (ops.length < 2) continue;
    const distinct = distinctCutters(ops, doc);
    if (distinct.length < 2) continue;
    // Joined with "/", not "and": the connector would otherwise be the one
    // English word baked into an i18n param — see src/ui/lintMessages.ts.
    const describe = (o: CAMOperation) => `"${o.name}" (⌀${o.diameter}mm ${o.toolType})`;
    clashes.push(`T${num}: ${distinct.map(describe).join(" / ")}`);
    for (const o of ops) for (const id of o.entityIds) ids.add(id);
  }
  if (clashes.length === 0) return null;

  return {
    code: "tool-number-collision",
    severity: "error",
    message:
      `${clashes.length} tool number${clashes.length > 1 ? "s are" : " is"} used by more than one ` +
      `cutter (${clashes.join("; ")}). The program only pauses where the tool NUMBER changes, so ` +
      `it will run straight from one cutter into the next without stopping for the swap. ` +
      `Give each cutter its own number.`,
    params: { count: clashes.length, clashes: clashes.join("; ") },
    entityIds: [...ids],
  };
}

/**
 * WARNING: the program changes tool automatically (an active M6), and the owner has
 * never said whether the machine can.
 *
 * "Automatic tool changer" is on until told otherwise, which is right for the few
 * machines that have one and wrong for most hobby routers. On a plain GRBL controller
 * M6 is not a command at all: the job stops on that line with "error:20", and a
 * newcomer has nothing to connect that to a setting. The default is deliberately NOT
 * flipped, because the opposite mistake (no tool change posted for a machine that has
 * a changer) is the dangerous one; this just says so, once, until Machine Settings has
 * been saved. An M6 inside a comment is not a tool change.
 */
function checkAssumedToolChanger(gcode: string, ctx: LintContext): LintFinding | null {
  if (!ctx.toolChangerAssumed) return null;
  const lines = gcode.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const code = lines[i].split(";")[0];
    if (!/\bM0?6\b/.test(code)) continue;
    return {
      code: "tool-changer-assumed",
      severity: "warning",
      line: i + 1,
      message:
        `The program asks the machine to change tool by itself (line ${i + 1}), and Machine Settings has never been told whether yours can. ` +
        `Most hobby routers have no tool changer, and a GRBL controller stops on that line with "error:20". ` +
        `If yours has none, untick "Automatic tool changer (emit T/M6)" in Machine Settings and export again; ` +
        `if it has one, tick it once and this note goes away.`,
      params: { line: i + 1 },
    };
  }
  return null;
}

function checkMissingToolChange(gcode: string): LintFinding | null {
  const lines = gcode.split(/\r?\n/);
  let manualMarker: number | null = null;
  let activePause = false;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (/Manual tool change to T/i.test(raw) && manualMarker === null) manualMarker = i + 1;
    const code = raw.split(";")[0].trim(); // active = not commented out
    // M600 is the Smoothieware pause (its M0 is a no-op).
    if (/^M(0{1,2}|600)\b/.test(code) || /\bM6\b/.test(code)) activePause = true;
  }
  if (manualMarker === null || activePause) return null;
  return {
    code: "missing-tool-change",
    severity: "warning",
    line: manualMarker,
    message:
      `The job needs a manual tool change (line ${manualMarker}) but has no active pause — ` +
      `the machine won't stop for the swap. Uncomment the M0, or your sender must pause on it.`,
    params: { line: manualMarker },
  };
}

/**
 * ERROR: the toolpath crosses a fixture/clamp footprint at a height that would hit
 * it. A clamp's top is `zTop + height` above the stock; a move whose lowest Z sits
 * below that (a cut, or a rapid at a safe-Z shorter than the clamp) and whose path
 * enters the footprint is a collision.
 *
 * The tool is modelled as a zero-width point at the TIP, and nothing above the tip
 * exists — no shank, no collet, no spindle nose. That under-reports in two
 * directions, and both are ordinary setups rather than exotic ones:
 *
 *  - LATERALLY, a holder is far wider than the cutter, so a pass close beside a
 *    clamp can strike it while the tip's path misses the footprint entirely.
 *  - VERTICALLY, a clamp standing taller than the tool's stickout is at collet
 *    height while the tip is still down in the cut.
 *
 * Modelling either needs a tool stickout and holder diameter the tool library
 * does not carry, so the check stays tip-only — but the MESSAGE has to say so.
 * A bare "clearing them needs Z ≥ 12mm" reads as a guarantee, and this is the
 * one check whose whole job is stopping an expensive collision.
 */
function checkFixtures(moves: Move[], ctx: LintContext): LintFinding | null {
  const fixtures = ctx.fixtures;
  if (!fixtures || fixtures.length === 0) return null;
  let rapids = 0;
  let cuts = 0;
  let first: number | undefined;
  // Highest clamp top actually struck, in emitted Z. Reporting the number the
  // operator would have to clear is the useful half of this check — "raise safe
  // Z above the clamp" does not say how far, and guessing is how you find out
  // the expensive way.
  let needZ = Number.NEGATIVE_INFINITY;
  let unknownHeight = false;
  // The hit-finder is shared with the clamp-clearance lift (cam/fixtureLift.ts), so
  // the check that reports a collision and the code that tries to avoid one cannot
  // disagree about what a collision is. It takes the TALLEST clamp a move crosses;
  // this loop used to stop at the first one it found, so a move over a 5mm clamp and
  // then a 15mm one reported only the 5.
  for (const h of fixtureHits(moves, fixtures, ctx.zTop)) {
    // A G0 is travel and could be lifted over the clamp; a cutting move
    // cannot be, because lifting it would simply not cut the part. The two
    // have completely different remedies, so they are counted separately.
    if (h.motion === 0) rapids++;
    else cuts++;
    if (first === undefined) first = h.line;
    if (Number.isFinite(h.height)) needZ = Math.max(needZ, ctx.zTop + h.height);
    if (h.unknown) unknownHeight = true;
  }
  const count = rapids + cuts;
  if (count === 0) return null;

  // How high the retract would have to be above the stock top for the lift to clear
  // what was struck, and whether the owner's own limit forbids it. Only meaningful
  // for travel over clamps of known height.
  const needRetract = Number.isFinite(needZ) ? needZ - ctx.zTop + LIFT_MARGIN : Number.NaN;
  const ceiling = ctx.clampCeiling;
  const overCeiling =
    cuts === 0 &&
    !unknownHeight &&
    ceiling != null &&
    ceiling > 0 &&
    Number.isFinite(needRetract) &&
    needRetract > ceiling + EPS;

  const what =
    cuts > 0 && rapids > 0
      ? `${cuts} cutting move${cuts > 1 ? "s" : ""} and ${rapids} rapid${rapids > 1 ? "s" : ""}`
      : cuts > 0
        ? `${cuts} cutting move${cuts > 1 ? "s" : ""}`
        : `${rapids} rapid${rapids > 1 ? "s" : ""}`;

  // Cutting into workholding is not a clearance problem and no amount of Z will
  // fix it — say so plainly rather than offering a height that would only make
  // the tool miss the part.
  const advice =
    cuts > 0
      ? "A cutting move cannot be lifted clear — it has to cut there. Move the clamp off the toolpath, or cut that region in a second setup."
      : unknownHeight
        ? "One of these clamps has no height set, so there is no way to know what would clear it. Set a height on the fixture layer."
        : overCeiling
          ? `Clearing them needs a retract of ${r(needRetract)}mm above the stock, but your highest safe retract is ${r(ceiling!)}mm (Machine Settings). ` +
            `Raise that if the machine can lift higher, or move the clamp off the travel path. ` +
            `That figure is for the tool TIP — the holder is not modelled, so a wide collet, or a clamp taller than the tool's stickout, can still touch.`
          : `Clearing them needs Z ≥ ${r(needZ)}mm. Raise safe Z to at least that, move the clamp off the travel path, ` +
            `or give RapidCAM a highest safe retract in Machine Settings and it will raise the travel for you. ` +
            `That figure is for the tool TIP — the holder is not modelled, so a wide collet, or a clamp taller than the tool's stickout, can still touch.`;

  // The English above reads as one sentence, but it is built from two
  // independent branches (what travelled, and what to do about it) that don't
  // share a single count — so the localizer needs to know which combination
  // fired rather than re-deriving it from params. Cuts and mixed share their
  // advice (a cutting move can't be lifted clear either way).
  const i18nKey =
    cuts > 0
      ? rapids > 0
        ? "fixture-collision-both"
        : "fixture-collision-cuts"
      : unknownHeight
        ? "fixture-collision-rapids-unknown"
        : overCeiling
          ? "fixture-collision-rapids-over-ceiling"
          : "fixture-collision-rapids-known";

  return {
    code: "fixture-collision",
    i18nKey,
    severity: "error",
    line: first,
    message:
      `The toolpath crosses the workholding: ${what} pass over a fixture/clamp below its top ` +
      `(first at line ${first}). ${advice}`,
    params: {
      cuts,
      rapids,
      line: first ?? 0,
      needZ: r(needZ),
      // Only filled when the owner's limit is what stops the lift.
      ...(overCeiling ? { needRetract: r(needRetract), limit: r(ceiling!) } : {}),
    },
  };
}

/**
 * ERROR: the job needs more travel than the machine has.
 *
 * What is measured is how far the program travels FROM THE WORK ORIGIN, because
 * the move stream is anchored there (X0 Y0 = wherever the operator touched off,
 * see the parser's initial position). So a program reaching X900 genuinely needs
 * 900mm of X travel, and no choice of zero changes that.
 *
 * What is NOT knowable here is where the work origin sits on the table — nothing
 * in the file records it. So this cannot say "you will hit the left rail"; it can
 * only say "this needs more travel than the machine has". Necessary, not
 * sufficient: passing means the job *could* fit, not that it is placed safely.
 *
 * Skipped entirely when no bed is configured, which is the default.
 */
function checkBedTravel(moves: Move[], ctx: LintContext): LintFinding | null {
  const bed = ctx.bed;
  if (!bed || moves.length === 0) return null;
  let xMin = Number.POSITIVE_INFINITY,
    xMax = Number.NEGATIVE_INFINITY,
    yMin = Number.POSITIVE_INFINITY,
    yMax = Number.NEGATIVE_INFINITY;
  for (const m of moves) {
    // Mixing machine-frame coordinates into a work-frame span measures neither.
    if (m.machineFrame) continue;
    // Start, end and an arc's sides: a span is defined by where the tool actually goes.
    for (const p of [{ x: m.px, y: m.py }, ...farPoints(m)]) {
      xMin = Math.min(xMin, p.x);
      xMax = Math.max(xMax, p.x);
      yMin = Math.min(yMin, p.y);
      yMax = Math.max(yMax, p.y);
    }
  }
  const spanX = xMax - xMin;
  const spanY = yMax - yMin;
  const overX = spanX > bed.width + EPS;
  const overY = spanY > bed.height + EPS;
  if (!overX && !overY) return null;
  const parts: string[] = [];
  if (overX) parts.push(`${r(spanX)}mm of X travel (machine has ${r(bed.width)}mm)`);
  if (overY) parts.push(`${r(spanY)}mm of Y travel (machine has ${r(bed.height)}mm)`);
  return {
    code: "exceeds-machine-travel",
    severity: "error",
    message:
      `This job needs ${parts.join(" and ")}. It cannot run on this machine wherever you zero it. ` +
      `Put the parts on smaller sheets (Nest parts on sheets), shrink the part, split the job (Tile), or correct the bed size in Machine Settings.`,
    // "; " not " and ": kept language-neutral so the join needs no translation
    // of its own — see the matching note on tool-number-collision above.
    params: { spans: parts.join("; ") },
  };
}

/**
 * WARNING: an operation bound to no geometry. It emits no motion, so the
 * move-stream checks can't see it — but it silently cuts nothing (typically the
 * shape it was bound to was deleted later). Doc-level, so it needs `ctx.doc`.
 */
function checkEmptyOps(doc: CADDocument): LintFinding | null {
  const empty = doc.operations.filter(
    // Facing has no geometry BY DESIGN — it takes its extent from the blank or
    // the bed — so an empty entity list is normal there, not a broken binding.
    // On a LASER it is not exempt: a beam can't face, so a facing toolpath in a
    // laser job really does cut nothing, and this exemption would have been the
    // one thing hiding that. (It can only get there by switching machine kind
    // after the op was made — the laser dialog doesn't offer facing.)
    (op) =>
      // A facing pass on a DRAWN SHAPE is the exception to the exemption: with
      // its shape deleted it has nothing to flatten, exactly like a pocket.
      !(op.type === "face" && op.faceTarget !== "region" && !doc.isLaser) &&
      op.entityIds.length === 0 &&
      (op.regions?.length ?? 0) === 0,
  );
  if (empty.length === 0) return null;
  const names = empty.map((o) => `"${o.name}"`).join(", ");
  return {
    code: "empty-toolpath",
    severity: "warning",
    message:
      `${empty.length} toolpath${empty.length > 1 ? "s" : ""} (${names}) ` +
      `${empty.length > 1 ? "have" : "has"} no geometry and will cut nothing — the shape ` +
      `it was bound to may have been deleted. Reassign geometry or remove the toolpath.`,
    params: { count: empty.length, names },
  };
}

/** `; --- Pocket "name"  T1 …`, or `power:…` on a laser: greedy, so quotes in a name stay in it. */
const SECTION_HEAD = /^; --- .*?"(.*)" {2}(?:T\d+ |power:)/;

/**
 * WARNING: a toolpath that has shapes and still has no cutting move in the program: a pocket on
 * an open line, say. The program holds its heading and at most a note, which nobody reads there.
 *
 * Said only where no other finding speaks of the same toolpath: those know why.
 */
function checkCutsNothing(
  gcode: string,
  doc: CADDocument | undefined,
  said: readonly (LintFinding | null)[],
): LintFinding[] {
  if (!doc) return [];
  const posted = new Set<string>();
  const cut = new Set<string>(); // by name, so of two toolpaths called the same, neither is blamed
  let name: string | null = null;
  for (const line of gcode.split("\n")) {
    const head = SECTION_HEAD.exec(line);
    if (head) {
      name = head[1];
      posted.add(name);
    } else if (name !== null && /^(G[1235]|G8[1-9])\b/.test(line)) cut.add(name);
  }
  const idle = (op: CAMOperation) => {
    const written = nameInProgram(op.name);
    return posted.has(written) && !cut.has(written);
  };
  return doc.operations
    .filter((op) => idle(op) && (op.entityIds.length > 0 || (op.regions?.length ?? 0) > 0))
    .filter((op) => !said.some((f) => f && (f.opId === op.id || f.message.includes(`"${op.name}"`))))
    .map((op) => ({
      code: "cuts-nothing",
      severity: "warning",
      message:
        `"${op.name}" cuts nothing. Its shapes may be the wrong kind (a pocket needs a closed ` +
        `outline), or the tool does not fit in them. Pick other shapes or another tool, or remove the toolpath.`,
      params: { name: op.name },
      opId: op.id,
      entityIds: op.entityIds,
    }));
}

/** ERROR: a toolpath of a type this version does not know, which the program leaves out. */
function checkUnknownOps(doc: CADDocument): LintFinding[] {
  return doc.operations
    .filter((op) => !isKnownOpType(op.type))
    .map((op) => ({
      code: "unknown-toolpath-type",
      severity: "error",
      message:
        `"${op.name}" is a type of toolpath this RapidCAM does not know ("${op.type}"), so it is ` +
        `left out of the program. Edit it and pick a type, or remove it. If the file comes from a ` +
        `newer RapidCAM, update this one.`,
      params: { name: op.name, type: op.type },
      opId: op.id,
      entityIds: op.entityIds,
    }));
}

/**
 * WARNING: toolpaths made for a different machine head than the document's.
 *
 * A tufting toolpath has nothing in common with a mill or laser one — no tool,
 * no depth, a gun angle instead — so neither generator can post the other's;
 * each skips them with a note. That only happens when the machine type was
 * changed after the toolpaths were made, and the program then silently lacks
 * them, which is what this says out loud.
 */
function checkWrongHeadOps(doc: CADDocument): LintFinding | null {
  const tufting = doc.isTufting;
  const wrong = doc.operations.filter(
    (op) => (op.type === "tuft-line" || op.type === "tuft-fill") !== tufting,
  );
  if (wrong.length === 0) return null;
  const names = wrong.map((o) => `"${o.name}"`).join(", ");
  const many = wrong.length > 1;
  // Two literal codes rather than one chosen by a ternary, so the localization
  // scan (test/lintI18n.test.ts) can see both and hold each to a translation.
  if (tufting)
    return {
      code: "non-tufting-toolpath",
      severity: "warning",
      message:
        `${wrong.length} toolpath${many ? "s" : ""} (${names}) ${many ? "were" : "was"} made for a mill or laser ` +
        `and can't run on a tufting gun — skipped. Remove ${many ? "them" : "it"}, or add a Tuft Line or Tuft Fill instead.`,
      params: { count: wrong.length, names },
    };
  return {
    code: "tufting-toolpath-on-other-machine",
    severity: "warning",
    message:
      `${wrong.length} tufting toolpath${many ? "s" : ""} (${names}) can't run on this machine — skipped. ` +
      `Set the machine type to Tufting in Machine Settings to post ${many ? "them" : "it"}.`,
    params: { count: wrong.length, names },
  };
}

/**
 * ERROR: a spoilboard surfacing pass sharing a program with anything else.
 *
 * The two jobs disagree about where zero is. Surfacing the bed is zeroed on the
 * spoilboard with the machine empty; every other operation is zeroed on the top
 * of a workpiece that has to be clamped down. Run them from one program and
 * whichever datum was set is wrong for half of it — either the surfacing pass
 * cuts air a stock-thickness above the board, or the cutting passes drive that
 * far into it. Nothing downstream can catch this: both halves are valid G-code.
 */
function checkSpoilboardMixed(doc: CADDocument): LintFinding | null {
  const bedFacing = doc.operations.filter((op) => op.type === "face" && op.faceTarget === "bed");
  if (bedFacing.length === 0 || doc.operations.length === bedFacing.length) return null;
  const others = doc.operations.length - bedFacing.length;
  return {
    code: "spoilboard-mixed-program",
    severity: "error",
    message:
      `A spoilboard surfacing pass ("${bedFacing[0].name}") is in the same program as ` +
      `${others} other toolpath${others > 1 ? "s" : ""}. Surfacing is zeroed on the spoilboard ` +
      `with the machine empty; the rest are zeroed on the workpiece. One Z zero cannot be right ` +
      `for both — post the surfacing pass on its own.`,
    params: { name: bedFacing[0].name, count: others },
  };
}

/**
 * ERROR: a spoilboard surfacing pass the program could not emit, because no bed size is set.
 *
 * The bed size is an optional Machine Settings field whose own note says leaving it blank is
 * fine, so a newcomer who picks "The spoilboard" under Skim has no way to know it is the one
 * thing missing. The export preview then read "No toolpath motion, ~0 s" with only an unrelated
 * tool-changer warning beside it, and the program was a single comment.
 *
 * It reads the PROGRAM, as the tool-change checks do, rather than the context's bed: the AI check
 * lints a document with no machine at all and must not report a missing bed it was never asked about.
 */
function checkSpoilboardNoBed(gcode: string, doc: CADDocument | undefined): LintFinding | null {
  if (!gcode.includes(SPOILBOARD_NO_BED_NOTE)) return null;
  const name =
    doc?.operations.find((op) => op.type === "face" && op.faceTarget === "bed")?.name ??
    "Spoilboard surfacing";
  return {
    code: "spoilboard-no-bed",
    severity: "error",
    message:
      `"${name}" surfaces the spoilboard, but your machine's bed size is not set, so the program ` +
      `has no motion at all. Enter Bed travel X and Y (how far your machine moves) in Machine ` +
      `Settings, then export again.`,
    params: { name },
  };
}

/**
 * Facing a drawn shape: the three ways a flatten-this-area pass goes wrong that
 * the program cannot show, because each still emits valid motion — or none.
 *
 * - ERROR `face-region-safez`: safe Z at or below the top of the high spot.
 *   Every rapid between runs travels at safe Z, so it would rapid THROUGH the
 *   material it is about to flatten. The emitter refuses the pass; this says why.
 * - ERROR `face-region-nothing`: the finish level is not below the top, so
 *   there is nothing between them to cut and the pass emits no motion.
 * - WARNING `face-region-below-zero`: running off the edge AND finishing below
 *   zero. The cutter overhangs the line by a full radius on purpose — over work
 *   already at zero, that overhang skims air; below zero it cuts a step into the
 *   surrounding work all the way round. Often intended (flatten everything a
 *   little lower), so a warning, not an error.
 */
function checkFaceRegions(doc: CADDocument): LintFinding[] {
  if (doc.isLaser) return [];
  const out: LintFinding[] = [];
  for (const op of doc.operations) {
    if (op.type !== "face" || op.faceTarget !== "region") continue;
    const { top, floor } = regionFaceSpan(op);
    const name = op.name;
    if (!(op.safeZ > top)) {
      out.push({
        code: "face-region-safez",
        severity: "error",
        message:
          `"${name}" flattens an area that stands ${r(top)}mm above zero, but its safe Z is ` +
          `${r(op.safeZ)}mm, so it would rapid through the material. Raise Safe Z above ${r(top)}mm.`,
        params: { name, top: r(top), safeZ: r(op.safeZ) },
      });
      continue;
    }
    if (regionFacePasses(top, floor, op.stepdown).length === 0) {
      out.push({
        code: "face-region-nothing",
        severity: "error",
        message:
          `"${name}" has nothing to cut: it finishes at Z${r(floor)}, which is not below the top ` +
          `of the high spot (${r(top)}mm above zero). Set how far the area stands above zero, or a ` +
          `finish level below it.`,
        params: { name, top: r(top), floor: r(floor) },
      });
      continue;
    }
    if (!op.faceStayInside && floor < 0) {
      out.push({
        code: "face-region-below-zero",
        severity: "warning",
        message:
          `"${name}" finishes ${r(-floor)}mm below zero and runs the cutter past the line, so it ` +
          `also cuts ${r(-floor)}mm into the work around the shape, up to a cutter radius out. ` +
          `If the rest of the work should stay at zero, finish at 0 or tick "Stay inside the line".`,
        params: { name, depth: r(-floor) },
      });
    }
  }
  return out;
}

/**
 * WARNING: "Skip edges on the stock edge" is on, but no lap of the profile ran
 * along the stock edge, so nothing was skipped and every side is cut. Usually
 * the part sits a hair in from the edge, or the stock is not the size the user
 * thinks; either way they ticked an option expecting a shorter program and got
 * the full one, which the program itself only says in a buried comment. Read
 * back from the generator's own note (one constant), not re-derived here.
 */
function checkStockEdgeNothingSkipped(gcode: string): LintFinding[] {
  const out: LintFinding[] = [];
  const marker = `": ${STOCK_EDGE_NOTHING_NOTE}`;
  for (const line of gcode.split("\n")) {
    if (!line.startsWith('; NOTE: "') || !line.endsWith(marker)) continue;
    const name = line.slice('; NOTE: "'.length, line.length - marker.length);
    out.push({
      code: "stock-edge-nothing-skipped",
      severity: "warning",
      message:
        `"${name}" has Skip edges on the stock edge turned on, but no side of its shape lies on ` +
        `the stock edge, so every side is cut. Move the part flush with the board's edge, or ` +
        `turn the option off.`,
      params: { name },
    });
  }
  return out;
}

/**
 * WARNING: a rest-machining operation naming a roughing tool that no other
 * operation in the job actually uses.
 *
 * The previous diameter is typed in, deliberately — which operation counts as
 * "the roughing pass" is a judgement the file can't make. The cost of that
 * choice is that it goes stale in silence: change the roughing op's cutter and
 * the rest pass keeps clearing the corners of a tool that is no longer in the
 * job. It then either cuts air, or leaves standing stock it was told was gone.
 * Nothing else in the program can reveal that, because the motion it emits is
 * perfectly valid — for the wrong tool.
 */
function checkRestToolMismatch(doc: CADDocument): LintFinding | null {
  const diameters = new Set(doc.operations.map((o) => Math.round(o.diameter * 1000)));
  const stale = doc.operations.filter((op) => {
    const d = op.restToolDiameter ?? 0;
    return d > 0 && !diameters.has(Math.round(d * 1000));
  });
  if (stale.length === 0) return null;
  const names = stale.map((o) => `"${o.name}" (rest ⌀${o.restToolDiameter}mm)`).join(", ");
  return {
    code: "rest-tool-mismatch",
    severity: "warning",
    message:
      `${stale.length} rest-machining toolpath${stale.length > 1 ? "s" : ""} (${names}) ` +
      `name${stale.length > 1 ? "" : "s"} a roughing tool that no toolpath in this job uses. ` +
      `If the roughing pass changed tool, this one is clearing the corners of a cutter that ` +
      `isn't cutting — check the diameter.`,
    params: { count: stale.length, names },
    entityIds: stale.flatMap((o) => o.entityIds),
  };
}

/**
 * WARNING: a relief roughing pass and the finishing pass on the same image are
 * cutting different surfaces.
 *
 * Roughing's whole job is to leave a uniform `finishAllowance` for the finisher.
 * It does that by rasterising the SAME image to the SAME depth and handing back a
 * surface offset by the allowance — so the two ops agree only as long as the
 * fields they derive agree. The relief path says so in its own doc comment:
 *
 * > "The op's depth / gamma / invert / flip should MATCH the finish op or the
 * > left allowance won't be uniform; they're exposed on both ops for that reason."
 *
 * Which is one fact stored in two places, and this project's standing defect
 * class. Three of those four can no longer drift: `flip` comes from the entity,
 * and on an imported STL `gamma` is pinned by {@link ../cam/reliefEncoding}. The
 * two that remain are typed per-op, so they get a guard instead.
 *
 * A depth mismatch is the dangerous one. Rough to 6 mm, finish at 10 mm, and the
 * finisher meets 4 mm of untouched material with a small ball-nose taking the
 * whole thing in one pass — the standing complaint on Easel's forum, and how
 * finishing cutters get snapped.
 *
 * **Two ROUGHING passes on one image count too**, since `restToolDiameter` began
 * inviting exactly that (see {@link ../cam/rest}). A rest pass works out what the
 * earlier tool left by opening the same depth field with each tool in turn, so a
 * different `depth` on the two ops means it is subtracting two different
 * surfaces — and the answer is wrong with nothing to show for it. There is no
 * legitimate reason for them to differ: a relief op's depth is the image's whole
 * Z mapping, not how much of it this pass removes.
 */
/**
 * An inlay's male board clears its field to pocketDepth + sawAllowance; when
 * that exceeds the document's stock thickness, a same-thickness board is cut
 * through — the one inlay mistake nothing downstream recovers from.
 *
 * It is measured against the ONE stock the document has, because that is all a
 * `.rcam` carries: the pocket and the plug are separate physical boards and only
 * one of them can be described. So this catches "board B is too thin" only when
 * board B is the thickness you typed. The message says which board it means, and
 * `minimumMaleBoard` states the requirement up front in the dialog, since a
 * check that can only see one board cannot be the whole answer.
 */
function checkInlayFit(doc: CADDocument): LintFinding[] {
  const findings: LintFinding[] = [];
  for (const op of doc.operations) {
    if (op.type !== "inlay") continue;
    const fit = inlayFitForOp(op);
    const through = fit.pocketDepth + fit.sawAllowance;
    if (through <= doc.stockThickness + EPS) continue;
    findings.push({
      code: "inlay-through-stock",
      severity: "warning",
      message:
        "Inlay " +
        op.name +
        ": the PLUG board (board B) is cleared to pocket depth + saw allowance = " +
        through +
        "mm, which exceeds this file's " +
        doc.stockThickness +
        "mm stock — board B is cut through. The two boards are separate pieces and the file " +
        "only describes one, so use a thicker board B, or reduce the saw allowance.",
      params: { name: op.name, through: r(through), stock: r(doc.stockThickness) },
    });
  }
  return findings;
}

/**
 * A relief whose depth exceeds the blank cuts through it.
 *
 * The one relief mistake that has no signal of its own. Depth is filled in from
 * the model's own Z range at import — 19mm for a 19mm-tall model — while stock
 * thickness keeps whatever the document was created with, 10mm by default. The
 * two numbers live on different surfaces and nothing compares them, so a model
 * taller than the blank posts a program that drives the cutter through the
 * workpiece and into the spoilboard wherever the relief is deepest.
 *
 * It reads as a fidelity problem rather than a depth problem, which is why it
 * needs saying out loud: the preview and the STL export used to CLAMP the depth
 * here, which quietly rescaled the whole relief to fit and made the model look
 * flat instead of broken.
 */
function checkReliefThroughStock(doc: CADDocument): LintFinding[] {
  const findings: LintFinding[] = [];
  for (const op of doc.operations) {
    if (op.type !== "engrave" && op.type !== "relief-rough") continue;
    const imageIds = reliefImageIds(op, doc);
    if (imageIds.length === 0) continue;
    const depth = Math.abs(op.depth);
    if (depth <= doc.stockThickness + EPS) continue;
    findings.push({
      code: "relief-through-stock",
      severity: "warning",
      message:
        op.name +
        ": the relief is " +
        depth +
        "mm deep but the stock is only " +
        doc.stockThickness +
        "mm — the deepest parts cut through the blank and into the spoilboard. " +
        "Use thicker stock, or reduce the carve depth to scale the model down.",
      params: { name: op.name, depth: r(depth), stock: r(doc.stockThickness) },
      entityIds: op.entityIds,
    });
  }
  return findings;
}

/**
 * ERROR: tabs are enabled but the cutter is as wide as the tab, so none is left.
 *
 * Tabs are the one setting whose whole job is to still be there at the end of
 * the program, and this is the one way they silently aren't: the tool sweeps its
 * radius into each end of the tab span, so anything up to a full diameter wide
 * is machined clean away (see {@link ./tabs.standingTabWidth}). Every downstream
 * surface agrees the tabs are present — the op summary, the emitted bridge
 * moves, even the 3-D preview, which faithfully stamps a tab that is then cut
 * off by the same pass. The first honest report comes from the part leaving the
 * machine.
 *
 * The tool is resolved against the library first, exactly as the emitter does:
 * the op's inline `diameter` goes stale the moment someone edits the tool, and a
 * check that read it would clear a job whose real cutter is twice as wide.
 */
function checkTabWidth(doc: CADDocument): LintFinding[] {
  const findings: LintFinding[] = [];
  for (const op of doc.operations) {
    if (op.type !== "profile" || !op.tabs?.enabled) continue;
    const { diameter } = resolveOpTool(op, doc.tools);
    const standing = standingTabWidth(op.tabs.width, diameter);
    if (standing > EPS) continue;
    findings.push({
      code: "tab-width-under-tool",
      severity: "error",
      message:
        `"${op.name}": tabs are on, but a ${op.tabs.width}mm tab cut with a ⌀${diameter}mm ` +
        `tool leaves nothing standing — the cutter takes half its diameter off each end, so ` +
        `the tab has to be WIDER than the tool. Nothing will hold the part on the last pass. ` +
        `Use at least ${tabWidthFor(diameter)}mm for a ${DEFAULT_STANDING_TAB}mm tab.`,
      params: {
        name: op.name,
        tabWidth: op.tabs.width,
        diameter,
        minTabWidth: tabWidthFor(diameter),
        standingTab: DEFAULT_STANDING_TAB,
      },
      entityIds: op.entityIds,
    });
  }
  return findings;
}

/**
 * ERROR: tabs are on, but the cut never reaches through the stock.
 *
 * The sibling of {@link checkTabWidth}, and the same failure from the other
 * side. That one catches a tab the cutter machines away; this one catches a tab
 * with nothing to do, because the part it is meant to hold was never freed.
 *
 * Enabling tabs is an explicit statement of intent, and that is what makes this
 * safe to call an error rather than a matter of taste. A shallow profile on its
 * own is perfectly legitimate — a rebate, a decorative groove, the first of
 * several setups — so depth alone says nothing. Tabs exist for exactly one
 * purpose: to bridge a part to the sheet so it does not come loose when the cut
 * closes. Ask for them on a cut that cannot free anything and one of the two
 * settings is wrong, whichever way round the user meant it.
 *
 * Found by building a real part: a 4x3in plate on a 1/2in blank with the
 * profile left at the default 3mm depth. Pre-flight passed clean, twice — once
 * with tabs off (ambiguous, and still not reported) and once with them on.
 *
 * Shares {@link seversOutline} with `cut-free-before-finish` and
 * `generators/suggestOps` rather than re-deriving "does this cut through",
 * which is the whole reason that helper exists: two surfaces disagreeing about
 * it is how a generator once shipped a job the app's own pre-flight warned about.
 */
function checkTabsOnShallowCut(doc: CADDocument): LintFinding[] {
  const stock = { thickness: doc.stockThickness, isLaser: isLaser(doc.machineKind) };
  const findings: LintFinding[] = [];
  for (const op of doc.operations) {
    if (op.type !== "profile" || !op.tabs?.enabled) continue;
    if (seversOutline(op, stock)) continue;
    findings.push({
      code: "tabs-on-shallow-cut",
      severity: "error",
      message:
        `"${op.name}": tabs are on, but the cut only reaches ${Math.abs(op.depth)}mm into ` +
        `${stock.thickness}mm stock, so the part is never cut free and the tabs hold nothing. ` +
        `Set the depth to at least ${stock.thickness}mm to cut through, or turn the tabs off ` +
        `if this pass is meant to be shallow.`,
      params: { name: op.name, depth: r(Math.abs(op.depth)), stock: r(stock.thickness) },
      entityIds: op.entityIds,
    });
  }
  return findings;
}

/**
 * WARNING: a pass deeper than the one published for this bit in the project's
 * material, or, when the project names none, in any material.
 *
 * Choosing a material sets every pass depth it covers (`cam/applyMaterial.ts`),
 * so this is what is left after that: a depth typed afterwards, one a formula
 * drives, or a plugin's own. Deeper passes in a harder board than the numbers
 * were tested in are how bits break, and nothing else here would say so: every
 * other check is about where the cutter goes, not how hard it is pushed.
 *
 * The pass actually cut is the smaller of the step down and the whole depth,
 * so a 1mm engraving with a 3mm step down is a 1mm pass. Only the cuts the
 * published slotting depth is true of: a profile, a pocket, an engraving.
 */
function checkDeeperThanPublished(doc: CADDocument): LintFinding[] {
  const findings: LintFinding[] = [];
  const material = doc.material;
  if (isLaser(doc.machineKind)) return findings;
  for (const op of doc.operations) {
    if (op.type !== "profile" && op.type !== "pocket" && op.type !== "engrave") continue;
    const tool = op.toolId ? doc.tools.find((t) => t.id === op.toolId) : undefined;
    if (!tool) continue;
    const cut = material ? publishedCutFor(tool, material) : deepestPublishedCut(tool);
    if (!cut) continue;
    const pass = Math.min(op.stepdown, Math.abs(op.depth));
    if (!(pass > cut.stepdown + EPS)) continue;
    if (!material) {
      findings.push({
        code: "deeper-than-any-published",
        severity: "warning",
        message:
          `"${op.name}": ${r(pass)}mm per pass is deeper than Sienci Labs publishes for a ${cut.size} ` +
          `end mill in any material (${cut.stepdown}mm at most). A pass this deep can push the bit off ` +
          `its line, so parts come out the wrong size, or break it. Choose the material you are ` +
          `cutting in Project Settings to get a tested depth, or set the Stepdown to ` +
          `${cut.stepdown}mm or less.`,
        params: { name: op.name, pass: r(pass), published: cut.stepdown, size: cut.size },
        entityIds: op.entityIds,
      });
      continue;
    }
    findings.push({
      code: "deeper-than-published",
      severity: "warning",
      message:
        `"${op.name}": ${r(pass)}mm per pass is deeper than the ${cut.stepdown}mm Sienci Labs ` +
        `publishes for a ${cut.size} end mill in ${MATERIAL_NAME_EN[material]}. Deeper passes ` +
        `than a material was tested at are how bits break. Set the Stepdown to ${cut.stepdown}mm ` +
        `or less, or set the material you are cutting in Project Settings.`,
      params: { name: op.name, pass: r(pass), published: cut.stepdown, size: cut.size, materialId: material },
      entityIds: op.entityIds,
    });
  }
  return findings;
}

function checkReliefPassMismatch(doc: CADDocument): LintFinding | null {
  const roughs = doc.operations.filter((o) => o.type === "relief-rough");
  const finishes = doc.operations.filter((o) => o.type === "engrave");
  const problems: string[] = [];
  // Kept in lockstep with `problems` (same push order) so each English clause
  // has a matching localizable template + params — see LintFinding.items.
  const items: NonNullable<LintFinding["items"]> = [];
  const ids = new Set<string>();

  // Rough against rough, each unordered pair once.
  for (let i = 0; i < roughs.length; i++)
    for (let j = i + 1; j < roughs.length; j++) {
      const a = roughs[i];
      const b = roughs[j];
      const shared = sharedReliefImageIds(a, b, doc);
      if (shared.length === 0) continue;
      const before = problems.length;
      if (Math.abs(Math.abs(a.depth) - Math.abs(b.depth)) > EPS) {
        problems.push(
          `"${a.name}" roughs to ${Math.abs(a.depth)}mm but "${b.name}" roughs the same ` +
            `image to ${Math.abs(b.depth)}mm`,
        );
        items.push({
          key: "relief-pass-mismatch-rough-rough-depth",
          params: { a: a.name, b: b.name, ad: r(Math.abs(a.depth)), bd: r(Math.abs(b.depth)) },
        });
      }
      if ((a.rasterInvert ?? false) !== (b.rasterInvert ?? false)) {
        problems.push(
          `"${a.name}" and "${b.name}" disagree about Invert, so they rough the image ` +
            `and its negative`,
        );
        items.push({ key: "relief-pass-mismatch-rough-rough-invert", params: { a: a.name, b: b.name } });
      }
      if (problems.length > before) for (const id of shared) ids.add(id);
    }

  for (const rough of roughs) {
    for (const finish of finishes) {
      // Paired by the image they both target — the only thing that makes one the
      // roughing pass "for" the other.
      const shared = sharedReliefImageIds(rough, finish, doc);
      if (shared.length === 0) continue;

      const before = problems.length;
      const rd = Math.abs(rough.depth);
      const fd = Math.abs(finish.depth);
      if (Math.abs(rd - fd) > EPS) {
        problems.push(`"${rough.name}" roughs to ${rd}mm but "${finish.name}" finishes at ${fd}mm`);
        items.push({
          key: "relief-pass-mismatch-rough-finish-depth",
          params: { rough: rough.name, finish: finish.name, rd: r(rd), fd: r(fd) },
        });
      }
      if ((rough.rasterInvert ?? false) !== (finish.rasterInvert ?? false)) {
        problems.push(
          `"${rough.name}" and "${finish.name}" disagree about Invert, so they carve ` +
            `the image and its negative`,
        );
        items.push({
          key: "relief-pass-mismatch-rough-finish-invert",
          params: { rough: rough.name, finish: finish.name },
        });
      }
      // `> before`, not `> 0`: once any pair had a problem, `> 0` attributed the
      // finding to every subsequent well-matched pair's geometry too, so the
      // pre-flight dialog highlighted entities that were not at fault.
      if (problems.length > before) for (const id of shared) ids.add(id);
    }
  }
  if (problems.length === 0) return null;

  return {
    code: "relief-pass-mismatch",
    severity: "warning",
    message:
      `Relief passes on the same image do not describe the same surface: ${problems.join("; ")}. ` +
      `Each pass derives its field from the image and its OWN depth, so a mismatch means the ` +
      `allowance left behind is not the one the next tool expects — it meets an uneven, ` +
      `possibly full-depth wall of material instead. A rest pass is worse off still: it works ` +
      `out what the earlier tool left by comparing the two, so a mismatch simply gives it the ` +
      `wrong answer. Match the settings on every toolpath sharing the image.`,
    items,
    entityIds: [...ids],
  };
}

/**
 * WARNING: a relief finish pass whose rows are spaced wider than its own bit.
 *
 * Between two passes that overlap stands a cusp, and its height is a surface
 * finish — the tool's flank at half the spacing, which is what the dialog's cusp
 * calculator reads off {@link ../cam/scallop}. Space the rows further apart than
 * the cutter is wide and there is no cusp at all: the passes never meet, and what
 * is left between them is full-height uncut stock in stripes, all the way across
 * the relief. The program looks entirely normal — every move is in bounds, at
 * depth, at feed — and the failure is only visible on the finished part.
 *
 * The roughing op is deliberately not checked. Its stepover is a fraction of
 * diameter, clamped to ≤ 1 by the shared param table, so it cannot express this.
 */
function checkReliefStepoverGap(doc: CADDocument): LintFinding | null {
  const bad = doc.operations.filter((op) => {
    if (op.type !== "engrave" || isHalftone(op)) return false;
    const spacing = op.rasterLineInterval ?? 0;
    return spacing > 0 && !cuspReadout(op, spacing).overlapping;
  });
  if (bad.length === 0) return null;
  const names = bad
    .map((o) => `"${o.name}" (${o.rasterLineInterval}mm rows, ⌀${o.diameter}mm bit)`)
    .join(", ");
  return {
    code: "relief-stepover-gap",
    severity: "warning",
    message:
      `${bad.length} relief toolpath${bad.length > 1 ? "s" : ""} (${names}) ` +
      `space${bad.length > 1 ? "" : "s"} the scan rows wider than the cutter, so adjacent ` +
      `passes never touch — the carve comes out as ridges of uncut stock at full height ` +
      `between them. Set the stepover from a target cusp height, or to ` +
      `${FINISH_STEPOVER_FRACTION * 100}% of the bit diameter.`,
    params: { count: bad.length, names, fraction: FINISH_STEPOVER_FRACTION * 100 },
    entityIds: bad.flatMap((o) => o.entityIds),
  };
}

/**
 * WARNING: a relief finish pass takes a deeper axial bite than its ball-nose can
 * safely cut.
 *
 * The stock model caps the finish's bite at its `stepdown`, but the user can set
 * a stepdown larger than the bit's radius — and a roughing pass that could not
 * reach into a channel leaves that much stock standing. Either way the finish
 * meets a wall of material deeper than the ball can cut: the probe measured
 * 17 mm of engagement with a ⌀3 ball nose in exactly this situation.
 */
function checkReliefEngagement(doc: CADDocument): LintFinding | null {
  const problems: string[] = [];
  const items: NonNullable<LintFinding["items"]> = [];
  const ids = new Set<string>();
  for (const op of doc.operations) {
    // The threshold is a ball-nose's cutting depth (its radius). A V-bit cuts by
    // its flank and a tapered ball by its tip, so their safe axial engagement is
    // a different number — and a ball-nose is the finish the plan measured.
    if (op.type !== "engrave" || op.toolType !== "ball-nose") continue;
    const ent = doc.entities.find(
      (e) => op.entityIds.includes(e.id) && e instanceof RasterImageEntity,
    ) as RasterImageEntity | undefined;
    if (!ent) continue;
    const radius = op.diameter / 2;
    if (!(radius > 0)) continue;
    const stepdown = op.stepdown > 0 ? op.stepdown : Math.abs(op.depth);
    const bite = Math.min(stepdown, reliefFinishRemaining(ent, op, doc));
    if (!(bite > radius + 1e-6)) continue;
    problems.push(
      `"${op.name}" takes up to ${bite.toFixed(1)}mm of axial engagement with a ⌀${op.diameter}mm ${op.toolType}`,
    );
    items.push({
      key: "relief-engagement-item",
      params: { name: op.name, bite: bite.toFixed(1), diameter: op.diameter, toolType: op.toolType },
    });
    for (const id of op.entityIds) ids.add(id);
  }
  if (problems.length === 0) return null;
  return {
    code: "relief-engagement",
    severity: "warning",
    message:
      `${problems.join("; ")} — the bit can only cut its own radius deep. ` +
      `Reduce the finish stepdown, or add a rest pass with a smaller roughing tool to clear ` +
      `the stock the roughing pass could not reach.`,
    items,
    entityIds: [...ids],
  };
}

/**
 * WARNING: an operation bound to geometry that is hidden, and which CAM
 * therefore did not cut (see machinable.ts).
 *
 * This is the safety net for that policy. Excluding hidden geometry is the
 * behaviour users expect — if it isn't on screen it isn't in the program — but
 * a toolpath that quietly got shorter because a layer was switched off while
 * drafting is exactly how a part gets scrapped. So the exclusion is allowed to
 * happen, and then it is named, with the ids attached so the pre-flight dialog
 * highlights the missing geometry on the canvas.
 */
function checkHiddenGeometry(doc: CADDocument): LintFinding | null {
  const affected = new Map<string, string[]>();
  for (const op of doc.operations) {
    const hidden = hiddenOpEntityIds(doc, opTargetEntityIds(expandOpPatternTargets(op, doc)));
    if (hidden.length > 0) affected.set(op.name, hidden);
  }
  if (affected.size === 0) return null;

  const ids = [...new Set([...affected.values()].flat())];
  const names = [...affected.keys()].map((n) => `"${n}"`).join(", ");
  return {
    code: "hidden-geometry",
    severity: "warning",
    message:
      `${ids.length} hidden object${ids.length > 1 ? "s are" : " is"} assigned to ` +
      `toolpath${affected.size > 1 ? "s" : ""} ${names} and ${ids.length > 1 ? "were" : "was"} ` +
      `NOT cut — hidden geometry is left out of the program. Show ${ids.length > 1 ? "them" : "it"} ` +
      `in the Design Tree to cut ${ids.length > 1 ? "them" : "it"}, or remove ` +
      `${ids.length > 1 ? "them" : "it"} from the toolpath to silence this.`,
    // Two independent plurals (objects, toolpaths) in one sentence — `count`
    // drives the template's own form (objects/pronouns); `toolpathCount` is
    // resolved to its own word by lintMessages.ts before the template fills in.
    params: { count: ids.length, toolpathCount: affected.size, names },
    entityIds: ids,
  };
}

/**
 * WARNING: hinge or shelf-pin holes about to be cut were laid out for a part that
 * has been resized since, so they are no longer that far from its edges.
 */
function checkOutgrownLayouts(doc: CADDocument): LintFinding[] {
  const cut = new Set(
    doc.operations.flatMap((op) => opTargetEntityIds(expandOpPatternTargets(op, doc))),
  );
  return outgrownLayouts(doc).flatMap(({ feature, was, now }) => {
    const group = doc.groups.find((g) => g.id === feature.groupId);
    const ids = group?.entityIds.filter((id) => cut.has(id)) ?? [];
    if (ids.length === 0) return [];
    const size = (s: { width: number; height: number }): string =>
      `${+s.width.toFixed(2)} × ${+s.height.toFixed(2)}`;
    return [
      {
        code: "holes-part-resized",
        severity: "warning" as const,
        message:
          `These holes were laid out along the edges of a ${size(was)} mm part, which is now ${size(now)} mm. ` +
          `Select one, choose Edit… and press Update to lay them out again, or Ungroup them if they are where you want them.`,
        params: { was: size(was), now: size(now) },
        entityIds: ids,
      },
    ];
  });
}

/**
 * The words for each {@link PartProblem}. An ERROR where the joint is not there at
 * all: the boards look finished, and cutting them wastes them.
 */
function partProblem({ code, params: p }: PartProblem): Omit<LintFinding, "entityIds"> {
  switch (code) {
    case "joint-bolt-left-out":
      return {
        code: "joint-bolt-left-out",
        severity: "error",
        message:
          `The bolted joint is left out: its bolt is too short for ${p.board} boards, so they are two plain boards now. ` +
          `Select one, choose Edit… and set the bolt length to ${p.need} or longer, or go back to a thinner board.`,
      };
    case "joint-left-out":
      return {
        code: "joint-left-out",
        severity: "error",
        message:
          "The bolted joint is left out: there is no room for it in boards this size, so they are two plain boards now. " +
          "Select one, choose Edit… and make the boards bigger or the bolt smaller, or go back to a thinner board.",
      };
    case "joint-bolt-short":
      return {
        code: "joint-bolt-short",
        severity: "warning",
        message:
          `The bolt of this joint is too short for ${p.board} boards: the nut has too little wood to pull on. ` +
          `Select a board, choose Edit… and set the bolt length to ${p.need} or longer, or go back to a thinner board.`,
      };
    case "joint-nut-weak":
      return {
        code: "joint-nut-weak",
        severity: "warning",
        message:
          `The nut of this bolted joint has too little wood to pull on in ${p.board} boards, and the upright is too low for a longer bolt. ` +
          "Select a board, choose Edit… and make the upright higher, or go back to a thinner board.",
      };
    case "lap-left-out":
      return {
        code: "lap-left-out",
        severity: "error",
        message:
          `The slots are left out of these cross-lap boards: at ${p.board} thick there is no room for them, so they are plain boards now. ` +
          "Select one, choose Edit… and make it bigger or use fewer boards, or go back to a thinner board.",
      };
    case "recess-left-out":
      return {
        code: "recess-left-out",
        severity: "warning",
        message:
          `The recess is left out of these holes: at ${p.recess} it is no wider than the ${p.hole} hole. ` +
          "Select one, choose Edit… and make the recess wider, or set it to 0 if you want none.",
      };
    case "part-not-rebuilt":
      return {
        code: "part-not-rebuilt",
        severity: "error",
        message:
          "This part still has its old sizes: it cannot be made at the ones it should have now. " +
          "Select it and choose Edit… to see why and change them, or undo the last change to the stock or the variable.",
      };
  }
}

/**
 * Generated parts that lack something they need as they are drawn now, or have it
 * too weak: a bolt that a thicker board has outgrown leaves two plain boards, which
 * look like any other drawing. For the export check, only parts that are cut; with
 * `featureIds`, those parts, cut or not.
 */
export function partProblems(doc: CADDocument, featureIds?: readonly string[]): LintFinding[] {
  const cut = new Set(
    doc.operations.flatMap((op) => opTargetEntityIds(expandOpPatternTargets(op, doc))),
  );
  return doc.features.flatMap((feature) => {
    if (featureIds && !featureIds.includes(feature.id)) return [];
    const all = doc.groups.find((g) => g.id === feature.groupId)?.entityIds ?? [];
    const entityIds = featureIds ? all : all.filter((id) => cut.has(id));
    if (entityIds.length === 0) return [];
    return featureProblems(doc, feature).map((p) => ({ ...partProblem(p), params: p.params, entityIds }));
  });
}

/**
 * WARNING: an operation is bound to workholding geometry — it will machine a
 * clamp.
 *
 * Unlike hidden geometry, this is NOT excluded from the program: operations are
 * explicit, and cutting a sacrificial fixture is a real (if rare) thing to want,
 * so silently dropping the cut would be its own kind of wrong. But nothing else
 * in the app would tell you either, and the documented promise elsewhere is that
 * workholding is not cut — building a job FROM LAYERS does skip fixture layers
 * (see laserJob.ts), so an explicit op is the one path that gets through.
 *
 * A warning rather than an error for the same reason: the tool really will go
 * there, and the operator is the one who knows whether that was the intent.
 */
function checkMachinedFixture(doc: CADDocument): LintFinding | null {
  const fixtureLayers = new Set(doc.layers.filter((l) => l.fixture).map((l) => l.id));
  if (fixtureLayers.size === 0) return null;

  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const affected = new Map<string, string[]>();
  for (const op of doc.operations) {
    // All three ways an op names geometry. A flood-filled pocket carries
    // `entityIds: []` and names its target in `regions`, so reading entityIds
    // alone let it cut a clamp without this warning — `fixture-collision` still
    // fired, but that one reasons about MOVES, and "you are machining a clamp"
    // is the sentence that matches what is happening.
    const onFixture = opTargetEntityIds(expandOpPatternTargets(op, doc)).filter((id) => {
      const e = byId.get(id);
      // A hidden one is already excluded from output and reported by
      // checkHiddenGeometry; warning about it twice would just be noise.
      return !!e && !e.isConstruction && isMachinable(doc, e) && fixtureLayers.has(e.layerId);
    });
    if (onFixture.length > 0) affected.set(op.name, onFixture);
  }
  if (affected.size === 0) return null;

  const ids = [...new Set([...affected.values()].flat())];
  const names = [...affected.keys()].map((n) => `"${n}"`).join(", ");
  return {
    code: "machined-fixture",
    severity: "warning",
    message:
      `Toolpath${affected.size > 1 ? "s" : ""} ${names} will cut ${ids.length} ` +
      `workholding shape${ids.length > 1 ? "s" : ""} — the tool is being sent into a clamp. ` +
      `Remove ${ids.length > 1 ? "them" : "it"} from the toolpath, or move ${ids.length > 1 ? "them" : "it"} ` +
      `off the workholding layer if ${ids.length > 1 ? "they are" : "it is"} really part of the job.`,
    // Same two-plural shape as hidden-geometry above.
    params: { count: ids.length, toolpathCount: affected.size, names },
    entityIds: ids,
  };
}

/**
 * Lint a generated G-code program against its document-derived context. Returns
 * findings ordered errors-first; an empty array means the program passed.
 */
/** Depth in mm, positive, for a message. `3` not `-3.0000001`. */
function mm(v: number): string {
  return `${Math.abs(Math.round(v * 1000) / 1000)}mm`;
}

/**
 * Start-depth faults, in three flavours. All of them are silent otherwise: the
 * program posts, the preview looks plausible, and the machine does the wrong
 * thing.
 *
 * 1. ERROR, the op cuts NOTHING — a start at or past the final depth leaves no
 *    slab. `startDepthOf` already refuses this (falling back to the surface), so
 *    without the message the op would quietly cut from the top instead of doing
 *    what the number in the field says.
 * 2. ERROR, the field is set where it is IGNORED — a laser (no Z), or an op type
 *    outside `OP_HONOURS_START_DEPTH`. A value that does nothing must not sit in
 *    a saved file looking like it works.
 * 3. WARNING, the start depth PLUNGES THROUGH SOLID STOCK — nothing before this
 *    op cleared the material it is being told to begin below, so the entry drops
 *    the whole start depth in one move at plunge rate.
 */
function checkStartDepth(doc: CADDocument, floors: Map<string, OpFloor>): LintFinding[] {
  const out: LintFinding[] = [];
  const laser = isLaser(doc.machineKind);
  for (const op of doc.operations) {
    const set = op.startDepth ?? 0;
    if (!(set < 0)) continue;

    // A relief engrave is posted by `reliefImage`, which never walks the pass
    // ladder — so the value is inert there however much the op TYPE honours it.
    const relief = op.type === "engrave" && reliefImageIds(op, doc).length > 0;
    // Facing a drawn area starts from its own `faceTop`, above zero: the
    // emitter never reads a start depth there (see `faceRegions`).
    const faceRegion = op.type === "face" && op.faceTarget === "region";
    if (laser || relief || faceRegion || !OP_HONOURS_START_DEPTH[op.type]) {
      out.push({
        code: "start-depth-unsupported",
        // Distinct reasons, not one count — same shape as fixture-collision.
        i18nKey: laser
          ? "start-depth-unsupported-laser"
          : relief
            ? "start-depth-unsupported-relief"
            : faceRegion
              ? "start-depth-unsupported-face-region"
              : "start-depth-unsupported-optype",
        severity: "error",
        message: faceRegion
          ? `"${op.name}" has a start depth of ${mm(set)}, but flattening a drawn area starts ` +
            `from how far the area stands above zero, not from a start depth — it is ignored. ` +
            `Clear the field, and set "Stands above zero" instead.`
          : `"${op.name}" has a start depth of ${mm(set)}, but ${
              laser
                ? "a laser has no Z axis"
                : relief
                  ? "a 3-D relief reads its depth as a height range, not a floor"
                  : `a ${op.type} toolpath does not use one`
            } — it is ignored and the cut begins at the surface. Clear the field, or ` +
            "change the toolpath type.",
        params: { name: op.name, depth: mm(set), opType: op.type },
        entityIds: op.entityIds,
      });
      continue;
    }

    if (set <= op.depth) {
      out.push({
        code: "start-depth-past-depth",
        severity: "error",
        message:
          `"${op.name}" starts at ${mm(set)} and ends at ${mm(op.depth)}, so there is ` +
          "nothing between them to cut. The start depth must be shallower than the depth; " +
          "both are measured down from the top of the stock.",
        params: { name: op.name, start: mm(set), depth: mm(op.depth) },
        entityIds: op.entityIds,
      });
      continue;
    }

    // Nothing cleared the material it is told to start below. `floorDepth` is
    // the SHALLOWEST stock under the footprint, so this fires when ANY part of
    // the cut begins in solid material — including geometry hanging over a
    // pocket rim, which is the case that would gouge.
    const floor = floors.get(op.id);
    if (floor && set < floor.floorDepth - EPS) {
      out.push({
        code: "start-depth-solid",
        // Two shapes: a named floor depth, or "from the surface" (floor ~0).
        i18nKey: floor.floorDepth < -EPS ? "start-depth-solid-below" : "start-depth-solid-surface",
        severity: "warning",
        message:
          `"${op.name}" starts ${mm(set)} down, but the stock under it is still solid ` +
          `${floor.floorDepth < -EPS ? `below ${mm(floor.floorDepth)}` : "from the surface"}` +
          ` — the tool plunges that far into uncut material at its plunge rate. Add the ` +
          "operation that clears it first, or start the cut at the surface.",
        params: { name: op.name, start: mm(set), floor: mm(floor.floorDepth) },
        entityIds: op.entityIds,
      });
    }
  }
  return out;
}

/**
 * WARNING: an operation cutting air a previous one already removed.
 *
 * This is the fault that motivated start depth at all — a v-carve of lettering
 * calculated from the stock top, run after a pocket had cleared the whole area
 * to 3mm down, so every carve move happened above the floor and the machine cut
 * nothing. The G-code is valid, the toolpath is valid, and the part comes off
 * the machine blank.
 *
 * Only fires when the op's WHOLE footprint sits below where it starts cutting:
 * `floorDepth` is the shallowest standing stock, so a cut that reaches any solid
 * material somewhere is doing something and is left alone.
 */
function checkAirCut(doc: CADDocument, floors: Map<string, OpFloor>): LintFinding[] {
  const out: LintFinding[] = [];
  if (isLaser(doc.machineKind)) return out;
  for (const op of doc.operations) {
    const floor = floors.get(op.id);
    if (!floor || floor.floorDepth > -EPS) continue; // starts in standing stock
    const start = startDepthOf(op);
    if (start <= floor.floorDepth + EPS) continue; // already begins at/below the floor

    const wasted = floor.floorDepth - start; // negative: the air it cuts through
    const by = floor.cutBy ? `"${floor.cutBy.name}"` : "an earlier operation";
    const whole = op.depth >= floor.floorDepth - EPS;
    // Four shapes: whole-operation vs. partial, crossed with a named earlier op
    // vs. "an earlier operation" (unnamed) — the second is itself an English
    // phrase, not just a name, so it needs its own template rather than a param.
    // Written as literal strings, not a template interpolation: a source scan
    // (test/lintI18n.test.ts) can enumerate a ternary's branches but not the
    // cross product a `${a}-${b}` would assemble at runtime.
    const i18nKey = whole
      ? floor.cutBy
        ? "air-cut-whole-named"
        : "air-cut-whole-unnamed"
      : floor.cutBy
        ? "air-cut-partial-named"
        : "air-cut-partial-unnamed";
    out.push({
      code: "air-cut",
      i18nKey,
      severity: "warning",
      message: whole
        ? `"${op.name}" cuts nothing: it runs from ${mm(start)} to ${mm(op.depth)}, but ` +
          `${by} has already cleared this area to ${mm(floor.floorDepth)}. The tool passes ` +
          `through empty air for the whole operation. Set its start depth to ` +
          `${mm(floor.floorDepth)} to cut into that floor.`
        : `"${op.name}" starts at ${mm(start)}, but ${by} has already cleared this area ` +
          `to ${mm(floor.floorDepth)} — its first ${mm(wasted)} cuts air. Set its start ` +
          `depth to ${mm(floor.floorDepth)}.`,
      params: {
        name: op.name,
        start: mm(start),
        depth: mm(op.depth),
        by: floor.cutBy ? `"${floor.cutBy.name}"` : "",
        floor: mm(floor.floorDepth),
        wasted: mm(wasted),
      },
      entityIds: op.entityIds,
    });
  }
  return out;
}

/** Round joins, with the arc tolerance machinability.ts settled on — a cutter's
 *  sweep IS a disc, so a mitered corner would claim reach into a sharp point. */
const SWEEP_ROUND = { join: "round", arcTolerance: 0.02 } as const;

/** Ignore an overlap smaller than this (mm²). Parts nested exactly a tool
 *  diameter apart touch along a line, and clipper returns hairline slivers for
 *  that rather than nothing; a real gouge is orders of magnitude bigger. */
const SWEEP_TOUCH_AREA = 0.01;

/** A cut reaching less than this (mm) into a neighbour only touches it. Parts
 *  nested exactly one cutter apart land a float hair — or, after a nester's
 *  rounding, a hundredth — closer than that: a real carcass sheet had one pair
 *  3.165mm apart for a 3.175mm bit, which read as a collision ERROR ("needs
 *  3.17mm, has 3.17mm"). No router holds a fiftieth of a millimetre. */
const SWEEP_GRAZE_MM = 0.02;

const polyArea = (p: Vec2[]): number => Math.abs(signedArea(p));

/**
 * Does `victim` contain all of `paths`? Asked with the same clipper the sweep
 * uses rather than a point-in-polygon sample, so a concave outline that a few
 * sampled vertices would call "inside" is judged by actual area.
 */
function enclosedBy(paths: Vec2[][], victim: Vec2[]): boolean {
  if (paths.length === 0 || victim.length < 3) return false;
  const outside = subtractPolygonSets(paths, [victim]);
  return outside.reduce((a, p) => a + polyArea(p), 0) <= SWEEP_TOUCH_AREA;
}

/**
 * How much clearance `victim` actually has from `paths` — the smallest offset of
 * `paths` (outward when `sign` is 1, inward when −1) that first overlaps it,
 * found by bisection over the same offset arithmetic the cut itself uses.
 *
 * A nearest-vertex distance would be cheaper and wrong: it reads a concave
 * neighbour as further away than the cutter's disc can actually reach into it,
 * which is the direction that under-reports a gouge.
 */
function clearanceTo(paths: Vec2[][], victim: Vec2[], sign: 1 | -1, reach: number): number {
  const overlaps = (d: number): boolean => {
    if (d <= 0) return false;
    const band =
      sign === 1
        ? subtractPolygonSets(offsetPolygons(paths, d, SWEEP_ROUND), paths)
        : subtractPolygonSets(paths, offsetPolygons(paths, -d, SWEEP_ROUND));
    if (band.length === 0) return false;
    const hit = intersectPolygonSets(band, [victim]);
    return hit.reduce((a, p) => a + polyArea(p), 0) > SWEEP_TOUCH_AREA;
  };
  let lo = 0;
  let hi = reach;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    if (overlaps(mid)) hi = mid;
    else lo = mid;
  }
  return lo;
}

/**
 * ERROR: a profile cut whose cutter sweeps through OTHER geometry.
 *
 * An outside profile is cut with the tool *beside* the part, so the material it
 * destroys extends a full tool diameter beyond the line you drew. Nest two parts
 * closer than that and cutting the first one machines away the edge of the
 * second — both are in the program, both look right in preview, and the loss is
 * only visible on the finished parts. This is the fault in issue #27.
 *
 * The swept region is derived, not approximated. `profilePolygon` puts the
 * centreline at `sideSign * (toolR + allowance)` and the cutter sweeps its own
 * radius around that, so the far edge of the cut sits `2 * toolR + allowance`
 * from the nominal outline. The band between the outline and that edge is what
 * the tool actually removes:
 *
 *     outside:  inflate(nominal, d) − nominal
 *     inside:   nominal − inflate(nominal, −d)          d = 2·toolR + allowance
 *
 * Subtracting `nominal` is what stops a hole *inside* the part being reported as
 * a victim of the part's own outside profile — it sits in the hollow, not in the
 * band. Getting this wrong makes the check fire on every drilled plate.
 *
 * Victims come from {@link ../cam/machinable.isMachinable}: hidden geometry is
 * not cut, so there is no part standing there to damage — only stock — and
 * warning about it would contradict the rule the rest of CAM follows. The op's
 * own geometry comes from {@link ../cam/machinability.nominalSets}, the same
 * derivation the reachability checks use, so the two cannot disagree about what
 * an op cuts around.
 *
 * Milling only. A laser's kerf is a tenth of a millimetre, so parts would have
 * to be nested essentially touching before the beam width alone destroyed a
 * neighbour; the real hazard there is heat, which this models nothing about.
 */
/**
 * What `later` machines inside one piece `freeing` cuts loose: its target
 * entities (all three ways an op names geometry) whose box lies within the
 * piece's outline, the piece's own outline excepted. A picture or model counts when
 * carving it cuts into the piece ({@link carvesInto}).
 */
function strandedIn(
  doc: CADDocument,
  set: { paths: Vec2[][] },
  own: ReadonlySet<string>,
  later: CAMOperation,
  byId: ReadonlyMap<string, Entity>,
): Entity[] {
  // All three ways an op names geometry, not just `entityIds`. A pocket
  // picked by flood-fill has none of those and carries its target in
  // `regions` — and a pocket is precisely the thing that has to run before
  // the outline is severed, so reading `entityIds` alone made the check
  // blind to its own commonest case.
  return opTargetEntityIds(later)
    .map((id) => byId.get(id))
    .filter((e): e is Entity => !!e && !own.has(e.id))
    .filter((e) => {
      if (e instanceof RasterImageEntity) return carvesInto(doc, later, e, set.paths);
      // The corners as well as the area: a straight horizontal or vertical
      // line has a box of zero area, and zero area is "inside" any loop by
      // area alone — every such line of a later op read as stranded in
      // every freed hole on the sheet.
      const box = boundsPolygon(e.bounds());
      return box.every((p) => pointInPolygon(p, set.paths[0])) && enclosedBy([box], set.paths[0]);
    });
}

/**
 * Whether carving `image` cuts into the piece `paths` outlines.
 *
 * A picture is a rectangle, and the outline that cuts a model out of it is drawn
 * INSIDE that rectangle: the round medallion in its square picture. So the picture's
 * box is never within the piece, which is what every other shape is asked, and the
 * relief of an imported model was sent after the cut that frees the model, with
 * nothing said. What counts is the area it carves. Half of the smaller of the two, so
 * that a picture whose corner reaches over a neighbouring part is not that part's.
 */
function carvesInto(
  doc: CADDocument,
  op: CAMOperation,
  image: RasterImageEntity,
  paths: Vec2[][],
): boolean {
  const carved = reliefBoundaryLoops(op, doc) ?? [image.corners()];
  const area = (polys: Vec2[][]): number => polys.reduce((a, p) => a + polyArea(p), 0);
  const shared = area(intersectPolygonSets(carved, paths));
  return shared > SWEEP_TOUCH_AREA && shared >= Math.min(area(carved), area(paths)) / 2;
}

/**
 * Where a NEW operation goes so that nothing cuts its part free first: before
 * the first operation that `cut-free-before-finish` would report it running
 * after, or at the end when there is none.
 *
 * "+ Add Toolpath" appended every toolpath, so a hole added after its part's
 * outline ran on a loose part, and pre-flight said so: in jobs 3 and 5 of the v3
 * benchmark, every time, fixed by a hand drag. The dialog asks this instead, and
 * because it is the check's own test, a toolpath it places is one the check
 * passes. Only the new operation moves; the order the user set stays as it is.
 */
export function insertIndexForNewOp(doc: CADDocument, op: CAMOperation): number {
  const machinable = doc.entities.filter((e) => isMachinable(doc, e));
  const liveIds = new Set(machinable.map((e) => e.id));
  const byId = new Map(machinable.map((e) => [e.id, e]));
  const stock = { thickness: doc.stockThickness, isLaser: isLaser(doc.machineKind) };
  const makes = new Set(holeDepth(op) === null ? [] : opTargetEntityIds(op));
  for (let i = 0; i < doc.operations.length; i++) {
    const freeing = doc.operations[i];
    // The hole before the thread in it, whichever of the two was added first.
    if (freeing.type === "thread" && freeing.entityIds.some((id) => makes.has(id))) return i;
    if (!seversOutline(freeing, stock)) continue;
    if (!freeing.entityIds.some((id) => liveIds.has(id))) continue; // emits nothing
    for (const set of nominalSets(doc, freeing)) {
      if (strandedIn(doc, set, new Set(set.ids), op, byId).length > 0) return i;
    }
  }
  return doc.operations.length;
}

/**
 * ERROR/WARNING: an operation that runs after the part it cuts has been cut free.
 *
 * Cutting a shape out is the last thing you do. Everything else — holes,
 * pockets, engraving — has to happen while the part is still held by the sheet
 * around it. Get the order wrong and the part is loose when the next operation
 * touches it: it spins, lifts, or on a laser drops through the bed, and whatever
 * came after lands somewhere else or on the honeycomb.
 *
 * Nothing else catches this, because nothing is WRONG with either operation.
 * The same two ops in the other order are perfect, the geometry is identical and
 * the posted program is valid G-code — only the sequence is unmachinable. That
 * makes it the opposite of {@link checkProfileCollision}, which is spatial (two
 * shapes nested closer than a tool diameter); this one is temporal.
 *
 * Severity turns on TABS, because they decide whether it is certain scrap:
 *  - no tabs — the part is genuinely free the moment the last pass closes, so
 *    the following op is cutting something nothing is holding. `error`.
 *  - tabs — the part is still bridged to the sheet. Poor practice (it can flex
 *    and chatter, and a tab can snap) rather than guaranteed loss. `warning`.
 *
 * Both are advisory: pre-flight relabels the button "Export anyway" and never
 * disables it, so a user who knows something the checker does not still gets
 * their file.
 *
 * BOTH sides of a profile count, which is not obvious. An outside profile runs
 * the cutter outside the loop and frees the piece within it; an inside profile
 * runs it inside and frees that same piece as a slug. They differ over which
 * side keeps the drawn dimension, not over what comes loose. Excluding inside
 * profiles — on the reasoning that a bore's slug is waste — only suppressed the
 * true case: a slug is waste when nothing is inside it, and when something IS
 * (a large opening, machined afterwards) that work lands on a free piece. Found
 * by mutation: the exclusion could be deleted with every test still green.
 */
function checkCutFreeBeforeFinish(doc: CADDocument): LintFinding[] {
  const machinable = doc.entities.filter((e) => isMachinable(doc, e));
  const liveIds = new Set(machinable.map((e) => e.id));
  // Keyed, not scanned: this is read once per entity of every later op, for
  // every loop of every cutout, so a linear find here is three loops deep.
  const byId = new Map(machinable.map((e) => [e.id, e]));
  const out: LintFinding[] = [];
  /** The finding already raised for an op pair, so a second loop of the same
   *  cutout widens its highlight instead of adding another row. */
  const pairs = new Map<string, LintFinding>();

  const stock = { thickness: doc.stockThickness, isLaser: isLaser(doc.machineKind) };
  const freesWhatIsInside = (op: CAMOperation): boolean => seversOutline(op, stock);

  for (let i = 0; i < doc.operations.length; i++) {
    const freeing = doc.operations[i];
    if (!freesWhatIsInside(freeing)) continue;
    if (!freeing.entityIds.some((id) => liveIds.has(id))) continue; // emits nothing

    for (const set of nominalSets(doc, freeing)) {
      const own = new Set(set.ids);
      for (let j = i + 1; j < doc.operations.length; j++) {
        const later = doc.operations[j];
        // All three ways an op names geometry, not just `entityIds`. A pocket
        // picked by flood-fill has none of those and carries its target in
        // `regions` — and a pocket is precisely the thing that has to run before
        // the outline is severed, so reading `entityIds` alone made the check
        // blind to its own commonest case.
        const stranded = strandedIn(doc, set, own, later, byId);
        if (stranded.length === 0) continue;

        // Held by tabs only if they are still there: cut off by a last lap,
        // they hold nothing once the outline is done.
        const tabbed = tabsStayOn(freeing.tabs);
        // One finding per PAIR of operations. A cutout naming five panels is one
        // mistake, not five: the finger box reported its groove pocket four
        // times over, which is the kind of noise that gets a check switched off.
        const pair = `${freeing.id}>${later.id}`;
        const hit = [...set.ids, ...stranded.map((e) => e.id)];
        const seen = pairs.get(pair);
        if (seen) {
          for (const id of hit) if (!seen.entityIds?.includes(id)) seen.entityIds?.push(id);
          continue;
        }
        const finding: LintFinding = {
          code: "cut-free-before-finish",
          i18nKey: tabbed ? "cut-free-before-finish-tabbed" : "cut-free-before-finish-free",
          severity: tabbed ? "warning" : "error",
          message: tabbed
            ? `"${later.name}" runs after "${freeing.name}" has cut this part out, so it machines ` +
              "a part held only by its tabs — it can flex, chatter, or snap a tab loose. " +
              "Cutting the outline is the last step — move it after the operations that work inside it."
            : `"${later.name}" runs after "${freeing.name}" has already cut this part free, so it ` +
              "machines a part nothing is holding: it can spin, lift, or drop through the bed. " +
              "Cutting the outline is the last step — move it after the operations that work inside it.",
          params: { later: later.name, freeing: freeing.name },
          entityIds: hit,
          opId: later.id,
        };
        pairs.set(pair, finding);
        out.push(finding);
      }
    }
  }
  return out;
}

/** A bounds rectangle as a polygon. Deliberately coarser than the geometry: a
 *  box fully inside the freed shape is inside it however the shape is drawn,
 *  and erring toward under-reporting is the right direction for a check that
 *  can raise an error. */
function boundsPolygon(b: Bounds): Vec2[] {
  return [
    { x: b.min.x, y: b.min.y },
    { x: b.max.x, y: b.min.y },
    { x: b.max.x, y: b.max.y },
    { x: b.min.x, y: b.max.y },
  ];
}

interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function boxOf(paths: Vec2[][]): Box {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const path of paths)
    for (const p of path) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  return { minX, minY, maxX, maxY };
}

/** Closed boxes: two that only touch along an edge still "overlap", so the
 *  clip still decides that case. Only boxes with clear space between them,
 *  which can share no area at all, are ruled out. */
function boxesOverlap(a: Box, b: Box): boolean {
  return a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;
}

/**
 * Whether loop `v` is a slot of the part `outline` draws, run out past both its
 * ends so they come out square (a T-track's): only ever pocketed, and past the
 * part by no more than half its own width. The same measure as {@link slotOverrun},
 * from the part's edges instead of the stock's.
 */
function isRunOffSlot(doc: CADDocument, outline: Vec2[][], v: { ids: string[]; verts: Vec2[] }): boolean {
  const extent = (b: Box) => ({ min: { x: b.minX, y: b.minY }, max: { x: b.maxX, y: b.maxY } });
  const part = extent(boxOf(outline));
  const slot = extent(boxOf([v.verts]));
  if (!runsThrough(part, slot)) return false;
  const along = slot.min.x < part.min.x ? "x" : "y";
  const across = along === "x" ? "y" : "x";
  const over = Math.max(part.min[along] - slot.min[along], slot.max[along] - part.max[along]);
  if (over > (slot.max[across] - slot.min[across]) / 2 + EPS) return false;
  const cutBy = doc.operations.filter((op) => op.entityIds.some((id) => v.ids.includes(id)));
  return cutBy.length > 0 && cutBy.every((op) => op.type === "pocket");
}

function checkProfileCollision(doc: CADDocument): LintFinding[] {
  return profileCollisionFindings(doc, doc.operations);
}

/**
 * The entities pre-flight's `profile-collision` error names: each cut that
 * reaches into a neighbour, and the neighbour. What the re-nest prompt asks
 * after a rebuild grew a nested part (cam/nest/outgrown.ts). The same check
 * export runs, so the prompt and pre-flight cannot disagree about a collision.
 */
export function profileCollisionIds(doc: CADDocument): Set<string> {
  const hit = profileCollisionFindings(doc, doc.operations).find(
    (f) => f.code === "profile-collision",
  );
  return new Set(hit?.entityIds ?? []);
}

/** One cut that goes into the shape beside it. */
export interface CutInto {
  /** The shapes cut round, and the shape the cut goes into. */
  cutIds: string[];
  intoIds: string[];
  /** The material it would take out of that shape. */
  area: Vec2[][];
  /** How far apart the two are, and how far apart they have to be, mm. */
  gap: number;
  needs: number;
}

/** Each cut pre-flight's `profile-collision` error is about, with where it lands. */
export function profileCutInto(doc: CADDocument): CutInto[] {
  const cuts: CutInto[] = [];
  profileCollisionFindings(doc, doc.operations, cuts);
  return cuts;
}

/**
 * WARNING: parts in one outside profile nested further apart than the cut
 * needs, but closer than two cuts.
 *
 * At exactly one cut apart (the tool diameter plus any finishing allowance)
 * neighbouring parts share a single cut line. Under that is `profile-collision`'s
 * error. Between one cut and two, the cutter goes down the strip between them
 * twice, overlapping itself: the second pass gains nothing, the parts take more
 * sheet than they need, and each pass eats part of the tabs the other leaves.
 * Nothing is damaged, which is why this is a warning: tighten the gap to one cut.
 *
 * Only parts that face each other: two that meet corner to corner have no strip
 * between them to cut twice, and no gap setting would bring them closer.
 *
 * Within one operation only. That is how a nest is cut, and comparing every
 * part against every other on a big sheet is the cost pre-flight cannot afford:
 * pairs are measured only when their boxes are within two cuts of each other.
 */
function checkProfileGapNearlyShared(doc: CADDocument): LintFinding[] {
  const machinable = doc.entities.filter((e) => isMachinable(doc, e));
  const liveIds = new Set(machinable.map((e) => e.id));
  const out: LintFinding[] = [];
  for (const op of doc.operations) {
    if (op.type !== "profile" || op.side !== "outside") continue;
    if (!op.entityIds.some((id) => liveIds.has(id))) continue;
    const eff = resolveOpTool(op, doc.tools);
    const d = eff.diameter;
    if (!(d > 0)) continue;
    const cut = d + finishAllowance(eff);
    const sets = nominalSets(doc, op).filter((s) => s.paths[0]?.length);
    const boxes = sets.map((s) => {
      const xs = s.paths[0].map((p) => p.x);
      const ys = s.paths[0].map((p) => p.y);
      return {
        min: { x: Math.min(...xs), y: Math.min(...ys) },
        max: { x: Math.max(...xs), y: Math.max(...ys) },
      };
    });
    const gaps: number[] = [];
    const ids = new Set<string>();
    for (let i = 0; i < sets.length; i++) {
      for (let j = i + 1; j < sets.length; j++) {
        const a = boxes[i],
          b = boxes[j];
        const dx = Math.max(0, a.min.x - b.max.x, b.min.x - a.max.x);
        const dy = Math.max(0, a.min.y - b.max.y, b.min.y - a.max.y);
        if (Math.hypot(dx, dy) >= 2 * cut) continue;
        // Apart both ways: they meet corner to corner, with no strip between them.
        // Four parts one cut apart always leave two such pairs, at √2 cuts.
        if (dx > EPS && dy > EPS) continue;
        // One part inside another is a hole, not a neighbour: profile-outside-hole's.
        if (enclosedBy(sets[j].paths, sets[i].paths[0]) || enclosedBy(sets[i].paths, sets[j].paths[0]))
          continue;
        // Measured edge to edge. clearanceTo needs an overlap to have some area,
        // and where two corners meet it read 6mm as 6.11mm and warned about it.
        const gap = ringGap(sets[i].paths, [sets[j].paths[0]], 2 * cut);
        // Room for parts placed by hand or by an older nest, a few hundredths
        // over one cut or under two.
        if (gap <= cut + 0.05 || gap >= 2 * cut - 0.05) continue;
        gaps.push(gap);
        for (const id of [...sets[i].ids, ...sets[j].ids]) ids.add(id);
      }
    }
    if (gaps.length === 0) continue;
    const lo = r(Math.min(...gaps)),
      hi = r(Math.max(...gaps));
    // The gap to set, rounded UP: rounded to nearest, a 3.175mm cut read
    // "set the gap to 3.17mm", which is itself a collision.
    const setTo = r(Math.ceil(cut * 100 - 1e-6) / 100);
    const gapText = lo === hi ? `${lo}mm` : `${lo}–${hi}mm`;
    const count = gaps.length;
    out.push({
      code: "profile-gap-nearly-shared",
      severity: "warning",
      message:
        `"${op.name}": ${count} ${count === 1 ? "pair" : "pairs"} of parts ${count === 1 ? "is" : "are"} ` +
        `${gapText} apart. That is more than the ${setTo}mm this cut needs but less than two cuts, ` +
        "so the cutter goes down the strip between them twice, overlapping itself, and each pass " +
        `eats into the other part's tabs. Set the gap to ${setTo}mm: the parts then share one cut line ` +
        "and use less sheet.",
      params: { name: op.name, count, gaps: gapText, cut: setTo },
      entityIds: [...ids],
      opId: op.id,
    });
  }
  return out;
}

/**
 * The hole finding for ONE outside profile, or null: what the Add Toolpath dialog asks while the
 * operation is still being built. The dialog's op is not in `doc.operations` (and a new one does not
 * exist at all), so, like `checkOpMachinability`, this takes a probe built from the live dialog
 * state. It is the same check export runs, so the sentence under the shape list and the one in the
 * export dialog cannot disagree.
 */
export function profileHoleFinding(doc: CADDocument, op: CAMOperation): LintFinding | null {
  return profileCollisionFindings(doc, [op]).find((f) => f.code === "profile-outside-hole") ?? null;
}

/**
 * The gap finding for ONE toolpath, or null: what the toolpath dialog asks while the operation is
 * still being built, for the same reason as {@link profileHoleFinding}.
 */
export function outlineGapFinding(doc: CADDocument, op: CAMOperation): LintFinding | null {
  return outlineGapFindings(doc, [op])[0] ?? null;
}

/**
 * An outline that looks closed and is not.
 *
 * Its ends miss each other by less than the cutter's width, so on screen it is a shape, and to the
 * toolpath it is an open line. A milled Profile then takes "outside" to mean LEFT of that line,
 * which is as likely as not to be inside the part: the v3 benchmark cut an imported part 1.5 mm
 * under size all round, and its slots a bit's width over, with pre-flight clean. That is an ERROR.
 *
 * Everything that only cuts closed shapes (a pocket, a V-carve, a chamfer's lines, a laser's profile)
 * leaves the outline out instead. Nothing is spoiled, so that is a WARNING.
 *
 * On the line there is nothing to say: the cut runs where it was drawn either way.
 */
function outlineGapFindings(doc: CADDocument, ops: readonly CAMOperation[]): LintFinding[] {
  const byId = new Map(doc.entities.map((e) => [e.id, e] as const));
  const out: LintFinding[] = [];
  for (const op of ops) {
    const sided = op.type === "profile" && op.side !== "on";
    if (!sided && op.type !== "pocket" && op.type !== "vcarve" && op.type !== "chamfer") continue;
    const ents = op.entityIds
      .map((id) => byId.get(id))
      .filter((e): e is Entity => !!e && isMachinable(doc, e));
    const maxGap = Math.max(1, doc.isLaser ? 0 : resolveOpTool(op, doc.tools).diameter || 0);
    const found = nearlyClosedOutlines(ents, maxGap);
    if (found.length === 0) continue;
    const count = found.length;
    const one = count === 1;
    const gap = r(Math.max(0.01, ...found.map((f) => f.gap)));
    const wrongSide = sided && !doc.isLaser;
    const what = one
      ? `${count} outline looks closed but has a gap of ${gap}mm in it`
      : `${count} outlines look closed but have gaps of up to ${gap}mm in them`;
    out.push({
      code: "outline-gap",
      severity: wrongSide ? "error" : "warning",
      message: wrongSide
        ? `"${op.name}": ${what}. The cutter follows ${one ? "it as an open line" : "them as open lines"}, ` +
          `which ${one ? "has" : "have"} no inside or outside, so the cut can land inside the part. Drag one end onto the ` +
          "other to close the gap."
        : `"${op.name}": ${what}. This toolpath only cuts closed shapes, so ${one ? "it is" : "they are"} ` +
          "left out. Drag one end onto the other to close the gap.",
      ...(wrongSide ? {} : { i18nKey: "outline-gap-skipped" }),
      params: { name: op.name, count, gap },
      entityIds: [...new Set(found.flatMap((f) => f.gapIds))],
      ...(op.id === "__reachProbe__" ? {} : { opId: op.id }),
    });
  }
  return out;
}

/**
 * Profile collisions for `ops`, in two voices.
 *
 * A shape that sits INSIDE another and is picked for an OUTSIDE profile is a hole being cut the wrong
 * way round: the cutter runs around it, leaves it as a loose plug, and machines away the plate beside
 * it. It is also the very first thing a newcomer does. Import a plate with two holes, press Add
 * Toolpath (everything is selected, and the default is Profile (outside)), and export: the generic
 * collision error said "sweeps through rectangle ... space the geometry, cut the parts in separate
 * setups, or profile with a smaller tool", and none of those is the fix. The fix is a toolpath of
 * their own with Profile (inside). Same severity as before (an error); only the diagnosis changes.
 */
function profileCollisionFindings(
  doc: CADDocument,
  ops: readonly CAMOperation[],
  cuts?: CutInto[],
): LintFinding[] {
  const machinable = doc.entities.filter((e) => isMachinable(doc, e));
  const victims = collectClosedLoops(machinable);
  if (victims.length === 0) return [];
  const victimBoxes = victims.map((v) => boxOf([v.verts]));
  const liveIds = new Set(machinable.map((e) => e.id));

  const problems: string[] = [];
  // Kept in lockstep with `problems` — see the dedup note below.
  const items: NonNullable<LintFinding["items"]> = [];
  const ids = new Set<string>();
  /** Per operation: the shapes cut round the wrong side of a hole, and what they sit inside. */
  const holes = new Map<
    string,
    { op: CAMOperation; sets: Set<string>; inside: Set<string>; ids: Set<string> }
  >();

  for (const op of ops) {
    if (op.type !== "profile") continue;
    // No machinable target = no toolpath emitted at all, so nothing sweeps.
    // `checkHiddenGeometry` is what reports that, and reporting a collision for
    // a cut that does not exist would be a second, misleading voice.
    if (!op.entityIds.some((id) => liveIds.has(id))) continue;

    const eff = resolveOpTool(op, doc.tools);
    const toolR = eff.diameter / 2;
    if (!(toolR > 0)) continue;
    // On the line the cutter straddles the line: it reaches one radius either
    // side of it, and there is no finishing allowance (no wall to finish).
    const onLine = op.side === "on";
    const reach = onLine ? toolR : 2 * toolR + finishAllowance(eff);

    for (const set of nominalSets(doc, op)) {
      const own = new Set(set.ids);
      const swept = onLine
        ? subtractPolygonSets(
            offsetPolygons(set.paths, reach, SWEEP_ROUND),
            offsetPolygons(set.paths, -reach, SWEEP_ROUND),
          )
        : op.side === "outside"
          ? subtractPolygonSets(offsetPolygons(set.paths, reach, SWEEP_ROUND), set.paths)
          : subtractPolygonSets(set.paths, offsetPolygons(set.paths, -reach, SWEEP_ROUND));
      if (swept.length === 0) continue;
      const sweptBox = boxOf(swept);

      for (const [i, v] of victims.entries()) {
        // Every branch below ends in `continue` when the sweep and the victim
        // share no area, so a victim whose box misses the sweep's box is settled
        // here without a clip. On a nest that is nearly every pair: each part was
        // clipped against every loop on the sheet, and pre-flight took seconds.
        if (!boxesOverlap(sweptBox, victimBoxes[i])) continue;
        if (v.ids.some((id) => own.has(id))) continue; // the op's own geometry
        // The inside branch's counterpart to subtracting `nominal` above. An
        // inside sweep is an annulus lying, by construction, strictly within the
        // op's own outline, so ANY loop enclosing that outline encloses the whole
        // band — and a plain area test reports the plate a bore is cut into as
        // the bore's victim, every time. That is the same "fires on every drilled
        // plate" failure the outside branch is guarded against, reached from the
        // other side. A loop that contains the cut is the material the cut is a
        // feature OF, not a neighbour it damages; one contained BY the cut (a
        // part parked in the middle of a ring) is still a victim and still fires.
        // On the line the band straddles the outline, so the plate around it is
        // excused for the same reason as an inside cut's.
        if (op.side !== "outside" && enclosedBy(set.paths, v.verts)) continue;
        // The part's own slot, run out past its edges: what the cut meets there is waste.
        if (op.side === "outside" && isRunOffSlot(doc, set.paths, v)) continue;
        const hit = intersectPolygonSets(swept, [v.verts]);
        const area = hit.reduce((a, p) => a + polyArea(p), 0);
        if (area <= SWEEP_TOUCH_AREA) continue;
        if (op.side === "outside" && enclosedBy(set.paths, v.verts)) {
          // A hole cut the wrong way round, not a neighbour too close: say that instead.
          const h = holes.get(op.id) ?? { op, sets: new Set(), inside: new Set(), ids: new Set() };
          h.sets.add(set.ids.join(","));
          h.inside.add(v.ids.map((id) => doc.entities.find((e) => e.id === id)?.type ?? id).join(" + "));
          for (const id of set.ids) h.ids.add(id);
          for (const id of v.ids) h.ids.add(id);
          holes.set(op.id, h);
          continue;
        }
        // The clearance the victim actually has: the smallest inflation of the
        // nominal outline that first touches it. Bisected rather than measured
        // point-to-point, so it is the same offset arithmetic the cut uses and
        // stays right for a concave neighbour a nearest-vertex distance would
        // read too generously.
        // On the line a victim can sit on either side: measure toward it.
        const towards = onLine
          ? enclosedBy([v.verts], set.paths[0] ?? [])
            ? -1
            : 1
          : op.side === "outside"
            ? 1
            : -1;
        const gap = clearanceTo(set.paths, v.verts, towards, reach);
        if (gap >= reach - SWEEP_GRAZE_MM) continue;
        cuts?.push({ cutIds: [...set.ids], intoIds: [...v.ids], area: hit, gap, needs: reach });
        const names = v.ids.map((id) => doc.entities.find((e) => e.id === id)?.type ?? id);
        problems.push(
          `"${op.name}" (⌀${r(eff.diameter)}mm, ${op.side}) sweeps through ${names.join(", ")}, ` +
            `which needs ${r(reach)}mm of clearance from that outline and has ${r(gap)}mm`,
        );
        items.push({
          key: "profile-collision-item",
          params: {
            name: op.name,
            diameter: r(eff.diameter),
            side: op.side,
            names: names.join(", "),
            reach: r(reach),
            gap: r(gap),
          },
        });
        for (const id of set.ids) ids.add(id);
        for (const id of v.ids) ids.add(id);
      }
    }
  }
  const holeFindings: LintFinding[] = [...holes.values()].map((h) => {
    const names = [...h.inside].join(", ");
    const count = h.sets.size;
    return {
      code: "profile-outside-hole",
      severity: "error",
      message:
        count > 1
          ? `"${h.op.name}": ${count} picked shapes sit inside ${names}. An outside profile cuts ` +
            `around each of them and leaves them as loose plugs, and the cutter machines away part ` +
            `of the ${names} next to them. To cut them as holes, use Profile (inside) in a ` +
            `toolpath of their own, apart from the outline.`
          : `"${h.op.name}": ${count} picked shape sits inside ${names}. An outside profile cuts ` +
            `around it and leaves it as a loose plug, and the cutter machines away part of the ` +
            `${names} next to it. To cut it as a hole, use Profile (inside) in a toolpath of its ` +
            `own, apart from the outline.`,
      params: { name: h.op.name, count, names },
      entityIds: [...h.ids],
      opId: h.op.id === "__reachProbe__" ? undefined : h.op.id,
    };
  });
  if (problems.length === 0) return holeFindings;

  // One sentence per DISTINCT problem. An op naming several shapes reports once
  // per shape, and where they share a victim at the same clearance those
  // sentences are word-for-word identical — two bores in one op produced the
  // same "sweeps through rectangle ... has 0mm" twice, with nothing to tell the
  // reader which bore either referred to. Identical text carries no second
  // fact; different clearances still list separately, because those do.
  // `items` is deduped by the SAME rule, at the same indices, so a localized
  // reading drops exactly the sentences the English one drops — never a
  // different set, which independent dedup logic could not guarantee.
  const firstIndexOf = new Map<string, number>();
  problems.forEach((p, i) => {
    if (!firstIndexOf.has(p)) firstIndexOf.set(p, i);
  });
  const distinctIndices = [...firstIndexOf.values()];
  const distinct = distinctIndices.map((i) => problems[i]);
  const distinctItems = distinctIndices.map((i) => items[i]);

  return [
    {
      code: "profile-collision",
      severity: "error",
      message:
        `${distinct.join("; ")}. An outside profile cuts BESIDE the part, so it removes ` +
        `material a full tool diameter past the line you drew — the neighbouring geometry ` +
        `is machined away while the program posts clean and the preview looks right. ` +
        `Space the geometry to the clearance named above, cut the parts in separate ` +
        `setups, or profile with a smaller tool.`,
      items: distinctItems,
      entityIds: [...ids],
    },
    ...holeFindings,
  ];
}

/**
 * The half of pre-flight that needs only the DOCUMENT — no posted program.
 *
 * Split out because these are the checks every file can afford. Posting is what
 * costs: a fine relief emits 100k+ lines and takes seconds, which is why the
 * import check used to skip such files entirely and hand back "no issues" for a
 * job nobody had looked at. These run regardless, so a file that is too
 * expensive to dry-run still gets told about a plug that cuts through its board,
 * a tool-number collision, geometry no tool can reach, or a profile that eats
 * the part beside it.
 *
 * The dividing line is mechanical: a check belongs here when it reads
 * `ctx.doc`, and in {@link lintGCode} when it reads the move stream.
 */
/**
 * WARNING: an area-clearing toolpath is loaded with a cutter that is not flat.
 *
 * `emitPocket` insets the boundary by `op.diameter / 2` and spaces its rows by
 * `stepoverMM(op)`. Neither reads `op.toolType` — so the program clears at the
 * cutter's NOMINAL width whatever shape it is. A V-bit or a ball-nose is only
 * that wide at its widest point; everywhere shallower it is narrower than the
 * pitch assumes, the rows stop overlapping, and the floor comes out ridged with
 * the walls short of the line.
 *
 * The guarding elsewhere runs the other way round entirely: `gcode.ts` refuses a
 * chamfer or a v-carve WITHOUT a V-bit. Nothing refused a pocket WITH one,
 * which is the half that posts valid G-code for the wrong part.
 *
 * WARNING, not error: setting the diameter to the bit's real width at the
 * intended depth makes the arithmetic right, so this is "check this", not "this
 * cannot run". A drill is not flagged — it does not clear an area, it makes
 * holes, and `emitDrill` never rasters rows.
 */
function checkAreaClearingTool(doc: CADDocument): LintFinding | null {
  const ROUND_TOOLS = new Set(["v-bit", "ball-nose", "tapered-ball-nose"]);
  const bad = doc.operations.filter(
    (op) => (op.type === "pocket" || op.type === "face") && ROUND_TOOLS.has(op.toolType),
  );
  if (bad.length === 0) return null;
  const names = bad.map((o) => `"${o.name}" (⌀${o.diameter}mm ${o.toolType})`).join(", ");
  return {
    code: "pocket-needs-flat-tool",
    severity: "warning",
    message:
      `${bad.length} area-clearing toolpath${bad.length > 1 ? "s" : ""} (${names}) ` +
      `${bad.length > 1 ? "are" : "is"} loaded with a tool that is not flat-bottomed. ` +
      `The rows are spaced for the full ⌀ above, but a V-bit or ball-nose is only ` +
      `that wide at its widest point — shallower passes will not overlap, leaving ` +
      `ridges on the floor. Use an end mill, or set the diameter to the width the ` +
      `bit actually cuts at this depth.`,
    params: { count: bad.length, names },
    entityIds: bad.flatMap((o) => o.entityIds),
    opId: bad.length === 1 ? bad[0].id : undefined,
  };
}

/**
 * A pocket whose picked outlines include one that lies INSIDE another.
 *
 * Pick a rectangle and a circle inside it under "Pick the outlines yourself" and the program clears
 * the circle too: it is a second outline to pocket, not an island. Measured on the exported G-code
 * by sweeping the tool over the floor, 100% of the circle's area was cut, the same as with the
 * rectangle alone; pre-flight said nothing. That is the opposite of what every CAD package does
 * with a nested shape, and of what the help promised ("Island Detection: automatically detects and
 * preserves internal features").
 *
 * The pocket leaves a boss standing only when the inner shape is in `islandIds`, or the area was
 * chosen by flood fill (`regions`, where anything enclosed is an island automatically, so those
 * are skipped here). Making nesting imply an island would change what a saved file cuts, a silent
 * migration, so this reports the mismatch instead. WARNING, not error: clearing a nested shape is
 * sometimes meant (two pockets, one inside the other), and the dialog's own answer is one setting.
 *
 * Nesting means EVERY vertex of the inner loop is inside the outer one: a circle that crosses the
 * edge overlaps, which the pocket handles as one merged region, and is not reported.
 */
function checkPocketNestedOutlines(doc: CADDocument): LintFinding[] {
  const findings: LintFinding[] = [];
  const loops = collectClosedLoops(doc.entities);
  for (const op of doc.operations) {
    if (op.type !== "pocket" || op.regions?.length) continue;
    const picked = new Set(op.entityIds);
    const islands = new Set(op.islandIds ?? []);
    const outlines = loops.filter(
      (L) => L.ids.length > 0 && L.ids.every((id) => picked.has(id) && !islands.has(id)),
    );
    const nested = outlines.filter((inner) =>
      outlines.some(
        (outer) => outer !== inner && inner.verts.every((v) => pointInPolygon(v, outer.verts)),
      ),
    );
    if (nested.length === 0) continue;
    const many = nested.length > 1;
    findings.push({
      code: "pocket-nested-outline",
      severity: "warning",
      message:
        `"${op.name}": ${nested.length} picked outline${many ? "s lie" : " lies"} inside ` +
        `${many ? "other picked outlines" : "another picked outline"}, so ` +
        `${many ? "they are" : "it is"} cleared too instead of being left standing as ` +
        `${many ? "islands" : "an island"}. To leave ${many ? "them" : "it"} standing, set ` +
        `"What to cut" to "Click inside an area (flood fill)" and click between the shapes.`,
      params: { name: op.name, count: nested.length },
      entityIds: nested.flatMap((L) => L.ids),
      opId: op.id,
    });
  }
  return findings;
}

/**
 * The circles of a Drill toolpath that a bit `tool` mm wide would not make to size, and that
 * nothing else in the job brings to size. Also what decides whether an end mill put on a Drill
 * toolpath turns it into a Profile (cam/quickEdit.ts), so the list and pre-flight agree.
 */
export function holesNotOfSize(
  doc: CADDocument,
  op: CAMOperation,
  tool: number,
): { id: string; diameter: number }[] {
  const TOL = 0.1; // mm, on the diameter
  const holes: { id: string; diameter: number }[] = [];
  for (const id of op.entityIds) {
    const e = doc.entities.find((x) => x.id === id);
    if (!(e instanceof CircleEntity) || e.isConstruction) continue;
    const diameter = Math.round(e.radius * 2 * 100) / 100;
    if (Math.abs(diameter - tool) <= TOL) continue;
    // A thread is cut in the hole this drill leaves, and does not bring it to size.
    if (doc.operations.some((o) => o.id !== op.id && o.type !== "thread" && o.entityIds.includes(id))) continue;
    holes.push({ id, diameter });
  }
  return holes;
}

/**
 * A Drill toolpath whose circles are not the tool's size.
 *
 * Drill plunges once at the CENTRE of each circle, so the hole is as wide as the TOOL, whatever the
 * circle's size. Found drilling a 10 mm circle with the default 6 mm tool: one plunge at the centre
 * (G0 X70 Y90, G1 Z-12), a 6 mm hole, and pre-flight said nothing. The circle looks exactly like the
 * hole it is about to be, which is why nothing in the drawing hints at it. A circle SMALLER than the
 * tool gives a hole bigger than drawn, which is the same fault the other way round.
 *
 * WARNING, not error: drilling a smaller pilot hole at each circle and cutting it to size afterwards
 * is ordinary, and so is using circles as drilling marks. So a circle that another toolpath in the job
 * also names is left alone (the pilot-then-bore case), and 0.1 mm either way is allowed for drawn
 * numbers that are not exact. The library tool's diameter is used when the operation has one: the
 * number stored on the operation can be stale.
 *
 * The finding offers a one-click fix for the circles BIGGER than the tool when that tool is an end
 * mill: move them into a Profile (inside), which circles the bit round each hole to cut it to size.
 * Not for a smaller circle (no bit cuts a hole smaller than itself), and not for a twist drill or
 * any other bit that cannot cut with its side.
 */
function checkDrillSizeMismatch(doc: CADDocument): LintFinding[] {
  const findings: LintFinding[] = [];
  for (const op of doc.operations) {
    if (op.type !== "drill") continue;
    const resolved = resolveOpTool(op, doc.tools);
    const tool = resolved.diameter;
    const holes = holesNotOfSize(doc, op, tool);
    if (holes.length === 0) continue;
    const off = holes.map((h) => h.diameter);
    const ids = holes.map((h) => h.id);
    const bigger = holes.filter((h) => h.diameter > tool).map((h) => h.id);
    const sizes = [...new Set(off)]
      .sort((a, b) => a - b)
      .map((d) => `⌀${d}mm`)
      .join(", ");
    const many = off.length > 1;
    findings.push({
      code: "drill-size-mismatch",
      severity: "warning",
      message: many
        ? `"${op.name}": ${off.length} picked circles (${sizes}) are not the ⌀${tool}mm of this ` +
          `toolpath's tool, and a drill makes a hole as wide as the tool, not as wide as the circle. ` +
          `Use matching tools, or cut those holes to size with Profile (inside).`
        : `"${op.name}": 1 picked circle is ${sizes}, but this toolpath drills with a ⌀${tool}mm ` +
          `tool, so it makes a ⌀${tool}mm hole, not the size drawn. Use a ${sizes} tool, or cut ` +
          `the hole to size with Profile (inside).`,
      params: { name: op.name, count: off.length, tool, sizes },
      entityIds: ids,
      opId: op.id,
      ...(bigger.length > 0 && resolved.toolType === "end-mill"
        ? { fix: { kind: "drill-to-profile-inside" as const, opId: op.id, entityIds: bigger } }
        : {}),
    });
  }
  return findings;
}

/**
 * A hole drilled to the bottom of the stock whose drill stops with its point there.
 *
 * The hole is then a cone at the underside: a 5.5 mm drill leaves the last 1.65 mm
 * narrower than the screw it is for. Every such hole was made that way before
 * `drillTipThrough` existed, and an old file is not changed on its own, because the
 * cut goes into whatever is under the stock. So it is said, with the fix to click.
 *
 * WARNING, and not for a hole another toolpath brings to size, nor for one that stops
 * short of the bottom: that is a blind hole, where the cone is what was asked for.
 */
function checkDrillPointShort(doc: CADDocument): LintFinding[] {
  if (doc.isLaser || doc.isRotary || doc.isTufting) return [];
  const TOL = 0.1; // mm, on the depth
  const findings: LintFinding[] = [];
  for (const op of doc.operations) {
    if (op.type !== "drill") continue;
    const resolved = resolveOpTool(op, doc.tools);
    if (Math.abs(resolved.depth) < doc.stockThickness - EPS) continue;
    const short = doc.stockThickness - (holeDepth(resolved) ?? Infinity);
    if (!(short > TOL)) continue;
    const ids = op.entityIds.filter(
      (id) =>
        doc.entities.some((e) => e.id === id && e instanceof CircleEntity && !e.isConstruction) &&
        !doc.operations.some((o) => o !== op && o.type !== "thread" && o.entityIds.includes(id)),
    );
    if (ids.length === 0) continue;
    findings.push({
      code: "drill-point-short",
      severity: "warning",
      message:
        `"${op.name}": the drill stops with its point at the bottom of the stock, so the last ${r(short)}mm ` +
        `of the hole is narrower than ⌀${r(resolved.diameter)}mm. Turn on "Drill tip through bottom" to make it ` +
        `full width all the way; the point then goes into the spoilboard.`,
      params: { name: op.name, short: r(short), tool: r(resolved.diameter) },
      entityIds: ids,
      opId: op.id,
      fix: { kind: "drill-tip-through", opId: op.id },
    });
  }
  return findings;
}

/**
 * A rotary toolpath whose shape runs further around the cylinder than one full turn.
 *
 * On a flat job a shape that runs off the stock is an ERROR ("N moves travel outside the stock"). A
 * rotary job had no such check in the direction that matters: the wrapped axis leaves the program as
 * `A` degrees, which the move parser does not read, so `out-of-bounds` sees every move at one fixed
 * position along it. Drawn 180 mm round a 157 mm circumference, a rectangle exported as A0 to A442
 * with pre-flight silent, and the cutter laps over its own start. (The length direction was always
 * caught, so only half of the stock box was guarded.) `validateRotary` looks at the canvas, which
 * New Project makes exactly one circumference tall, so it cannot see the design.
 *
 * WARNING, not error, and only for shapes that CLOSE on themselves (and text and pictures): a
 * spiral cut on purpose, such as the shipped rotary-spiral-dowel's helix, is an open path that runs
 * several turns without ever touching its own start, and that must stay quiet. A shape exactly one
 * circumference round (a label that goes all the way round) is allowed; so is one that crosses the
 * seam without being longer than a turn, because angles are cumulative and it simply wraps.
 */
function checkRotaryWrapOverlap(doc: CADDocument): LintFinding[] {
  if (!doc.isRotary) return [];
  const settings = doc.rotary ?? defaultRotarySettings(doc);
  if (!(settings.diameter > 0)) return []; // validateRotary already says so
  const circ = circumference(settings);
  const axis = settings.wrapAxis;
  const loops = collectClosedLoops(doc.entities);
  const findings: LintFinding[] = [];
  for (const op of doc.operations) {
    const picked = new Set(opTargetEntityIds(op));
    let lo = Infinity;
    let hi = -Infinity;
    const take = (v: number) => {
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    };
    for (const L of loops) {
      if (L.ids.length === 0 || !L.ids.every((id) => picked.has(id))) continue;
      for (const v of L.verts) take(axis === "y" ? v.y : v.x);
    }
    for (const e of doc.entities) {
      if (!(e instanceof RasterImageEntity) || e.isConstruction || !picked.has(e.id)) continue;
      const b = e.bounds();
      take(axis === "y" ? b.min.y : b.min.x);
      take(axis === "y" ? b.max.y : b.max.x);
    }
    const span = hi - lo;
    if (!(span / circ > 1.0001)) continue;
    findings.push({
      code: "rotary-wrap-overlap",
      severity: "warning",
      message:
        `"${op.name}": this shape runs ${r(span)} mm around the cylinder, but one full turn is only ` +
        `${r(circ)} mm (⌀${r(settings.diameter)} mm). The shape goes ${r(wrapAngleDeg(span, settings))}° ` +
        `round and laps over its own start, so the same strip is cut twice. Make the shape ` +
        `${r(circ)} mm or less around the cylinder, or use a larger diameter. ` +
        `(A deliberate spiral is fine — ignore this.)`,
      params: {
        name: op.name,
        span: r(span),
        circ: r(circ),
        dia: r(settings.diameter),
        deg: r(wrapAngleDeg(span, settings)),
      },
      entityIds: [...picked],
      opId: op.id,
    });
  }
  return findings;
}

export function lintDocument(ctx: LintContext): LintFinding[] {
  const doc = ctx.doc;
  if (!doc) return [];
  // A tufting gun removes no material, so there is no stock model to measure.
  if (ctx.machineKind === "tufting") return lintDocumentFast(ctx);
  const findings: (LintFinding | null)[] = [...lintDocumentFast(ctx)];
  {
    // One measurement of the in-process stock, shared by both checks: it walks
    // the whole program's height field, so asking twice would rasterize twice.
    // A laser job never reads it — every start depth there is caught as
    // unsupported before the floor matters, and a beam cannot air-cut — so it
    // is not measured at all.
    const floors = isLaser(ctx.machineKind)
      ? new Map<string, OpFloor>()
      : opStockFloors(doc.operations, doc);
    findings.push(...checkStartDepth(doc, floors));
    findings.push(...checkAirCut(doc, floors));
  }
  // Also rasterizes: `reliefFinishRemaining` builds the surface left after
  // roughing to see how deep a bite the finish actually takes. Measured 216ms on
  // the bundled medallion and 36 SECONDS on the same model at 0.05mm rows.
  findings.push(checkReliefEngagement(doc));
  return findings.filter((f): f is LintFinding => f !== null);
}

/**
 * The document checks that need NO in-process stock model — the half that is
 * affordable on any file at all.
 *
 * The dividing line is RASTERIZING: `opStockFloors` walks the whole program's
 * height field, and `reliefFinishRemaining` builds the surface roughing leaves.
 * Both are tens of milliseconds on an ordinary job and tens of SECONDS on a
 * relief at a fine row spacing (measured: floors 299ms -> 83s and engagement
 * 216ms -> 36s, going from 0.6mm to 0.05mm rows), so they belong on the same
 * side of the budget as posting.
 *
 * Getting this line wrong is not a style question — the first cut of this split
 * left the engagement check on the cheap side, which re-imposed 36 seconds on
 * exactly the files the budget exists to protect.
 * Everything here reads op fields and geometry directly, which is why a file too
 * expensive to dry-run can still be told about a plug that cuts through its
 * board, a tool-number collision, or a profile that eats the part beside it.
 */
export function lintDocumentFast(ctx: LintContext): LintFinding[] {
  const doc = ctx.doc;
  if (!doc) return [];
  const findings: (LintFinding | null)[] = [];

  findings.push(checkWrongHeadOps(doc));
  findings.push(...checkUnknownOps(doc));
  // Every other document check here reasons about tools, depths and material;
  // a tufting job has none of those. The ones that don't still apply.
  if (ctx.machineKind === "tufting") {
    findings.push(checkEmptyOps(doc));
    findings.push(checkHiddenGeometry(doc));
    return findings.filter((f): f is LintFinding => f !== null);
  }

  // Empty-toolpath is doc-level and machine-agnostic (an empty cut/engrave on a
  // laser cuts nothing too); the move stream can't see it since it emits none.
  findings.push(checkEmptyOps(doc));
  findings.push(checkToolNumberCollision(ctx.job ?? doc));
  findings.push(checkRestToolMismatch(doc));
  findings.push(checkAreaClearingTool(doc));
  findings.push(...checkTabWidth(doc));
  findings.push(...checkTabsOnShallowCut(doc));
  findings.push(...checkDeeperThanPublished(doc));
  findings.push(...checkPocketNestedOutlines(doc));
  findings.push(...checkDrillSizeMismatch(doc));
  findings.push(...checkDrillPointShort(doc));
  findings.push(...checkThreads(doc));
  findings.push(...checkRotaryWrapOverlap(doc));
  findings.push(checkReliefPassMismatch(doc));
  findings.push(...checkInlayFit(doc));
  findings.push(...checkReliefThroughStock(doc));
  findings.push(checkReliefStepoverGap(doc));
  findings.push(checkSpoilboardMixed(doc));
  findings.push(...checkFaceRegions(doc));
  // Also machine-agnostic, and paired with machinable.ts — see that module.
  findings.push(checkHiddenGeometry(doc));
  findings.push(...checkOutgrownLayouts(doc));
  findings.push(...partProblems(doc));
  // Machine-agnostic too: a laser will happily burn a clamp.
  findings.push(checkMachinedFixture(doc));
  if (!isLaser(ctx.machineKind)) {
    // Geometry the ops' tools can't reach (silent at toolpath time — the offset
    // just swallows narrow features).
    findings.push(...checkMachinability(doc));
    // Milling-only for the reason in its header.
    findings.push(...checkProfileCollision(doc));
    findings.push(...checkProfileGapNearlyShared(doc));
  }
  // A beam needs a closed shape as much as a cutter does.
  findings.push(...outlineGapFindings(doc, doc.operations));
  // Machine-agnostic: a laser part drops through the bed the moment it is free,
  // which is worse than a milled one sitting in its own slot.
  findings.push(...checkCutFreeBeforeFinish(doc));

  return findings.filter((f): f is LintFinding => f !== null);
}

/**
 * ERROR: a word in the program whose value is not a number — `ZNaN`, `FNaN`,
 * `XInfinity`, `Sundefined`.
 *
 * Every other check reads numbers out of the program and so cannot see this:
 * `parseFloat("NaN")` is just a NaN they skip. A damaged value in a file (a
 * depth of `"abc"`, a lead-in written as `{}`) used to reach the program this
 * way, and a controller stops on the first such line with the cut half done.
 * Comments are left out: a `dia NaNmm` in a header comment is harmless, and
 * the motion it describes is where the finding belongs.
 */
function checkInvalidNumbers(gcode: string): LintFinding | null {
  const bad = /(?:^|[^A-Za-z])([A-Z])(-?NaN|-?Infinity|undefined|null)\b/;
  let first: { line: number; word: string } | null = null;
  let count = 0;
  const lines = gcode.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const code = lines[i].replace(/\(.*?\)/g, "").replace(/;.*$/, "");
    const m = bad.exec(code);
    if (!m) continue;
    count++;
    first ??= { line: i + 1, word: m[1] + m[2] };
  }
  if (!first) return null;
  return {
    code: "invalid-number",
    severity: "error",
    message:
      `The program has ${count} ${count === 1 ? "line" : "lines"} with a value that is not a number ` +
      `(first: "${first.word}" on line ${first.line}). A machine stops at that line with the cut half done. ` +
      "A setting in this design is not a number: check the toolpaths' and tools' values.",
    params: { count, word: first.word, line: first.line },
  };
}

/**
 * ERROR: inches (G20) or relative moves (G91) switched on and still on when a toolpath
 * starts. Every program is written in millimetres and absolute positions, so all of it is
 * then cut at the wrong size or in the wrong place. Only a custom program block (Machine
 * Settings) can do it: that goes in after the program's own G21 and G90.
 *
 * WARNING: a cut in such a block while one is on. Every check here reads the numbers as
 * millimetres and positions (cam/moveStream.ts), so none of them has checked that cut. A
 * rapid is let be: `G91`, `G0 Z10`, `G90` is an everyday lift.
 */
function checkProgramModes(gcode: string): LintFinding[] {
  if (!/G\s*0*(?:20|91)(?![\d.])/i.test(gcode)) return [];
  let inches = 0; // the line it was switched on at, or 0
  let relative = 0;
  let motion: number | null = null;
  let inToolpath = false;
  let unchecked: { line: number; code: string } | null = null;
  const lines = gcode.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const header = blockHeader(lines[i]);
    if (header) {
      inToolpath = header.op !== undefined;
      continue;
    }
    const words = lexWords(lines[i]);
    for (const { letter, value } of words) {
      if (letter !== "G") continue;
      if (value === 0 || value === 1 || value === 2 || value === 3) motion = value;
      else if (value === 20) inches ||= i + 1;
      else if (value === 21) inches = 0;
      else if (value === 91) relative ||= i + 1;
      else if (value === 90) relative = 0;
    }
    if ((!inches && !relative) || motion === null) continue;
    if (!words.some((w) => w.letter === "X" || w.letter === "Y" || w.letter === "Z")) continue;
    if (inToolpath) {
      const findings: LintFinding[] = [];
      if (inches)
        findings.push({
          code: "inches-left-on",
          severity: "error",
          line: inches,
          message:
            `Line ${inches} switches the program to inches (G20) and nothing switches it back, so every ` +
            "toolpath after it is cut 25.4 times its size. Add G21 at the end of that custom program block " +
            "(Machine Settings).",
          params: { line: inches },
        });
      if (relative)
        findings.push({
          code: "relative-left-on",
          severity: "error",
          line: relative,
          message:
            `Line ${relative} switches the program to relative moves (G91) and nothing switches it back, so ` +
            "every toolpath after it runs in the wrong place and at the wrong depth. Add G90 at the end of that " +
            "custom program block (Machine Settings).",
          params: { line: relative },
        });
      return findings;
    }
    if (motion !== 0)
      unchecked ??= { line: i + 1, code: [inches && "G20", relative && "G91"].filter(Boolean).join(" + ") };
  }
  if (!unchecked) return [];
  return [
    {
      code: "moves-not-checked",
      severity: "warning",
      line: unchecked.line,
      message:
        `Line ${unchecked.line} cuts while ${unchecked.code} is on (G20 is inches, G91 is relative moves). ` +
        "Pre-flight cannot follow that, so nothing here has checked where this cut goes or how deep. Check it " +
        "yourself, or write it in millimetres and absolute positions.",
      params: { line: unchecked.line, code: unchecked.code },
    },
  ];
}

/** What a plugin post's program is checked against. See {@link LintContext.postReference}. */
export interface PostReference {
  grbl: string;
  post: string;
}

export function lintGCode(gcode: string, ctx: LintContext): LintFinding[] {
  const order: Record<LintSeverity, number> = { error: 0, warning: 1 };
  const invalid = checkInvalidNumbers(gcode);
  // A tufting program is checked against the gun's own rules, never the mill's:
  // its Z is needle in/out, not a depth into stock.
  if (ctx.machineKind === "tufting") {
    return [
      ...lintTuftProgram(gcode, {
        bounds: ctx.bounds,
        machine: ctx.tufting ?? sanitizeTuftMachine(undefined),
      }),
      ...lintDocument(ctx),
      ...(invalid ? [invalid] : []),
    ].sort((a, b) => order[a.severity] - order[b.severity]);
  }
  const moves = parseMoves(gcode, ctx.zTop);
  const findings: (LintFinding | null)[] = [invalid];
  if (ctx.postReference) findings.push(...checkPostedProgram(ctx.postReference.grbl, gcode, ctx.postReference.post));

  // XY bounds apply to every machine; the Z-based checks are milling-only (a
  // laser has no Z axis — no plunge, no depth, no through-cut).
  findings.push(...checkProgramModes(gcode));
  findings.push(checkOutOfBounds(moves, ctx));
  findings.push(...lintDocument(ctx));
  if (!isLaser(ctx.machineKind)) {
    findings.push(checkRapidThroughStock(moves, ctx));
    findings.push(checkOverDeep(moves, ctx));
    findings.push(checkFastPlunge(moves, ctx));
    findings.push(...checkFeedAboveMachine(moves, ctx));
    findings.push(checkFixtures(moves, ctx));
    findings.push(checkBedTravel(moves, ctx));
    findings.push(checkMissingToolChange(gcode));
    findings.push(checkSpoilboardNoBed(gcode, ctx.doc));
    findings.push(...checkStockEdgeNothingSkipped(gcode));
    findings.push(checkAssumedToolChanger(gcode, ctx));
  }
  findings.push(...checkCutsNothing(gcode, ctx.doc, findings));

  return findings
    .filter((f): f is LintFinding => f !== null)
    .sort((a, b) => order[a.severity] - order[b.severity]);
}

/** Assemble a {@link LintContext} in emitted coordinates from the document. */
export function buildLintContext(
  doc: CADDocument,
  opts: {
    /** Machine travel envelope; omit/null to skip the fit check. */
    bed?: { width: number; height: number } | null;
    /** Highest retract the owner allows over a clamp; omit/null when unset. */
    clampCeiling?: number | null;
    /** The tool-change setting is a default, not the owner's answer. See {@link LintContext}. */
    toolChangerAssumed?: boolean;
    /** The machine's top speeds; omit/null when unset. */
    motion?: MachineMotion | null;
    /** Tufting only: the machine (Machine Settings). Absent = the defaults. */
    tufting?: Partial<TuftMachine>;
    /** A plugin post wrote the program: what to hold it to. */
    postReference?: PostReference;
  } = {},
): LintContext {
  const { ox, oy, zOffset } = resolveOrigin(doc);
  const { width, height } = stockFootprint(doc);
  // The stock's corner in CANVAS coordinates — (0,0) only for the legacy
  // "stock fills the work area" case. Since positioned StockRect shipped (the
  // workholding work), the blank can sit anywhere on a larger sheet (room for
  // clamps to overhang), so the bounds must be anchored at the stock's actual
  // corner, not canvas (0,0) — the same sx/sy resolveOrigin already folds into
  // ox/oy. Getting this wrong doesn't just shift the box: on the New Project
  // default (blank centred on a margin-padded sheet) it produced a false
  // "outside the stock" error on geometry that was safely inside on one edge,
  // while silently passing real off-stock moves on the opposite edge.
  const sx = doc.stockRect?.x ?? 0;
  const sy = doc.stockRect?.y ?? 0;
  // Fixture footprints shifted into emitted (post-origin) coords to match the moves.
  const fixtures: Fixture[] = emittedFixtures(doc, ox, oy);
  /**
   * A spoilboard surfacing program isn't measured against the stock. It cuts the
   * bed, with the workpiece off the machine and zero on the board's own corner,
   * so it spans the whole table on purpose — against the blank's bounds every
   * row reads as off-stock, and pre-flight failed a correct program with
   * "102 moves travel outside the stock. Check the toolpath fits."
   *
   * Only when that is the WHOLE program: mixing surfacing with cutting is
   * already an error of its own (checkSpoilboardMixed), and in that case the
   * stock bounds are the right thing to judge the cutting half by.
   */
  const bedOnly =
    doc.operations.length > 0 &&
    doc.operations.every((op) => op.type === "face" && op.faceTarget === "bed");
  const bedRect = opts.bed ?? null;

  return {
    bounds:
      bedOnly && bedRect
        ? { xMin: 0, xMax: bedRect.width, yMin: 0, yMax: bedRect.height }
        : {
            xMin: sx - ox,
            xMax: sx + width - ox,
            yMin: sy - oy,
            yMax: sy + height - oy,
          },
    zTop: zOffset,
    zBottom: zOffset - doc.stockThickness,
    fixtures,
    // A ROTARY job's wrapped axis is not bed travel, so the fit check must not
    // see it. On a laser rotary the wrap is emitted on an ordinary LINEAR word in
    // surface millimetres (cam/klein.ts "linear-substitute" — the rotary is wired
    // in place of that motor with steps/mm rescaled), so a large cylinder looks
    // like metres of travel while the axis just spins in place. On a mill rotary
    // the wrap becomes A/B degrees, which this parser doesn't read at all. Either
    // way the number would be meaningless, so skip the check rather than warn
    // about travel the machine never makes.
    bed: doc.isRotary ? null : (opts.bed ?? null),
    clampCeiling: opts.clampCeiling ?? null,
    edgeAllowance: edgeAllowances(doc),
    pointAllowance: pointAllowances(doc),
    toolChangerAssumed: opts.toolChangerAssumed ?? false,
    motion: opts.motion ?? null,
    machineKind: headOf(doc.machineKind),
    ...(doc.isTufting ? { tufting: sanitizeTuftMachine(opts.tufting) } : {}),
    ...(opts.postReference ? { postReference: opts.postReference } : {}),
    doc,
  };
}
