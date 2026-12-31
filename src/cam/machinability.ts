/**
 * Machinability pre-flight: detect geometry a too-large tool cannot reach.
 *
 * The toolpath layer fails SILENTLY here — `profilePolygon` returns [] when the
 * offset vanishes, and features narrower than the tool are simply swallowed by
 * the polygon offset (a 6 mm end mill on a module-2 gear posts clean G-code for
 * a toothless disc). Pockets at least leave a `; NOTE:` comment, but nobody
 * reads comments. This check surfaces both cases in the pre-flight dialog.
 *
 * It exists to guard USER-chosen tools and hand-built ops: generator-suggested
 * ops already clamp their tool to the narrowest feature they must enter, so
 * fresh inserts pass clean — the danger is re-tooling an op afterwards.
 *
 * Method: DUAL-MORPHOLOGY comparison. For an outside profile, the achieved
 * boundary is the CLOSING of the nominal outline by the tool radius (dilate
 * then erode) — concave notches narrower than the tool diameter seal shut and
 * show up as difference pieces. For inside profiles and pockets it is the
 * OPENING (erode then dilate) — too-narrow features vanish; a fully empty
 * erosion means the op cuts nothing at all.
 *
 * The comparison runs with BOTH join types and intersects the two difference
 * sets, because each morphology has a distinct, non-overlapping artifact:
 *
 * | join  | models                | false positive it produces               |
 * |-------|-----------------------|------------------------------------------|
 * | round | the physical disc cut | fillet slivers (0.215·r²) at every concave corner — normal rounding that dog-bone relief recovers |
 * | miter | sharp-corner ideal    | falsely seals corner-open steps a real cutter reaches (box rim-corner notches, measured 320 mm²)  |
 *
 * A piece survives the intersection only when both models agree the tool
 * cannot cut it — real swallowed features (gear tooth spaces, narrow slots)
 * seal under both; each artifact class exists in only one diff and cancels.
 * That eliminates the area-threshold trade-off entirely: the gate is a flat
 * hairline floor, so even small real features (a 0.8 mm slot, ~3 mm²) flag,
 * where the earlier single-morphology r²-scaled threshold missed them.
 *
 * Documented limitation: loops are analyzed independently, so tool fit BETWEEN
 * separate parts (layout gaps) is not modeled; the box generator's inter-part
 * gap of max(4t, 6) keeps generated layouts safe.
 */

import { distToSegment } from "../core/geom";
import type { Vec2 } from "../core/vec2";
import type { CADDocument } from "../model/document";
import {
  CircleEntity,
  type CornerType,
  PolylineEntity,
  RECT_EDGE_KEYS,
  RectEntity,
} from "../model/entities";
import type { FingerJointDef } from "../model/fingerJoint";
import { jointProblem, jointProblemEnglish } from "../model/jointProblem";
import { type CAMOperation, resolveOpTool, seversOutline } from "./types";
import { collectClosedLoops, pointInPolygon } from "./loops";
import { resolveRegion } from "./regions";
import { EXACT_FIT_EPS, pocketParts, roundHoleFits, SLOT_CHECK_EPS, WALL_CHECK_EPS } from "./clearing";
import { intersectPolygonSets, offsetPolygons, signedArea, subtractPolygonSets } from "./offset";
import type { LintFinding } from "./lint";

/**
 * 10 µm epsilon on the morph radius, applied ASYMMETRICALLY to match what the
 * toolpath engine does at an exact fit (2r == feature width — which is where
 * every generator-clamped tool sits, e.g. gear ⌀ = root gap):
 * - OUTWARD (profile closing): r − ε. An exact-fit outside cut traces the
 *   feature exactly — the engine happily posts it — so the check must pass it;
 *   backing off 10 µm makes that deterministic instead of clipper-noise-flaky.
 * - INWARD (pocket/inside erosion): r + ε. The engine insets by exactly r and
 *   REFUSES a degenerate result ("pocket too small — skipped"), so an
 *   exact-fit channel must flag; overshooting 10 µm makes the erosion
 *   deterministically empty.
 */
const MORPH_EPS = 0.01;

/**
 * Hairline noise floor (mm²) for intersection pieces. Structural artifacts are
 * already excluded by the DUAL-MORPHOLOGY intersection (see the module doc):
 * round-join fillet slivers exist only in the round diff, miter's falsely
 * sealed corner-open steps only in the miter diff — a piece survives the
 * intersection only when BOTH models agree the tool can't cut it. What remains
 * to filter is clipper hairline noise, orders of magnitude below this.
 * The flat floor (no r² scaling) is what lets sub-threshold real features —
 * e.g. a 0.8 mm-wide slot at ~3 mm² — flag correctly.
 */
const PIECE_FLOOR = 0.25;
const pieceThreshold = (_r: number): number => PIECE_FLOOR;

/** 20 µm arcs are far under anything a cut resolves, and keep round-join
 *  offsets fast (the library's default tolerance is pathologically fine). */
const ROUND = { join: "round", arcTolerance: 0.02 } as const;
const MITER = { join: "miter" } as const;

/** Ops with more loops than this are skipped (pathological text-as-profile docs). */
const MAX_LOOPS_PER_OP = 200;

const ccw = (p: Vec2[]): Vec2[] => (signedArea(p) < 0 ? [...p].reverse() : p);
const cw = (p: Vec2[]): Vec2[] => (signedArea(p) > 0 ? [...p].reverse() : p);

/**
 * Mean width floor (mm) for a piece: 2·area ÷ perimeter, which is the width of
 * a long thin strip. An area floor alone lets a HAIRLINE through when it is
 * long enough: with ½ in stock and a ¼ in cutter every finger-joint dimension
 * is an exact multiple of the cutter radius, and the closing then leaves
 * strips one `MORPH_EPS` (0.01 mm) wide running the length of a panel edge —
 * 0.01 × 520 mm passes a 0.25 mm² floor and was reported as "12 feature
 * regions the tool can't reach" on a drawer that cuts cleanly. A cutter does
 * not leave anything 0.05 mm wide; the 0.8 mm slot above still flags.
 */
const PIECE_MIN_WIDTH = 0.05;

function perimeter(p: Vec2[]): number {
  let s = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) s += Math.hypot(p[i].x - p[j].x, p[i].y - p[j].y);
  return s;
}

/** Difference pieces above the noise gate: count + total area. */
function significantPieces(pieces: Vec2[][], r: number): { count: number; area: number } {
  let count = 0;
  let area = 0;
  const t = pieceThreshold(r);
  for (const p of pieces) {
    const a = Math.abs(signedArea(p));
    if (a >= t && (2 * a) / perimeter(p) >= PIECE_MIN_WIDTH) {
      count++;
      area += a;
    }
  }
  return { count, area };
}

/** One independent boundary of an op's nominal cut geometry: a NonZero path
 *  set (profile loop, or pocket outer + holes) plus the entity ids that form
 *  it — carried through so findings can highlight the offending geometry. */
export interface NominalSet {
  paths: Vec2[][];
  ids: string[];
  /** Its radius, for a circle that is cut as true arcs and not as a polygon. */
  round?: number;
}

/**
 * The nominal cut geometry of an operation — the shape before any tool offset.
 *
 * Exported because `cam/lint.ts`'s profile-collision check needs the SAME answer
 * to "what does this op cut around" that the reachability checks here use. Two
 * derivations of that would drift, and the one that drifted would either miss a
 * collision or invent one.
 */
export function nominalSets(doc: Pick<CADDocument, "entities">, op: CAMOperation): NominalSet[] {
  const allLoops = collectClosedLoops(doc.entities);

  if (op.type === "pocket" && op.regions?.length) {
    const sets: NominalSet[] = [];
    for (const ref of op.regions) {
      const region = resolveRegion(ref, allLoops);
      // Unresolved refs already emit a NOTE at toolpath time; skip quietly.
      if (region) {
        sets.push({ paths: [ccw(region.outer), ...region.holes.map(cw)], ids: region.loopIds });
      }
    }
    return sets;
  }

  const ids = new Set(op.entityIds);
  const boundaries = allLoops.filter((L) => L.ids.every((id) => ids.has(id)));
  const round = (id: string): { round?: number } => {
    const e = doc.entities.find((x) => x.id === id);
    return e instanceof CircleEntity ? { round: e.radius } : {};
  };
  if (op.type === "pocket") {
    const islIds = new Set(op.islandIds ?? []);
    const islands = allLoops.filter((L) => L.ids.every((id) => islIds.has(id)));
    return boundaries.map((b) => {
      const holes = islands.filter((i) => pointInPolygon(i.verts[0], b.verts));
      return {
        paths: [ccw(b.verts), ...holes.map((i) => cw(i.verts))],
        ids: [...b.ids, ...holes.flatMap((i) => i.ids)],
        ...(holes.length === 0 ? round(b.ids[0]) : {}),
      };
    });
  }
  // Profile: each closed loop is cut independently (matches profilePolygon).
  return boundaries.map((b) => ({ paths: [ccw(b.verts)], ids: [...b.ids], ...round(b.ids[0]) }));
}

/**
 * A rectangle corner whose DECLARED radius the tool cannot produce.
 *
 * The morphology check below deliberately tolerates concave-corner rounding:
 * an internal corner coming out radiused is normal milling, which is what
 * dogbone relief exists for, and treating every one as a defect is precisely
 * the false-positive class its dual-join intersection was built to cancel.
 *
 * A shaped rectangle corner is a different statement. The user did not draw a
 * sharp corner and accept what the cutter leaves — they asked for a 2 mm cove,
 * and a 8 mm cutter can only ever leave a 4 mm one. The part comes out the
 * wrong shape and the program posts clean. So this is checked by NUMBER, not by
 * morphology: an arc the tool must run *inside of* needs a radius at least the
 * tool's, and comparing the two cannot false-positive the way an area gate can.
 *
 * Which corners those are depends on the side being cut:
 * - an **outside** cut enters an INVERTED corner (the cove is a pocket in the
 *   material), so its radius is the constraint;
 * - an **inside** cut (or a pocket) runs inside a ROUND corner, which is
 *   concave from the tool's side, so that radius is the constraint.
 *
 * A chamfer is left alone: its ends are sharp internal corners, which is the
 * ordinary "internal corners get radiused" convention dogbone already covers,
 * not a dimension anybody declared.
 */
function checkDeclaredCornerRadii(doc: CADDocument): LintFinding[] {
  const findings: LintFinding[] = [];
  for (const op of doc.operations) {
    if (op.type !== "profile" && op.type !== "pocket") continue;
    // On the line leaves no drawn wall: the line is the slot's centre, so there
    // is no declared corner the tool has to reach into.
    if (op.type === "profile" && op.side === "on") continue;
    const eff = resolveOpTool(op, doc.tools);
    const toolR = eff.diameter / 2;
    if (!(toolR > 0)) continue;
    const inward = op.type === "pocket" || op.side === "inside";
    // The corner treatment the tool has to reach INTO on this side.
    const tight: CornerType = inward ? "round" : "inverted";

    const tooTight: { id: string; radius: number }[] = [];
    for (const id of op.entityIds) {
      const ent = doc.entities.find((e) => e.id === id);
      // Rectangles and polylines alike — a DECLARED radius is the user's claim
      // about the finished part either way, so it can be checked by number.
      //
      // Matched CORNER BY CORNER, because the treatments are per corner: a
      // shape with one fillet beside three bevels is still a shape with a
      // fillet the tool may not reach into, and testing the shape as a whole
      // (as this did while there was one type per entity) would report nothing
      // at all for it. Chamfered corners drop out of the match on their own —
      // a bevel has no radius for a tool to fail to reach into.
      const declared: number[] | null =
        ent instanceof RectEntity
          ? ent.effectiveCornerRadii().filter((_, i) => ent.cornerTypeAt(i) === tight)
          : ent instanceof PolylineEntity
            ? ent.effectiveCornerValues().filter((_, i) => ent.cornerTypeAt(i) === tight)
            : null;
      if (!declared) continue;
      // The radii as they will be DRAWN, so a corner already clamped away by a
      // small shape isn't reported as a corner that cannot be cut.
      const worst = declared.filter((r) => r > CORNER_RADIUS_EPS).sort((a, b) => a - b)[0];
      if (worst !== undefined && worst < toolR - CORNER_RADIUS_EPS)
        tooTight.push({ id, radius: worst });
    }
    if (tooTight.length === 0) continue;

    const smallest = Math.min(...tooTight.map((t) => t.radius));
    const noun = tight === "inverted" ? "inverted corner" : "corner";
    const subject = tooTight.length === 1 ? "a shape has an" : `${tooTight.length} shapes have`;
    findings.push({
      code: "corner-tighter-than-tool",
      // "inverted corner" vs "corner" is which SIDE is cut, not a count — its
      // own axis from tooTight.length, which still drives the one/other form.
      i18nKey: tight === "inverted" ? "corner-tighter-than-tool-inverted" : "corner-tighter-than-tool-round",
      severity: "warning",
      message:
        `"${op.name}": ${subject} ` +
        `${noun}${tooTight.length === 1 ? "" : "s"} of R${+smallest.toFixed(3)} mm, which a ⌀${eff.diameter} mm ` +
        `tool cannot cut — it will leave R${+toolR.toFixed(3)} mm there and the part will be the wrong shape. ` +
        `Use a tool of ⌀${+(smallest * 2).toFixed(3)} mm or smaller, or open the corner out.`,
      params: {
        count: tooTight.length,
        name: op.name,
        smallest: +smallest.toFixed(3),
        diameter: eff.diameter,
        toolR: +toolR.toFixed(3),
        maxTool: +(smallest * 2).toFixed(3),
      },
      entityIds: tooTight.map((t) => t.id),
    });
  }
  return findings;
}

/** Below this a radius difference is rounding noise, not a real misfit (µm). */
const CORNER_RADIUS_EPS = 1e-6;

/**
 * The joints that are drawn as plain edges because they could not be built, and why.
 * With `entityIds`, only those on one of these shapes: the toolpath form asks about
 * the shapes it cuts, and the export check about the whole document.
 */
export function undrawnJointFindings(doc: CADDocument, entityIds?: readonly string[]): LintFinding[] {
  const findings: LintFinding[] = [];
  for (const j of doc.fingerJoints) {
    if (entityIds && !entityIds.includes(j.a.entityId) && !entityIds.includes(j.b.entityId)) continue;
    const info = jointProblem(doc, j);
    if (!info) continue;
    const problem = info.reason;
    // One code; the reason picks the sentence. Literals inline, so the i18n
    // coverage scan (test/lintI18n.test.ts) sees every key this can ask for.
    const i18nKey =
      problem === "length-mismatch"
        ? "finger-joint-length-mismatch"
        : problem === "missing-edge"
          ? "finger-joint-missing-edge"
          : problem === "too-short"
            ? "finger-joint-too-short"
            : "finger-joint-cannot-build";
    const text: Record<string, string> = {
      "finger-joint-length-mismatch":
        "A finger joint is not drawn: its two edges are different lengths. Make them the same length, or remove the joint.",
      "finger-joint-missing-edge":
        "A finger joint is not drawn: one of its edges no longer exists (a corner was moved, added or deleted). Remove the joint and pick the edges again.",
      "finger-joint-too-short":
        "A finger joint is not drawn: its edges are too short for one finger with the border and gap widths set. Make the widths smaller.",
      "finger-joint-cannot-build": `A finger joint is not drawn: ${jointProblemEnglish(info)} Open it in the Finger Joint tool to change it.`,
    };
    findings.push({
      code: "finger-joint-not-built",
      i18nKey,
      severity: "warning",
      message: text[i18nKey],
      params: { reason: jointProblemEnglish(info), jointReason: info.reason, depth: info.depth, needs: info.needs },
      entityIds: [j.a.entityId, j.b.entityId],
    });
  }
  return findings;
}

/**
 * Finger joints, checked by NUMBER — like a declared corner radius, a joint's
 * relief radius and notch widths are the user's statement about the part, so
 * they can be compared with the tool without modelling intent.
 *
 *  - A joint that could not be built (the app drew plain edges) is reported,
 *    whether or not a toolpath cuts it: the panels will not go together.
 *  - On a profile that cuts a jointed panel: relief smaller than the tool, no
 *    relief at all, and a notch the tool is too wide to enter. Those are about
 *    one toolpath, so they are in {@link jointToolFindings}.
 */
export function checkFingerJoints(doc: CADDocument): LintFinding[] {
  if (doc.fingerJoints.length === 0) return [];
  const findings = undrawnJointFindings(doc);

  // Two joints meeting at a corner of one panel: the first finger of each sits
  // border + gap from the corner, and the other joint's mating panel is depth
  // thick there — so below that, fingers from the two joints run into each
  // other (measured by the folded-tray test, test/fingerJointBox.test.ts).
  const crowded = new Set<string>();
  for (const e of doc.entities) {
    if (!(e instanceof RectEntity || e instanceof PolylineEntity) || e.edgeJoints.size < 2) continue;
    const keys =
      e instanceof RectEntity
        ? [...RECT_EDGE_KEYS]
        : e.closed
          ? e.vertexIds.map((v) => `mid_${v}`)
          : [];
    for (let i = 0; i < keys.length; i++) {
      const s1 = e.edgeJoints.get(keys[i]);
      const s2 = e.edgeJoints.get(keys[(i + 1) % keys.length]);
      if (!s1 || !s2) continue;
      for (const s of [s1.settings, s2.settings]) {
        const need = Math.max(s.depthA, s.depthB);
        const j = s as Partial<FingerJointDef>;
        if (s.borderW + s.gapW < need - CORNER_RADIUS_EPS && j.id && !crowded.has(j.id)) {
          crowded.add(j.id);
          findings.push({
            code: "finger-joint-corner-crowded",
            severity: "warning",
            message: `Two finger joints meet at a corner, and border plus gap (${+(s.borderW + s.gapW).toFixed(3)} mm) is less than the material thickness (${+need.toFixed(3)} mm), so fingers from the two joints run into each other there. Make Border Width at least ${+(need - s.gapW).toFixed(3)} mm.`,
            params: {
              have: +(s.borderW + s.gapW).toFixed(3),
              need: +need.toFixed(3),
              border: +(need - s.gapW).toFixed(3),
            },
            entityIds: [e.id],
          });
        }
      }
    }
  }

  return findings;
}

/**
 * The tool half of the joint check, for ONE profile: the joints on the panels it
 * cuts, against the tool that cuts them. Part of {@link checkOpMachinability}, so
 * the toolpath form and export say the same thing.
 */
function jointToolFindings(doc: CADDocument, op: CAMOperation): LintFinding[] {
  if (op.type !== "profile" || doc.fingerJoints.length === 0) return [];
  const wrongSide = jointWrongSide(doc, op);
  if (wrongSide || op.side === "on") return wrongSide ? [wrongSide] : [];
  const eff = resolveOpTool(op, doc.tools);
  const toolR = eff.diameter / 2;
  if (!(toolR > 0)) return [];
  // A notch the tool cannot enter comes first: relief is no help there.
  const narrow: LintFinding[] = [];
  const relief: LintFinding[] = [];
  const cut = new Set(op.entityIds);
  const seen = new Set<string>();
  for (const j of doc.fingerJoints) {
    if (doc.fingerJointProblems.has(j.id) || seen.has(j.id)) continue;
    const aCut = cut.has(j.a.entityId);
    const bCut = cut.has(j.b.entityId);
    if (!aCut && !bCut) continue;
    seen.add(j.id);
    const ids = [aCut ? j.a.entityId : null, bCut ? j.b.entityId : null].filter((x): x is string => !!x);
    const at = { opId: op.id, entityIds: ids };
    const params = { name: op.name, diameter: eff.diameter, radius: +j.filletR.toFixed(3) };
    // The toolpath's own Corner overcut clears a corner with no relief, and one whose
    // relief the bit cannot get into.
    const relieved = op.cornerStyle === "dogbone" || op.cornerStyle === "tbone";
    if (!relieved && (j.fillet === "none" || j.filletR <= CORNER_RADIUS_EPS)) {
      relief.push({
        code: "finger-joint-no-relief",
        severity: "warning",
        message: `"${op.name}": a finger joint has no corner relief, so the ⌀${eff.diameter} mm tool leaves a rounded inside corner at every finger and the joint will not close. Choose Dog Bone or T-Bone in the Finger Joint tool.`,
        params,
        ...at,
      });
    } else if (!relieved && reliefTooTight(j, toolR)) {
      // Rounded UP: the number is there to be typed in, and 1.5875 written as
      // 1.587 is still too small.
      const minR = Math.ceil(toolR * 100 - 1e-6) / 100;
      relief.push({
        code: "finger-joint-relief-tighter-than-tool",
        severity: "warning",
        message: `"${op.name}": a finger joint's corner relief is R${params.radius} mm, smaller than the ⌀${eff.diameter} mm tool can cut, so the inside corners will not clear and the joint will not close. Set Relief radius in the Finger Joint tool to at least ${minR} mm.`,
        params: { ...params, minR },
        ...at,
      });
    }
    const narrowest = narrowestNotch(j, cut);
    if (narrowest < eff.diameter - CORNER_RADIUS_EPS) {
      narrow.push({
        code: "finger-joint-notch-narrower-than-tool",
        severity: "warning",
        message: `"${op.name}": a finger joint has notches ${+narrowest.toFixed(3)} mm wide, narrower than the ⌀${eff.diameter} mm tool, so it cannot cut them. Use a smaller tool, or widen the fingers and gaps.`,
        params: { name: op.name, diameter: eff.diameter, width: +narrowest.toFixed(3) },
        ...at,
      });
    }
  }
  return [...narrow, ...relief];
}

/**
 * A jointed part cut free on the line, or inside it: the bit takes its width off the
 * fingers and adds it to the slots, so whatever the clearance, nothing fits. The size of
 * the relief and the notches no longer matters then, so this is said alone.
 */
function jointWrongSide(doc: CADDocument, op: CAMOperation): LintFinding | null {
  if ((op.side !== "inside" && op.side !== "on") || !seversOutline(op, { thickness: doc.stockThickness, isLaser: false })) return null;
  const cut = new Set(op.entityIds);
  const entityIds = doc.fingerJoints
    .filter((j) => !doc.fingerJointProblems.has(j.id))
    .flatMap((j) => [j.a.entityId, j.b.entityId])
    .filter((id, i, all) => cut.has(id) && all.indexOf(id) === i);
  if (entityIds.length === 0) return null;
  return {
    code: "finger-joint-cut-on-wrong-side",
    severity: "warning",
    message: `"${op.name}": this toolpath cuts out a finger-jointed part on its line or inside it, so the fingers come out too narrow and the slots too wide. Use Profile (outside / left).`,
    params: { name: op.name },
    opId: op.id,
    entityIds,
  };
}

/**
 * The narrowest notch of `j` on the panels in `cut`: a's recesses are the gaps
 * widened by the allowance; b's slots are the fingers widened by it. A reversed
 * side is cut where it stood, so it has the other one's.
 */
function narrowestNotch(j: FingerJointDef, cut: ReadonlySet<string>): number {
  const width = (side: "a" | "b") =>
    cut.has(j[side].entityId)
      ? ((side === "a") !== !!j[side].reversed ? j.gapW : j.fingerW) + j.allowance / 2
      : Number.POSITIVE_INFINITY;
  return Math.min(width("a"), width("b"));
}

/**
 * The widest cutter, mm, that gets into every joint on these panels: into the
 * `notch`es, and into the corner `relief` where any is drawn. A toolpath whose tool
 * is no wider raises none of the size warnings in {@link jointToolFindings}.
 */
export function widestJointCutter(
  doc: CADDocument,
  entityIds: readonly string[],
): { notch: number; relief?: number } {
  const cut = new Set(entityIds);
  let notch = Number.POSITIVE_INFINITY;
  let relief = Number.POSITIVE_INFINITY;
  for (const j of doc.fingerJoints) {
    if (doc.fingerJointProblems.has(j.id)) continue;
    if (!cut.has(j.a.entityId) && !cut.has(j.b.entityId)) continue;
    notch = Math.min(notch, narrowestNotch(j, cut));
    if (j.fillet !== "none" && j.filletR > CORNER_RADIUS_EPS) relief = Math.min(relief, 2 * j.filletR);
  }
  return Number.isFinite(relief) ? { notch, relief } : { notch };
}

/** Relief is drawn, and the tool is too big to get into it. */
const reliefTooTight = (j: FingerJointDef, toolR: number): boolean =>
  j.fillet !== "none" && j.filletR > CORNER_RADIUS_EPS && j.filletR < toolR - CORNER_RADIUS_EPS;

/**
 * The relief circles {@link jointToolFindings} reports as too tight for this
 * tool. What the tool leaves in one is the same fault again, and "narrower than
 * the tool, widen the features" is the wrong advice for it: the fingers are
 * fine. So those pieces are not counted a second time, and only where the
 * joint's own finding is raised, so an op never goes quiet over them.
 */
function tightReliefs(doc: CADDocument, op: CAMOperation, toolR: number): { center: Vec2; reach: number }[] {
  if (op.type !== "profile" || op.side === "on") return [];
  const cut = new Set(op.entityIds);
  const out: { center: Vec2; reach: number }[] = [];
  for (const j of doc.fingerJoints) {
    if (doc.fingerJointProblems.has(j.id) || !reliefTooTight(j, toolR)) continue;
    for (const { entityId } of [j.a, j.b]) {
      if (!cut.has(entityId)) continue;
      const e = doc.entities.find((x) => x.id === entityId);
      const parts = e instanceof RectEntity || e instanceof PolylineEntity ? (e.outlineParts() ?? []) : [];
      for (const p of parts) {
        // The tool rests against the two legs of the corner, up to its own
        // radius from it, and the corner is one relief radius from the centre.
        if (p.kind === "arc" && Math.abs(p.radius - j.filletR) < CORNER_RADIUS_EPS)
          out.push({ center: p.center, reach: toolR + j.filletR });
      }
    }
  }
  return out;
}

/**
 * How much of one boundary a tool can reach. Shared by the op-level check below
 * and by {@link regionReach}, so the picker row, the op dialog and the pre-flight
 * dialog cannot disagree about whether a shape is cuttable — three derivations
 * of "too small" would drift, and the one that drifted would either nag about a
 * cut that works or stay silent on one that does not.
 */
type BoundaryOutcome =
  /** The erosion is empty: the tool cannot enter this boundary at all. */
  | { kind: "dead" }
  /** It fits, but with no room to move — a 6.35mm hole and a 6mm cutter. */
  | { kind: "hairline" }
  /** It cuts; `pieces` is what the tool leaves behind (possibly nothing). */
  | { kind: "pieces"; pieces: Vec2[][] };

/**
 * Inward case (pocket, inside profile): OPENING — erode by the tool radius and
 * dilate back. See the module doc for why both join models run.
 */
function inwardOutcome(nominal: Vec2[][], rm: number, dia: number): BoundaryOutcome {
  const eroded = offsetPolygons(nominal, -rm, ROUND);
  if (eroded.length === 0) return { kind: "dead" };

  // Check if the entire eroded region is confined to a tiny space.
  // If the clearing path is narrower than 10% of the tool diameter,
  // it's a "hairline pocket" (e.g. 6.35mm hole with 6mm tool) that technically
  // fits but has no room for proper clearing motion. Long slots survive this.
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const poly of eroded) {
    for (const p of poly) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (Math.max(maxX - minX, maxY - minY) < dia * 0.1) return { kind: "hairline" };

  const openedRound = offsetPolygons(eroded, rm, ROUND);
  const openedMiter = offsetPolygons(offsetPolygons(nominal, -rm, MITER), rm, MITER);
  return {
    kind: "pieces",
    pieces: intersectPolygonSets(
      subtractPolygonSets(nominal, openedRound),
      subtractPolygonSets(nominal, openedMiter),
    ),
  };
}

/**
 * A pocket's verdict: the inward one, except that the parts the bit's own width are not
 * left. With no room at r + ε the engine may still cut them: down their centre line
 * (`clearing.ts`, `pocketParts`), round a loop that is hardly there, or as a circle
 * (`round`). So this asks what the engine asks, and only a pocket it leaves alone is
 * called dead.
 */
function pocketOutcome(nominal: Vec2[][], r: number, dia: number, round?: number): BoundaryOutcome {
  const outcome = inwardOutcome(nominal, r + MORPH_EPS, dia);
  if (outcome.kind !== "dead" && !(outcome.kind === "pieces" && outcome.pieces.length > 0))
    return outcome;
  if (round !== undefined && outcome.kind === "dead")
    return roundHoleFits(round, r) ? { kind: "hairline" } : outcome;
  const [outer, ...holes] = nominal;
  const { body, slots } = pocketParts(outer, holes, r);
  if (slots.length === 0 && !body) return outcome;
  const left = exactFitOutcome(nominal, r, dia, slots.length > 0 ? SLOT_CHECK_EPS : WALL_CHECK_EPS);
  if (slots.length === 0 || left.kind !== "pieces") return left;
  // At the limit, what is left for the bit's centre is a micron wide, and rounding turns its
  // ends by whole degrees: the square corners of a slot cut end to end came out as missed.
  // A corner is no farther from the path than this. A part the bit cannot get into is.
  const corner = Math.SQRT2 * r + 2 * EXACT_FIT_EPS;
  const missed = (p: Vec2): boolean =>
    slots.every((l) => l.every((a, i) => distToSegment(p, a, l[(i + 1) % l.length]) > corner));
  return { kind: "pieces", pieces: left.pieces.filter((piece) => piece.some(missed)) };
}

/**
 * An inside profile's verdict: the inward one, except that an arm exactly as wide as
 * the bit is not left. The engine goes into it (`profileOffset.ts`). A hole that is
 * all of that width is still dead: only a pocket cuts one of those. One a hair wider is
 * cut, and is not.
 */
function insideProfileOutcome(nominal: Vec2[][], r: number, dia: number, round?: number): BoundaryOutcome {
  const outcome = inwardOutcome(nominal, r + MORPH_EPS, dia);
  if (outcome.kind === "dead") {
    if (round !== undefined) return roundHoleFits(round, r) ? { kind: "hairline" } : outcome;
    return offsetPolygons(nominal, -r, MITER).length > 0 ? exactFitOutcome(nominal, r, dia) : outcome;
  }
  return outcome.kind === "pieces" && outcome.pieces.length > 0 ? exactFitOutcome(nominal, r, dia) : outcome;
}

/** The inward verdict at the radius the engine uses for an exact fit: `eps` off each wall. */
function exactFitOutcome(
  nominal: Vec2[][],
  r: number,
  dia: number,
  eps = EXACT_FIT_EPS,
): BoundaryOutcome {
  const slot = inwardOutcome(nominal, r - eps, dia);
  if (slot.kind !== "pieces") return slot;
  // Running ε inside each wall leaves a hairline along it at most 2ε thick —
  // under the tolerance that made it an exact fit, so not stock left standing.
  // Anything that survives a 2ε erosion is a real miss (a square end, say).
  return {
    kind: "pieces",
    pieces: slot.pieces.filter(
      (p) => offsetPolygons([p], -2 * EXACT_FIT_EPS, ROUND).length > 0,
    ),
  };
}

/**
 * Outward case (outside profile): CLOSING — dilate outward, erode back. Notches
 * narrower than the tool seal shut under both join models and survive the
 * intersection. An outside profile always has somewhere to cut, so there is no
 * dead or hairline verdict here.
 */
function outwardOutcome(nominal: Vec2[][], rm: number): BoundaryOutcome {
  const closedRound = offsetPolygons(offsetPolygons(nominal, rm, ROUND), -rm, ROUND);
  const closedMiter = offsetPolygons(offsetPolygons(nominal, rm, MITER), -rm, MITER);
  return {
    kind: "pieces",
    pieces: intersectPolygonSets(
      subtractPolygonSets(closedRound, nominal),
      subtractPolygonSets(closedMiter, nominal),
    ),
  };
}

/**
 * Whether a picked pocket area is cuttable by a given tool — the same opening
 * test {@link checkOpMachinability} runs, exposed for the region picker so a row
 * can say "too small for this tool" while you pick it, rather than at export.
 *
 * `outer`/`holes` come straight from a `PickedRegion`; the winding fix-up
 * matches what {@link nominalSets} does for a stored region ref.
 */
export function regionReach(
  outer: Vec2[],
  holes: Vec2[][],
  diameter: number,
): "ok" | "hairline" | "dead" {
  const r = diameter / 2;
  if (!(r > MORPH_EPS)) return "ok";
  const outcome = pocketOutcome([ccw(outer), ...holes.map(cw)], r, diameter);
  return outcome.kind === "pieces" ? "ok" : outcome.kind;
}

/**
 * {@link regionReach} for a cut along the inside of `outline`: the same, but a
 * hole exactly as wide as the bit is dead. Only a pocket has the centre-line pass.
 */
export function insideReach(outline: Vec2[], diameter: number): "ok" | "hairline" | "dead" {
  const r = diameter / 2;
  if (!(r > MORPH_EPS)) return "ok";
  const outcome = inwardOutcome([ccw(outline)], r + MORPH_EPS, diameter);
  return outcome.kind === "pieces" ? "ok" : outcome.kind;
}

/**
 * Findings for ONE mill profile/pocket op whose tool cannot reach part (or any)
 * of its geometry.
 *
 * Split out from {@link checkMachinability} so the op dialog and the 3-D preview
 * can ask about a single op — including one being edited that is not in
 * `doc.operations` yet — without re-deriving the test.
 */
export function checkOpMachinability(doc: CADDocument, op: CAMOperation): LintFinding[] {
  if (doc.isLaser) return [];
  // The joint's own finding first: it names the setting to change, and the form
  // shows only the first one.
  return [...jointToolFindings(doc, op), ...reachFindings(doc, op)];
}

/** The morphology half of {@link checkOpMachinability}. */
function reachFindings(doc: CADDocument, op: CAMOperation): LintFinding[] {
  if (op.type !== "profile" && op.type !== "pocket") return [];
  // Same reason as above: on the line there is no wall whose shape the tool
  // could fail to reach.
  if (op.type === "profile" && op.side === "on") return [];
  // A library tool overrides the inline diameter — lint the tool that cuts.
  const eff = resolveOpTool(op, doc.tools);
  const r = eff.diameter / 2;
  if (!(r > MORPH_EPS)) return [];
  const inward = op.type === "pocket" || op.side === "inside";

  const sets = nominalSets(doc, op);
  if (sets.length === 0 || sets.reduce((n, s) => n + s.paths.length, 0) > MAX_LOOPS_PER_OP)
    return [];

  const reliefs = tightReliefs(doc, op, r);
  const inRelief = (piece: Vec2[]): boolean =>
    reliefs.some(({ center, reach }) => piece.every((p) => Math.hypot(p.x - center.x, p.y - center.y) <= reach));

  let pieceCount = 0;
  let pieceArea = 0;
  let deadBoundaries = 0;
  let hairlineBoundaries = 0;
  const flagged = new Set<string>();

  for (const { paths: nominal, ids, round } of sets) {
    const outcome =
      op.type === "pocket"
        ? pocketOutcome(nominal, r, eff.diameter, round)
        : inward
          ? insideProfileOutcome(nominal, r, eff.diameter, round)
          : outwardOutcome(nominal, r - MORPH_EPS);
    if (outcome.kind === "dead") {
      deadBoundaries++;
      for (const id of ids) flagged.add(id);
      continue;
    }
    if (outcome.kind === "hairline") {
      hairlineBoundaries++;
      for (const id of ids) flagged.add(id);
      continue;
    }
    const { count, area } = significantPieces(
      outcome.pieces.filter((p) => !inRelief(p)),
      r,
    );
    if (count > 0) for (const id of ids) flagged.add(id);
    pieceCount += count;
    pieceArea += area;
  }

  const dia = eff.diameter;
  const entityIds = flagged.size ? [...flagged] : undefined;
  // Every finding carries the op it came from, so a caller showing findings
  // beside an op list or the preview can attribute them without parsing the
  // name back out of the message.
  const at = { opId: op.id, ...(entityIds ? { entityIds } : {}) };

  // Some of the shapes cut cleanly and the rest cannot be entered: the toolpath
  // is not empty, and which shapes it leaves is the thing to say.
  if (
    deadBoundaries > 0 &&
    deadBoundaries < sets.length &&
    pieceCount === 0 &&
    hairlineBoundaries === 0
  ) {
    const one = deadBoundaries === 1;
    return [
      {
        code: "unreachable-features",
        i18nKey: "unreachable-features-some",
        severity: "warning",
        message:
          `"${op.name}": ${deadBoundaries} of the picked shapes ${one ? "is" : "are"} too small for the ` +
          `⌀${dia} mm tool and will not be cut. Give ${one ? "it its" : "them their"} own toolpath, ` +
          `with a smaller bit or a drill.`,
        params: { count: deadBoundaries, name: op.name, diameter: dia },
        ...at,
      },
    ];
  }
  if (deadBoundaries > 0 && pieceCount === 0 && hairlineBoundaries === 0) {
    return [
      {
        code: "unreachable-features",
        i18nKey: "unreachable-features-dead",
        severity: "warning",
        message:
          `"${op.name}": no part of its geometry is reachable by the ` +
          `⌀${dia} mm tool — the toolpath will be empty.`,
        params: { name: op.name, diameter: dia },
        ...at,
      },
    ];
  }
  if (hairlineBoundaries > 0 && deadBoundaries === 0 && pieceCount === 0) {
    return [
      {
        code: "unreachable-features",
        i18nKey: "unreachable-features-hairline",
        severity: "warning",
        message:
          `"${op.name}": ${hairlineBoundaries} feature region${hairlineBoundaries === 1 ? " is a" : "s are"} ` +
          `'hairline' fit${hairlineBoundaries === 1 ? "" : "s"} — the tool technically fits, but the clearance ` +
          `is too tight for clearing motion. Use a drill, a smaller tool, or enlarge the feature.`,
        params: { count: hairlineBoundaries, name: op.name },
        ...at,
      },
    ];
  }
  if (pieceCount > 0 || deadBoundaries > 0 || hairlineBoundaries > 0) {
    const extra = [];
    // Localized in step with `extra`: each pushed clause gets a matching
    // itemized template (`extraItems`, resolved by lintMessages.ts) instead of
    // this English parenthetical being passed through as one opaque value.
    const extraItems: NonNullable<LintFinding["extraItems"]> = [];
    if (deadBoundaries > 0) {
      extra.push(
        `${deadBoundaries} boundar${deadBoundaries === 1 ? "y" : "ies"} entirely unreachable`,
      );
      extraItems.push({
        key: "unreachable-dead-count",
        count: deadBoundaries,
        params: { count: deadBoundaries },
      });
    }
    if (hairlineBoundaries > 0) {
      extra.push(`${hairlineBoundaries} hairline fit${hairlineBoundaries === 1 ? "" : "s"}`);
      extraItems.push({
        key: "unreachable-hairline-count",
        count: hairlineBoundaries,
        params: { count: hairlineBoundaries },
      });
    }
    const extraStr = extra.length > 0 ? ` (${extra.join(", ")})` : "";

    if (pieceCount > 0) {
      return [
        {
          code: "unreachable-features",
          i18nKey: "unreachable-features-narrow",
          severity: "warning",
          message:
            `"${op.name}": ${pieceCount} feature region${pieceCount === 1 ? "" : "s"} ` +
            `(≈${pieceArea.toFixed(1)} mm² total) are narrower than the ⌀${dia} mm tool ` +
            `can reach and will be left uncut${extraStr} — use a smaller tool or widen the features.`,
          params: { count: pieceCount, name: op.name, area: pieceArea.toFixed(1), diameter: dia },
          extraItems,
          ...at,
        },
      ];
    }
    // Fallback if only dead and hairline boundaries exist
    return [
      {
        code: "unreachable-features",
        i18nKey: "unreachable-features-fallback",
        severity: "warning",
        message: `"${op.name}": toolpath has reachability issues${extraStr} — use a smaller tool or widen the features.`,
        params: { name: op.name },
        extraItems,
        ...at,
      },
    ];
  }
  return [];
}

/**
 * Findings for every mill profile/pocket op whose tool cannot reach part (or
 * any) of its geometry, plus any declared corner radius it cannot produce
 * ({@link checkDeclaredCornerRadii}). Non-blocking warnings; surfaced via
 * Apollo pre-flight.
 */
export function checkMachinability(doc: CADDocument): LintFinding[] {
  // A laser cuts box joints too: a joint it could not draw still matters.
  if (doc.isLaser) return checkFingerJoints(doc);
  return [
    ...checkDeclaredCornerRadii(doc),
    ...checkFingerJoints(doc),
    ...doc.operations.flatMap((op) => checkOpMachinability(doc, op)),
  ];
}
