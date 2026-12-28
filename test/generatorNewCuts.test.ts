// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { parseMoves } from "../src/cam/moveStream";
import { drawer } from "../src/generators/box";
import { regenerateFeature, runGenerator } from "../src/generators/index";
import { CADDocument, type FeatureInstance } from "../src/model/document";
import { openGeneratorDialog } from "../src/ui/generatorDialog";
import { closeAllModals } from "../src/ui/modal";

/**
 * A part edited into one that needs another cut: a drawer inserted with finger joints
 * and changed to rabbets drew the four rabbets and cut none of them. Toolpaths were made
 * on insert only, and the notice for it spoke of holes and circles.
 *
 * Joinery: 0 finger joints, 1 rabbets, 2 pocket-hole jig guides.
 */

const SIZES = { openingWidth: 400, openingDepth: 340, openingHeight: 135, thickness: 12, sideGap: 10 };

function drawerWith(joinery: number, createOps = true): { doc: CADDocument; feature: FeatureInstance } {
  const doc = new CADDocument({ width: 1500, height: 1200 }, "mm");
  doc.stockThickness = 12;
  const { feature } = runGenerator(doc, drawer, { ...SIZES, joinery }, { createOps });
  return { doc, feature };
}

const rabbetIds = (f: FeatureInstance) =>
  Object.entries(f.keyIds ?? {})
    .filter(([key]) => key.endsWith("-rabbet"))
    .map(([, id]) => id)
    .sort();
const rabbetOps = (doc: CADDocument) => doc.operations.filter((o) => o.name === "Side rabbets");
/** How far the job cuts below the surface: the same for the same drawer, wherever its parts sit. */
const cutLength = (doc: CADDocument) =>
  parseMoves(generateGCode(doc.operations, doc), 0)
    .filter((m) => m.motion > 0 && m.z < 0)
    .reduce((sum, m) => sum + Math.hypot(m.x - m.px, m.y - m.py), 0);
const codes = (doc: CADDocument) =>
  lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc)).map((f) => f.code);

afterEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
});

describe("a drawer changed to rabbets", () => {
  for (const from of [0, 2]) {
    it(`from joinery ${from}: the four rabbets are cut, as in a new drawer`, () => {
      const { doc, feature } = drawerWith(from);
      expect(rabbetOps(doc)).toHaveLength(0);
      const res = regenerateFeature(doc, feature.id, { joinery: 1 }, { createOps: true });

      const ids = rabbetIds(feature);
      expect(ids).toHaveLength(4);
      expect(rabbetOps(doc)).toHaveLength(1);
      expect([...rabbetOps(doc)[0].entityIds].sort()).toEqual(ids);
      expect(res!.operations.map((o) => o.name)).toEqual(["Side rabbets"]);
      // Before the outline that cuts the sides free.
      const names = doc.operations.map((o) => o.name);
      expect(names.indexOf("Side rabbets")).toBeLessThan(names.findIndex((n) => /Profile/.test(n)));
      expect(codes(doc)).toEqual([]);
      expect(cutLength(doc)).toBeCloseTo(cutLength(drawerWith(1).doc), 0);
    });
  }

  it("does not touch the toolpaths unless asked", () => {
    const { doc, feature } = drawerWith(0);
    const before = doc.operations.map((o) => o.id);
    regenerateFeature(doc, feature.id, { joinery: 1 });
    expect(doc.operations.map((o) => o.id)).toEqual(before);
  });

  it("a part nobody cuts gets no toolpath of its own", () => {
    const { doc, feature } = drawerWith(0, false);
    regenerateFeature(doc, feature.id, { joinery: 1 }, { createOps: true });
    expect(doc.operations).toEqual([]);
  });

  it("a toolpath that was deleted is not put back by another edit", () => {
    const { doc, feature } = drawerWith(1);
    doc.operations = doc.operations.filter((o) => o.name !== "Side rabbets");
    regenerateFeature(doc, feature.id, { openingWidth: 420 }, { createOps: true });
    expect(rabbetOps(doc)).toHaveLength(0);
  });

  it("rabbets, then something else, then rabbets again: the same toolpath cuts them", () => {
    const { doc, feature } = drawerWith(1);
    const id = rabbetOps(doc)[0].id;
    regenerateFeature(doc, feature.id, { joinery: 2 }, { createOps: true });
    regenerateFeature(doc, feature.id, { joinery: 0 }, { createOps: true });
    // Emptied, and said to be: it held areas of shapes that were gone.
    expect(codes(doc)).toContain("empty-toolpath");
    regenerateFeature(doc, feature.id, { joinery: 1 }, { createOps: true });
    expect(rabbetOps(doc).map((o) => o.id)).toEqual([id]);
    expect([...rabbetOps(doc)[0].entityIds].sort()).toEqual(rabbetIds(feature));
    expect(codes(doc)).toEqual([]);
    expect(cutLength(doc)).toBeCloseTo(cutLength(drawerWith(1).doc), 0);
  });

  it("a file saved with the stale areas is mended the same way", () => {
    const { doc, feature } = drawerWith(0);
    const [fresh] = rabbetOps(drawerWith(1).doc);
    expect(fresh.regions?.length).toBe(4);
    doc.operations.push({ ...fresh, entityIds: [] }); // its areas name another document's shapes
    regenerateFeature(doc, feature.id, { joinery: 1 }, { createOps: true });
    expect(rabbetOps(doc)).toHaveLength(1);
    expect([...rabbetOps(doc)[0].entityIds].sort()).toEqual(rabbetIds(feature));
    expect(codes(doc)).not.toContain("cuts-nothing");
  });
});

describe("the Edit dialog", () => {
  function edit(doc: CADDocument, feature: FeatureInstance) {
    openGeneratorDialog({ doc, pushHistory: () => {}, solve: () => {}, gen: drawer, editFeatureId: feature.id });
    const dialog = [...document.querySelectorAll<HTMLElement>(".tp-dialog")].pop()!;
    const joint = [...dialog.querySelectorAll("select")].find((s) =>
      [...s.options].some((o) => /rabbet/i.test(o.text)),
    )!;
    const box = [...dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((i) =>
      i.closest("label")?.textContent?.includes("Create toolpaths"),
    );
    return {
      choose(name: RegExp) {
        joint.value = [...joint.options].find((o) => name.test(o.text))!.value;
        joint.dispatchEvent(new Event("input", { bubbles: true }));
        joint.dispatchEvent(new Event("change", { bubbles: true }));
      },
      box,
      offered: () => !!box && box.closest<HTMLElement>(".tp-field")!.style.display !== "none",
      apply: () => [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Update")!.click(),
      toasts: () => [...document.querySelectorAll(".toast")].map((t) => t.textContent).join("\n"),
    };
  }
  const settle = () => new Promise((r) => setTimeout(r, 250)); // fields are re-read 150 ms after a change

  it("offers the new cut when the edit brings one, ticked, and only then", async () => {
    const { doc, feature } = drawerWith(0);
    const d = edit(doc, feature);
    expect(d.offered()).toBe(false);
    d.choose(/rabbet/i);
    await settle();
    expect(d.offered()).toBe(true);
    expect(d.box!.checked).toBe(true);
    d.apply();
    expect(rabbetOps(doc)).toHaveLength(1);
    expect(d.toasts()).not.toMatch(/no toolpath/i);
  });

  it("unticked, it leaves the toolpaths alone and says what is missing", async () => {
    const { doc, feature } = drawerWith(0);
    const d = edit(doc, feature);
    d.choose(/rabbet/i);
    await settle();
    expect(d.box).toBeDefined();
    d.box!.checked = false;
    d.apply();
    expect(rabbetOps(doc)).toHaveLength(0);
    expect(d.toasts()).toMatch(/no toolpath/i);
    expect(d.toasts()).not.toMatch(/hole|circle/i); // a rabbet is neither
  });

  it("offers nothing for a part that has no toolpaths", async () => {
    const { doc, feature } = drawerWith(0, false);
    const d = edit(doc, feature);
    d.choose(/rabbet/i);
    await settle();
    expect(d.offered()).toBe(false);
  });
});
