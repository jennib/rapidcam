// @vitest-environment happy-dom
/**
 * A finger joint that cannot be built is drawn as plain edges. That has to be
 * said where it is seen (the drawing, the toolpath form), with the real cause:
 * a user whose stock was set to 0.025 in instead of 0.25 in lost every finger
 * without a word until export, and export then said "fillet-too-big".
 */
import { afterEach, describe, expect, it } from "vitest";
import { checkMachinability, undrawnJointFindings } from "../src/cam/machinability";
import { setLocaleSetting, SUPPORTED_LOCALES } from "../src/i18n";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { type FingerFillet, jointProfile } from "../src/model/fingerJoint";
import type { JointSyncProblem } from "../src/model/fingerJointSync";
import { jointProblem } from "../src/model/jointProblem";
import { jointReasonText, lintMessage } from "../src/ui/lintMessages";
import { jointMarks } from "../src/view/jointMarks";

const IN = 25.4;

/** The reported design: two 2 in panels side by side, ½ in fingers, a 1/16 in relief. */
function panels(thickness: number, over: Record<string, unknown> = {}) {
  const doc = new CADDocument({ width: 48 * IN, height: 96 * IN }, "in");
  doc.stockThickness = thickness;
  const a = doc.add(new RectEntity({ x: 50, y: 50 }, { x: 100.8, y: 334.226 })) as RectEntity;
  const b = doc.add(new RectEntity({ x: 151.6, y: 50 }, { x: 202.4, y: 334.226 })) as RectEntity;
  const other = doc.add(new RectEntity({ x: 400, y: 50 }, { x: 450, y: 90 })) as RectEntity;
  doc.fingerJoints.push({
    fingerW: 12.7,
    gapW: 12.7,
    borderW: 6.35,
    allowance: 0.127,
    depthA: thickness,
    depthB: thickness,
    depthFromSheet: true,
    allowanceFromProject: false,
    fillet: "dogbone" as FingerFillet,
    filletR: 1.5875,
    ...over,
    id: "fj",
    a: { entityId: a.id, edgeKey: "mid_r" },
    b: { entityId: b.id, edgeKey: "mid_l" },
  });
  doc.syncJoints();
  return { doc, a, b, other, joint: doc.fingerJoints[0] };
}

const marks = (doc: CADDocument) => jointMarks(doc, (j) => jointReasonText(doc, j));

afterEach(() => setLocaleSetting("en"));

describe("why a joint is not drawn", () => {
  it("CONTROL: at 0.25 in the joint is drawn and nothing is said", () => {
    const { doc, a, joint } = panels(0.25 * IN);
    expect(a.outlineParts().length).toBeGreaterThan(4);
    expect(jointProblem(doc, joint)).toBeNull();
    expect(undrawnJointFindings(doc, [a.id])).toEqual([]);
    expect(marks(doc)).toEqual([]);
  });

  it("says the material is too thin, and how thick the relief needs it", () => {
    const { doc, joint } = panels(0.025 * IN);
    expect(jointProblem(doc, joint)).toEqual({
      reason: "material-too-thin",
      depth: "0.025 in",
      needs: "0.089 in",
    });
  });

  it("blames the finger depth instead when it does not follow the sheet", () => {
    const { doc, joint } = panels(0.25 * IN, { depthFromSheet: false, depthA: 0.635, depthB: 0.635 });
    expect(jointProblem(doc, joint)?.reason).toBe("too-shallow");
  });

  it("still blames the fingers and gaps when those are what is too small", () => {
    const { doc, joint } = panels(0.25 * IN, { fingerW: 3, gapW: 3 });
    expect(jointProblem(doc, joint)?.reason).toBe("fillet-too-big");
  });

  // The number is a promise: that depth, as printed, must draw the joint.
  it.each(["dogbone", "tbone-finger"] as const)("the depth it asks for draws a %s", (fillet) => {
    for (const unit of ["in", "mm"] as const)
      for (const filletR of [1.5, 1.5875, 1.6, 3.175 / 2 + 0.013, 2]) {
        const { doc, joint } = panels(0.1, { fillet, filletR });
        doc.displayUnit = unit;
        const needs = Number.parseFloat(jointProblem(doc, joint)?.needs ?? "");
        const step = unit === "in" ? 0.001 * IN : 0.01;
        const mm = needs * (unit === "in" ? IN : 1);
        const drawn = (d: number) => jointProfile(284.226, { ...joint, depthA: d, depthB: d }, "fingers").ok;
        expect(drawn(mm), `${unit} ${filletR}`).toBe(true);
        expect(drawn(mm - step - 1e-6), `${unit} ${filletR}: no more than it needs`).toBe(false);
      }
  });
});

describe("where it is said", () => {
  it("in the toolpath form, for a toolpath that cuts either panel", () => {
    const { doc, a, b, other } = panels(0.025 * IN);
    for (const id of [a.id, b.id]) {
      const [f] = undrawnJointFindings(doc, [id]);
      expect(lintMessage(f)).toContain("the material (0.025 in) is too thin");
      expect(lintMessage(f)).toContain("0.089 in");
    }
    expect(undrawnJointFindings(doc, [other.id])).toEqual([]);
  });

  it("once at export, in the same words", () => {
    const { doc, a } = panels(0.025 * IN);
    const found = checkMachinability(doc).filter((f) => f.code === "finger-joint-not-built");
    expect(found).toHaveLength(1);
    expect(found[0]).toEqual(undrawnJointFindings(doc, [a.id])[0]);
  });

  it("on the drawing, along both edges", () => {
    const { doc } = panels(0.025 * IN);
    const [mark, ...rest] = marks(doc);
    expect(rest).toEqual([]);
    expect(mark.edges.map(([p, q]) => [p.x, q.x])).toEqual([
      [100.8, 100.8],
      [151.6, 151.6],
    ]);
    expect(mark.at).toEqual({ x: 100.8, y: 50 });
    expect(mark.label).toBe(
      "This joint is not drawn: the material (0.025 in) is too thin for the corner relief, which needs at least 0.089 in.",
    );
  });

  it("on the drawing, but not on a hidden panel", () => {
    const { doc, a, b } = panels(0.025 * IN);
    a.visible = false;
    expect(marks(doc)[0].edges).toHaveLength(1);
    expect(marks(doc)[0].at.x).toBe(151.6);
    b.visible = false;
    expect(marks(doc)).toEqual([]);
  });

  it("on the drawing even when the edge itself is gone", () => {
    const { doc, joint } = panels(0.025 * IN);
    for (const s of [joint.a, joint.b]) s.edgeKey = "mid_nowhere";
    doc.syncJoints();
    const [mark] = marks(doc);
    expect(mark.edges).toEqual([]);
    expect(mark.at).toEqual({ x: 75.4, y: 50 });
    expect(mark.label).toContain("no longer exists");
  });
});

describe("in the reader's language", () => {
  // Keyed by the reason, so one that is added and not listed here does not compile.
  const REASONS = Object.keys({
    "missing-edge": true,
    "length-mismatch": true,
    "too-short": true,
    "finger-too-narrow": true,
    "gap-too-narrow": true,
    "fillet-too-big": true,
    "too-shallow": true,
    "material-too-thin": true,
    "shaped-corner": true,
    "bad-settings": true,
    "same-shape": true,
    "not-closed": true,
    "edge-taken": true,
    "cuts-through": true,
  } satisfies Record<JointSyncProblem | "material-too-thin", true>);

  it("every reason has words, in every language, and never shows its code", () => {
    const { doc, a, joint } = panels(0.025 * IN);
    expect(SUPPORTED_LOCALES.length, "control").toBeGreaterThan(5);
    for (const { id: code } of SUPPORTED_LOCALES)
      for (const reason of REASONS) {
        setLocaleSetting(code);
        doc.fingerJointProblems.set("fj", reason as JointSyncProblem);
        for (const text of [jointReasonText(doc, joint), lintMessage(undrawnJointFindings(doc, [a.id])[0])]) {
          expect(text, `${code} ${reason}`).not.toContain(reason);
          expect(text, `${code} ${reason}`).not.toMatch(/[{}]|undefined|fingerJoint\./);
        }
      }
  });

  it("the English the command line prints is what the app says", () => {
    const { doc, a } = panels(0.025 * IN);
    for (const reason of REASONS) {
      doc.fingerJointProblems.set("fj", reason as JointSyncProblem);
      const [f] = undrawnJointFindings(doc, [a.id]);
      expect(lintMessage(f), reason).toBe(f.message);
    }
  });
});
