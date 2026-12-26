import type { CAMOperation, ToolDef } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity, PolylineEntity } from "../src/model/entities";

/**
 * The CAM kitchen sink: every tool type and every CAM op type, on a handful of
 * shapes chosen to give them something to cut.
 *
 * Named for what it actually holds. It is deliberately NOT a full document —
 * three entities, and no dimensions, constraints, variables, patterns, groups
 * or layers — so do not reach for it when you want "a document with everything
 * in it". The shipped `examples/` are the wide corpus for that.
 *
 * It lives here rather than inside one test because two drift guards want the
 * same shape and check different halves of it:
 *
 *  - `rcam-schema.test.ts` serialises it and validates against the published v3
 *    schema. That is the rule CLAUDE.md states — a shape that never appears
 *    here has no drift guard — so every new persisted CAM field is added here.
 *  - `snapshotRoundTrip.test.ts` puts it through `snapshot()`/`restore()`, the
 *    pair undo is built from. A field present in one and missing from the other
 *    is undo silently dropping it.
 *
 * Sharing it is what makes the second guard nearly free: because the first
 * obliges every persisted CAM field to appear here, the second covers all of
 * them without naming any.
 */
export function kitchenSinkDoc(): CADDocument {
  const doc = new CADDocument({ width: 200, height: 200 });
  // A re-nested job: sheets beyond the first, so the field meets the schema.
  doc.stockRect = { x: 0, y: 0, width: 200, height: 200 };
  doc.nestSheets = { count: 2, gap: 50 };
  doc.cutsView = { show: 0.6, simulate: 0.9 };
  // Two boards beside the stock: one with everything it can hold, one with the least.
  doc.boards = [
    {
      id: "board2",
      thickness: 6,
      x: 0,
      y: 250,
      width: 200,
      height: 100,
      sheets: { count: 2, gap: 50 },
      material: "softwood",
    },
    { id: "board3", thickness: 3, x: 0, y: 400, width: 200, height: 100 },
  ];
  // Not the default, so the field is written and meets the schema.
  doc.fitAllowance = 0.15;
  // Set, so the field is written and meets the schema's enum.
  doc.material = "hardwood";
  const circle = doc.add(new CircleEntity({ x: 50, y: 50 }, 10));
  const outer = doc.add(
    new PolylineEntity(
      [
        { x: 10, y: 10 },
        { x: 90, y: 10 },
        { x: 90, y: 90 },
        { x: 10, y: 90 },
      ],
      true,
    ),
  );
  const island = doc.add(
    new PolylineEntity(
      [
        { x: 40, y: 40 },
        { x: 60, y: 40 },
        { x: 60, y: 60 },
        { x: 40, y: 60 },
      ],
      true,
    ),
  );

  // One library tool per ToolType, each referenced by an op's toolId, so the
  // serialized tools array (and the schema TOOL enum) meets every type — not just
  // end-mill. A type missing here is the drift the used-tools filter + schema
  // tool enum guard against, and it stays invisible until a tool of that type is
  // actually referenced and serialized.
  const toolFeeds = { feedrate: 1000, plungeRate: 300, spindleSpeed: 18000, safeZ: 5 };
  const tools: ToolDef[] = [
    {
      id: "tool1",
      name: "6mm flat",
      number: 1,
      toolType: "end-mill",
      diameter: 6,
      unit: "mm",
      stepdown: 1.5,
      flutes: 2,
      ...toolFeeds,
    },
    {
      id: "tool-bn",
      name: "6mm ball nose",
      number: 2,
      toolType: "ball-nose",
      diameter: 6,
      ...toolFeeds,
    },
    {
      id: "tool-vb",
      name: "60° V-bit",
      toolType: "v-bit",
      diameter: 6,
      vAngle: 60,
      tipDiameter: 0.5,
      ...toolFeeds,
    },
    {
      id: "tool-dr",
      name: "6mm drill",
      toolType: "drill",
      diameter: 6,
      tipAngle: 118,
      ...toolFeeds,
    },
    {
      id: "tool-tb",
      name: "1mm tapered ball nose",
      toolType: "tapered-ball-nose",
      diameter: 6,
      vAngle: 6,
      tipDiameter: 1,
      ...toolFeeds,
    },
  ];
  doc.tools.push(...tools);

  const base = {
    toolNumber: 1,
    diameter: 6,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -5,
    stepdown: 1.5,
    stepover: 0.4,
  };

  const ops: CAMOperation[] = [
    {
      // profile on the line: the third side, with tabs (closed shapes take them).
      id: "op-profile-on",
      name: "Profile on the line",
      type: "profile",
      entityIds: [outer.id],
      side: "on",
      toolType: "end-mill",
      ...base,
      // removePass: the tabs cut off on a last lap (no finishing pass here, so
      // the lap is an extra one).
      tabs: { enabled: true, count: 2, width: 4, height: 1, removePass: true },
    },
    {
      // profile: side, toolId, coolant, finishPass/allowance, skipStockEdges, tabs, leads
      id: "op-profile",
      name: "Profile",
      type: "profile",
      entityIds: [outer.id],
      side: "outside",
      toolId: "tool1",
      toolType: "end-mill",
      ...base,
      coolant: "flood",
      finishPass: true,
      finishAllowance: 0.3,
      skipStockEdges: true,
      tabs: { enabled: true, count: 4, width: 5, height: 1 },
      leadIn: { type: "arc", length: 4 },
      leadOut: { type: "linear", length: 4 },
      // A cut that begins below the surface, on stock an earlier op cleared.
      startDepth: -1.5,
      // Parametric CAM fields: raw expressions driving numeric op params,
      // re-evaluated against variables/stock on every solve.
      paramExprs: { depth: "-stock", feedrate: "1000 * 1.2" },
    },
    {
      // engrave, incl. the image-relief resolution fields and the V-carve
      // halftone screen. These only reach the guard if something SETS them —
      // an unset field is invisible to an additionalProperties:false schema.
      id: "op-engrave",
      name: "Engrave",
      type: "engrave",
      entityIds: [outer.id],
      side: "outside",
      toolId: "tool-vb",
      toolType: "v-bit",
      vAngle: 30,
      ...base,
      rasterLineInterval: 0.3,
      rasterDotPitch: 0.1,
      rasterInvert: true,
      reliefGamma: 1.8,
      halftone: true,
      halftoneLand: 0.15,
      // Present for schema coverage; the emitter screens the pairing (a
      // halftone has no surface for a contour to mean anything on), which
      // `test/steepSplit.test.ts` asserts.
      reliefSteepPass: true,
    },
    {
      // drill: peckDepth, drillTipThrough, tipAngle, coolant
      id: "op-drill",
      name: "Drill",
      type: "drill",
      entityIds: [circle.id],
      side: "outside",
      toolId: "tool-dr",
      toolType: "drill",
      tipAngle: 118,
      ...base,
      peckDepth: 2,
      drillTipThrough: true,
      coolant: "mist",
    },
    {
      // pocket: pocketStrategy, islandIds, regions
      id: "op-pocket",
      name: "Pocket",
      type: "pocket",
      entityIds: [outer.id],
      side: "inside",
      toolType: "end-mill",
      ...base,
      // Every value of the enum has to appear on a kitchen-sink doc or the
      // drift guard never sees it: the schema is additionalProperties:false, so
      // an enum the app can emit but the schema doesn't list breaks the app's
      // own validators while still loading.
      pocketStrategy: "adaptive",
      restToolDiameter: 8,
      islandIds: [island.id],
      // Both spellings a region ref can hold: a plain entity id, and the
      // "#centroidX:centroidY:area" form a text glyph contour carries. The
      // second is still just a string to the schema, which is exactly why it
      // needs to appear here — nothing else would catch a pattern being added.
      regions: [
        { containingLoops: [[outer.id]] },
        { containingLoops: [[`${outer.id}#0.932:0.264:0.097`]] },
      ],
      finishPass: true,
      finishAllowance: 0.25,
    },
    {
      // relief-rough as a REST pass: `restToolDiameter` is honoured on two op
      // types, and a field that only ever round-trips on one of them is exactly
      // how the pair drifts apart.
      id: "op-relief-rough",
      name: "Relief rough",
      type: "relief-rough",
      entityIds: [outer.id],
      side: "inside",
      toolType: "end-mill",
      ...base,
      restToolDiameter: 8,
      finishAllowance: 0.3,
    },
    {
      // face: faceTarget, faceOverhang, faceDirection. Carries NO entityIds —
      // facing takes its extent from the blank or the bed — which is itself
      // worth round-tripping.
      id: "op-face",
      name: "Face",
      type: "face",
      entityIds: [],
      side: "inside",
      toolType: "end-mill",
      ...base,
      faceTarget: "bed",
      faceOverhang: 2,
      faceDirection: "y",
    },
    {
      // face, the third target: a drawn area, named by region refs, with its
      // own two fields. Every value of `faceTarget` has to appear here or the
      // schema's enum can fall behind the app's.
      id: "op-face-region",
      name: "Flatten",
      type: "face",
      entityIds: [outer.id],
      side: "inside",
      toolType: "end-mill",
      ...base,
      depth: 0,
      faceTarget: "region",
      regions: [{ containingLoops: [[outer.id]] }],
      faceTop: 1.5,
      faceStayInside: true,
    },
    {
      // chamfer: vAngle, tipDiameter, chamferWidth/Side, sharpenCorners
      id: "op-chamfer",
      name: "Chamfer",
      type: "chamfer",
      entityIds: [outer.id],
      side: "outside",
      toolType: "v-bit",
      vAngle: 60,
      tipDiameter: 0.5,
      ...base,
      chamferWidth: 3,
      chamferSide: "inside",
      sharpenCorners: true,
    },
    {
      // inlay: pocketDepth, glueGap, sawAllowance, inlayMargin — the four
      // numbers that make a plug seat, plus the shared V-bit fields.
      id: "op-inlay",
      name: "Inlay",
      type: "inlay",
      entityIds: [outer.id],
      side: "outside",
      toolType: "v-bit",
      vAngle: 60,
      ...base,
      vStep: 0.4,
      pocketDepth: 3,
      glueGap: 0.25,
      sawAllowance: 1.5,
      inlayMargin: 10,
    },
    {
      // ball-nose: the smooth-relief tool, and the one ToolType with no op of its
      // own in this fixture — without this the TOOL enum never meets it.
      id: "op-relief-bn",
      name: "Relief ball-nose",
      type: "engrave",
      entityIds: [outer.id],
      side: "outside",
      toolId: "tool-bn",
      toolType: "ball-nose",
      ...base,
    },
    {
      // tapered-ball-nose: the CompositeCutter ToolType — its tip geometry
      // (vAngle + tipDiameter) must round-trip through the schema enum, which is
      // exactly the drift this fixture exists to catch.
      id: "op-tapered",
      name: "Tapered finish",
      type: "engrave",
      entityIds: [outer.id],
      side: "outside",
      toolId: "tool-tb",
      toolType: "tapered-ball-nose",
      vAngle: 6,
      tipDiameter: 1,
      ...base,
    },
    {
      // tuft-fill: tuftRowSpacing, tuftFillAngle, and the two default-on
      // switches in the only form they are ever written — false. A mill
      // document holds it as a skipped op, which is fine for a schema fixture.
      id: "op-tuft-fill",
      name: "Tuft fill",
      type: "tuft-fill",
      entityIds: [outer.id],
      side: "outside",
      toolType: "end-mill",
      ...base,
      tuftRowSpacing: 3.5,
      tuftFillAngle: 0,
      tuftOutline: false,
      tuftPause: false,
    },
    {
      // drag-knife: the three knife fields, so the enum and each field meet the schema.
      id: "op-drag-knife",
      name: "Drag knife",
      type: "drag-knife",
      entityIds: [outer.id],
      side: "outside",
      toolType: "end-mill",
      ...base,
      depth: -0.2,
      dragKnifeOffset: 0.5,
      dragKnifeAngle: 15,
      dragKnifeSwivelDepth: -0.05,
    },
    {
      // thread: every thread field and the thread mill's own three.
      id: "op-thread",
      name: "Thread",
      type: "thread",
      entityIds: [outer.id],
      side: "outside",
      ...base,
      toolType: "thread-mill",
      diameter: 3,
      tipFlat: 0.05,
      neckDiameter: 1.8,
      reach: 12,
      depth: -8,
      threadDiameter: 6,
      threadPitch: 1,
      threadHand: "left",
      threadLarger: 0.05,
      threadPasses: 4,
      threadSpringPass: false,
    },
    {
      // tuft-line: the other tufting type, so the op-type enum meets it.
      id: "op-tuft-line",
      name: "Tuft line",
      type: "tuft-line",
      entityIds: [outer.id],
      side: "outside",
      toolType: "end-mill",
      ...base,
    },
  ];
  doc.operations.push(...ops);
  // Cylindrical/rotary wrap setup — exercises the serialized `rotary` block.
  doc.rotary = { axisWord: "A", diameter: 63.5, wrapAxis: "y", arcTolerance: 0.05 };
  // A finger joint carrying every optional edge field, so the schema meets them.
  // Outer (80mm edges) against the island (20mm): a length mismatch, so the
  // joint is persisted and reported but changes no outline the CAM tests cut.
  const ov = (outer as PolylineEntity).vertexIds;
  const iv = (island as PolylineEntity).vertexIds;
  doc.fingerJoints.push({
    id: "fj-sink",
    a: { entityId: outer.id, edgeKey: `mid_${ov[0]}`, toVertexId: ov[1], keep: "inside", reversed: true },
    b: { entityId: island.id, edgeKey: `mid_${iv[0]}`, toVertexId: iv[1], keep: "outside" },
    fingerW: 6,
    gapW: 6,
    borderW: 6,
    // The cache of the project's fitAllowance below, as a saved file holds it.
    allowance: 0.15,
    allowanceFromProject: true,
    depthA: 6,
    depthB: 6,
    depthFromSheet: false,
    fillet: "tbone-finger",
    filletR: 1.5,
  });
  return doc;
}
