/**
 * Refine with AI, the renderer side (src/generators/aiPlan.ts): what the model is
 * shown, how its reply is checked, and how the checked operations are built.
 * The model is never trusted: each check here is one the reply has to pass.
 */
import { describe, expect, test } from "vitest";
import { CADDocument } from "../src/model/document";
import { LineEntity, PolylineEntity } from "../src/model/entities";
import {
  opsFromPlan,
  parsePlanReply,
  PLAN_MAX_SHAPES,
  type PlanSummary,
  planRequest,
  planSummary,
} from "../src/generators/aiPlan";
import { suggestDrawingOps } from "../src/generators/drawingSuggest";
import { buildOp } from "../src/generators/suggestOps";

function summaryWith(ids: string[]): PlanSummary {
  return {
    stockThickness: 6,
    tools: [],
    shapes: ids.map((id) => ({
      id,
      type: "polyline",
      closed: true,
      bounds: { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } },
    })),
    rulesProposed: [],
    rulesSkipped: [],
  };
}

describe("parsePlanReply", () => {
  const summary = summaryWith(["a", "b"]);

  test("reads a plan out of surrounding prose", () => {
    const text = `Here is the plan: {"operations":[{"kind":"drill","targets":["b"],"toolDiameter":3}]} Done.`;
    const plan = parsePlanReply(text, summary);
    expect(plan).not.toBeNull();
    expect(plan!.operations).toEqual([{ index: 0, kind: "drill", targets: ["b"], toolDiameter: 3 }]);
    expect(plan!.rejected).toEqual([]);
  });

  test("rejects each operation that breaks a rule, and names the rule", () => {
    const text = JSON.stringify({
      operations: [
        { kind: "pocket", targets: ["a"], toolDiameter: 6 }, // 0: kind not offered
        { kind: "drill", targets: ["ghost"], toolDiameter: 3 }, // 1: id not in the drawing
        { kind: "drill", targets: [], toolDiameter: 3 }, // 2: no targets
        { kind: "profile-outside", targets: ["a"], toolDiameter: 0.1 }, // 3: diameter too small
        { kind: "profile-outside", targets: ["a"], toolDiameter: 6 }, // 4: fine
        { kind: "profile-inside", targets: ["a"], toolDiameter: 6 }, // 5: a already used
        { kind: "drill", targets: ["b"], toolDiameter: "3" }, // 6: diameter not a number
      ],
    });
    const plan = parsePlanReply(text, summary)!;
    expect(plan.operations.map((o) => o.index)).toEqual([4]);
    expect(plan.rejected).toEqual([
      { index: 0, reason: "kind" },
      { index: 1, reason: "unknown-target" },
      { index: 2, reason: "targets" },
      { index: 3, reason: "diameter" },
      { index: 5, reason: "reused-target" },
      { index: 6, reason: "diameter" },
    ]);
  });

  test("a reply that is not a plan at all is null, not an empty plan", () => {
    expect(parsePlanReply("I cannot help with that.", summary)).toBeNull();
    expect(parsePlanReply('{"operations": "none"}', summary)).toBeNull();
    expect(parsePlanReply('{"operations": [', summary)).toBeNull();
  });

  test("more than 60 operations keeps the first 60 and rejects the rest", () => {
    // Distinct shapes, so the only thing that can stop operation 61 is the cap.
    const ids = Array.from({ length: 61 }, (_, i) => `s${i}`);
    const many = ids.map((id) => ({ kind: "drill", targets: [id], toolDiameter: 3 }));
    const plan = parsePlanReply(JSON.stringify({ operations: many }), summaryWith(ids))!;
    expect(plan.operations).toHaveLength(60);
    expect(plan.rejected).toEqual([{ index: 60, reason: "too-many" }]);
  });
});

describe("planRequest", () => {
  test("the note is cut to 500 characters, and the drawing rides along as data", () => {
    const summary = summaryWith(["a"]);
    const req = planRequest(summary, "x".repeat(900));
    const body = JSON.parse(req.user) as { drawing: PlanSummary; note: string };
    expect(body.note).toHaveLength(500);
    expect(body.drawing.shapes[0].id).toBe("a");
    expect(req.system).toContain("JSON only");
  });
});

describe("planSummary", () => {
  test("lists the uncut shapes, and leaves out shapes an operation already cuts", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    const cut = doc.add(new PolylineEntity([{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }], true));
    const free = doc.add(new PolylineEntity([{ x: 60, y: 0 }, { x: 90, y: 0 }, { x: 90, y: 30 }], true));
    doc.operations.push(buildOp(doc, { name: "cut", kind: "profile-outside", depth: "through" }, [cut.id])!);

    const s = planSummary(doc, suggestDrawingOps(doc))!;

    expect(s.shapes.map((x) => x.id)).toEqual([free.id]);
    expect(s.shapes[0].closed).toBe(true);
    expect(s.stockThickness).toBe(doc.stockThickness);
  });

  test("refuses a drawing over the shape cap rather than sending part of it", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    for (let i = 0; i <= PLAN_MAX_SHAPES; i++) {
      doc.add(new LineEntity({ x: i, y: 0 }, { x: i, y: 1 }));
    }
    expect(planSummary(doc, suggestDrawingOps(doc))).toBeNull();
  });
});

describe("opsFromPlan", () => {
  test("an operation that would cut nothing is dropped and counted, not kept", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    const open = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 20, y: 0 }));
    const plan = {
      operations: [{ index: 0, kind: "profile-outside" as const, targets: [open.id], toolDiameter: 6 }],
      rejected: [],
    };

    const built = opsFromPlan(doc, plan);

    expect(built.ops).toEqual([]);
    expect(built.rejected).toEqual([{ index: 0, reason: "would-skip" }]);
  });

  test("an accepted operation is built like a rule's, and named as the AI's", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    const sq = doc.add(new PolylineEntity([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 50 }], true));
    const plan = {
      operations: [{ index: 0, kind: "profile-outside" as const, targets: [sq.id], toolDiameter: 6 }],
      rejected: [],
    };

    const built = opsFromPlan(doc, plan);

    expect(built.rejected).toEqual([]);
    expect(built.ops).toHaveLength(1);
    expect(built.ops[0].name.startsWith("AI · ")).toBe(true);
    expect(built.ops[0].entityIds).toEqual([sq.id]);
    expect(built.ops[0].depth).toBe(-doc.stockThickness);
  });
});
