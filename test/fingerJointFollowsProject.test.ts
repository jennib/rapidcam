// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { defaultJointSettings, type FingerJointSettings } from "../src/model/fingerJoint";
import { addJoint } from "../src/model/fingerJointEdit";
import { FingerJointPanel, loadJointSettings, saveJointSettings } from "../src/ui/fingerJointPanel";
import { StorageKeys } from "../src/core/storageKeys";

/**
 * A hand-drawn finger joint's allowance can follow the project's joint
 * clearance, as its depths follow the material thickness: one figure for the
 * project, found once, refits every joint.
 */

afterEach(() => {
  localStorage.clear();
  document.body.innerHTML = "";
});

function doc2() {
  const doc = new CADDocument({ width: 400, height: 400 }, "mm");
  doc.stockThickness = 6;
  doc.fitAllowance = 0.2;
  const base = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 100 })) as RectEntity;
  const wall = doc.add(new RectEntity({ x: 0, y: -50 }, { x: 100, y: 0 })) as RectEntity;
  return { doc, base, wall };
}
const ref = (entityId: string, edgeKey: string) => ({ entityId, edgeKey });

describe("the joint", () => {
  it("a new joint takes the project's clearance, and follows it", () => {
    const { doc, base, wall } = doc2();
    const r = addJoint(
      doc,
      { ...defaultJointSettings("mm", 6), allowanceFromProject: true },
      ref(wall.id, "mid_t"),
      ref(base.id, "mid_b"),
    );
    if (!("joint" in r)) throw new Error("refused");
    expect(r.joint.allowanceFromProject).toBe(true);
    expect(r.joint.allowance).toBe(0.2);
    const before = base.outlinePoints().map((p) => ({ ...p }));
    doc.fitAllowance = 0.4;
    doc.syncJoints();
    expect(doc.fingerJoints[0].allowance).toBe(0.4);
    // The slots really moved: the outline is not the one cut at 0.2.
    expect(base.outlinePoints()).not.toEqual(before);
  });

  it("a joint from before the switch keeps the allowance it was given", () => {
    const { doc, base, wall } = doc2();
    const s: FingerJointSettings = { ...defaultJointSettings("mm", 6), allowance: 0.05 };
    delete s.allowanceFromProject;
    addJoint(doc, s, ref(wall.id, "mid_t"), ref(base.id, "mid_b"));
    doc.fitAllowance = 0.4;
    doc.syncJoints();
    expect(doc.fingerJoints[0].allowance).toBe(0.05);
  });
});

describe("the defaults", () => {
  it("defaultJointSettings is a plain typed allowance, so a caller's own number sticks", () => {
    // The trap this guards: with "follow the project" inside the defaults,
    // `{ ...defaultJointSettings(), allowance: 0 }` was silently re-pointed at
    // the project's clearance (the tutorial tray's test caught it).
    expect(defaultJointSettings("mm", 6).allowanceFromProject).toBeUndefined();
    const { doc, base, wall } = doc2();
    addJoint(doc, { ...defaultJointSettings("mm", 6), allowance: 0 }, ref(wall.id, "mid_t"), ref(base.id, "mid_b"));
    expect(doc.fingerJoints[0].allowance).toBe(0);
  });
});

describe("the form", () => {
  it("defaults to following the project, showing its clearance", () => {
    const s = loadJointSettings("mm", 6, 0.25);
    expect(s.allowanceFromProject).toBe(true);
    expect(s.allowance).toBe(0.25);
  });

  it("settings remembered before the switch keep their typed allowance", () => {
    localStorage.setItem(
      StorageKeys.fingerJointSettings,
      JSON.stringify({ ...defaultJointSettings("mm", 6), allowance: 0.05, allowanceFromProject: undefined }),
    );
    const s = loadJointSettings("mm", 6, 0.25);
    expect(s.allowanceFromProject).toBe(false);
    expect(s.allowance).toBe(0.05);
  });

  it("the old 1.5 mm relief is not remembered, because nobody chose it", () => {
    // Every settings change stored the whole form, so the old default sits in the
    // browser of anyone who has used the tool, and a new default would never reach them.
    const old = { ...defaultJointSettings("mm", 6), fingerW: 8, filletR: 1.5 };
    localStorage.setItem(StorageKeys.fingerJointSettings, JSON.stringify(old));
    const s = loadJointSettings("mm", 6, 0.25);
    expect(s.filletR).toBe(1.6);
    expect(s.fingerW).toBe(8);
    // Any other old radius was typed.
    localStorage.setItem(StorageKeys.fingerJointSettings, JSON.stringify({ ...old, filletR: 2 }));
    expect(loadJointSettings("mm", 6, 0.25).filletR).toBe(2);
    // And 1.5 typed from now on is a choice (a 3 mm bit).
    saveJointSettings({ ...old, filletR: 1.5 });
    expect(loadJointSettings("mm", 6, 0.25).filletR).toBe(1.5);
  });

  it("the switch locks the allowance field to the project's value", () => {
    let last: FingerJointSettings | null = null;
    const panel = new FingerJointPanel(
      {
        unit: () => "mm",
        stockThickness: () => 6,
        fitAllowance: () => 0.3,
        onChange: (s) => {
          last = s;
        },
        onAction: () => {},
      },
      { ...defaultJointSettings("mm", 6), allowanceFromProject: false, allowance: 0.05 },
    );
    const box = panel.el.querySelector('[data-testid="fj-from-project"]') as HTMLInputElement;
    expect(box.checked).toBe(false);
    box.checked = true;
    box.dispatchEvent(new Event("change"));
    expect(last!.allowanceFromProject).toBe(true);
    expect(last!.allowance).toBe(0.3);
    panel.close();
  });
});
