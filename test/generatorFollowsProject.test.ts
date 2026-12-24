// @vitest-environment happy-dom
import { afterEach, describe, expect, test } from "vitest";
import { CADDocument } from "../src/model/document";
import { GENERATORS, regenerateStaleFeatures } from "../src/generators/index";
import { Sketch } from "../src/generators/sketch";
import { openGeneratorDialog } from "../src/ui/generatorDialog";
import type { PolylineEntity } from "../src/model/entities";

/**
 * A generator inserted into a project takes the project's material: the
 * thickness follows the stock (`stock`) and the joint clearance follows the
 * project's fit allowance (`fit`), as formulas, so changing either refits it.
 *
 * Measured before this: a Finger-Joint Box inserted on 17.6 mm ply, stock then
 * changed to 12.1, kept 17.6 mm fingers and 8.8 mm deep grooves. Its thickness
 * was a copy of the stock taken once, in the dialog.
 */

afterEach(() => {
  for (const el of document.querySelectorAll(".tp-backdrop")) el.remove();
});

function openDialog(doc: CADDocument, genId: string): HTMLElement {
  openGeneratorDialog({ doc, pushHistory: () => {}, solve: () => {}, gen: GENERATORS[genId] });
  const dialogs = [...document.querySelectorAll(".tp-dialog")];
  return dialogs[dialogs.length - 1] as HTMLElement;
}

function row(dialog: HTMLElement, labelStarts: string): HTMLElement {
  const r = [...dialog.querySelectorAll(".tp-field")].find((x) =>
    x.querySelector("label")?.textContent?.startsWith(labelStarts),
  );
  if (!r) throw new Error(`no field labelled ${labelStarts}`);
  return r as HTMLElement;
}

function insert(doc: CADDocument, genId: string): void {
  const dialog = openDialog(doc, genId);
  (dialog.querySelector(".tp-apply-btn") as HTMLButtonElement).click();
}

function plyDoc(machineKind: CADDocument["machineKind"] = "mill"): CADDocument {
  const doc = new CADDocument({ width: 600, height: 400 });
  doc.machineKind = machineKind;
  doc.stockThickness = 17.6;
  doc.fitAllowance = 0.2;
  return doc;
}

/** Vertical extent of every polyline the feature drew, rounded — a shape fingerprint. */
function shapes(doc: CADDocument): string {
  return doc.entities
    .filter((e) => e.type === "polyline")
    .map((e) => {
      const ys = (e as PolylineEntity).points.map((p) => p.y);
      const xs = (e as PolylineEntity).points.map((p) => p.x);
      return `${(Math.max(...xs) - Math.min(...xs)).toFixed(2)}x${(Math.max(...ys) - Math.min(...ys)).toFixed(2)}`;
    })
    .join(" ");
}

describe("a fresh insert binds to the project", () => {
  test("the finger box's thickness is `stock` and its clearance is `fit`", () => {
    const doc = plyDoc();
    insert(doc, "finger-box");
    const f = doc.features[0];
    expect(f.paramExprs).toEqual({ thickness: "stock", jointClearance: "fit" });
    expect(f.params.thickness).toBe(17.6);
    expect(f.params.jointClearance).toBe(0.2);
  });

  test("each joint generator with a thickness or a clearance binds them", () => {
    for (const id of ["finger-box", "closed-box", "box-joint", "cross-lap", "bolted-joint", "sliding-box", "cabinet-shelf"]) {
      const doc = plyDoc();
      doc.stockThickness = 6;
      insert(doc, id);
      const exprs = doc.features[0].paramExprs ?? {};
      expect(exprs.thickness, id).toBe("stock");
      expect(exprs.jointClearance, id).toBe("fit");
    }
  });

  test("the dialog shows what each formula comes to, and where it is set", () => {
    const doc = plyDoc();
    const dialog = openDialog(doc, "finger-box");
    const thickness = row(dialog, "Material thickness");
    expect((thickness.querySelector("input") as HTMLInputElement).value).toBe("stock");
    expect(thickness.querySelector(".gen-expr-value")?.textContent).toBe(
      "= 17.60 (Project Settings)",
    );
    const clearance = row(dialog, "Joint clearance");
    expect(clearance.querySelector(".gen-expr-value")?.textContent).toBe(
      "= 0.20 (Project Settings)",
    );
    // In place of the range hint, not beside it: the docked dialog is narrow.
    expect((thickness.querySelector(".gen-range-hint") as HTMLElement).style.display).toBe("none");
    // A plain number has nothing to explain, and keeps its range hint.
    const length = row(dialog, "Length");
    expect((length.querySelector(".gen-expr-value") as HTMLElement).style.display).toBe("none");
    expect((length.querySelector(".gen-range-hint") as HTMLElement).style.display).toBe("");
  });

  test("on a laser too: the kerf is the toolpath's, the clearance is the fit", () => {
    const doc = plyDoc("laser");
    insert(doc, "finger-box");
    const f = doc.features[0];
    expect(f.paramExprs).toEqual({ thickness: "stock", jointClearance: "fit" });
    expect(f.params.jointClearance).toBe(0.2);
  });

  test("editing a feature keeps what it stored, and binds nothing new", () => {
    const doc = plyDoc();
    insert(doc, "finger-box");
    const f = doc.features[0];
    f.paramExprs = undefined; // as a file saved before binding would hold it
    openGeneratorDialog({
      doc,
      pushHistory: () => {},
      solve: () => {},
      gen: GENERATORS["finger-box"],
      editFeatureId: f.id,
    });
    const dialogs = [...document.querySelectorAll(".tp-dialog")];
    const dialog = dialogs[dialogs.length - 1] as HTMLElement;
    (dialog.querySelector(".tp-apply-btn") as HTMLButtonElement).click();
    expect(doc.features[0].paramExprs).toBeUndefined();
  });
});

describe("changing the project refits the part", () => {
  test("new stock thickness → new fingers and grooves, and the groove pocket follows", () => {
    const doc = plyDoc();
    insert(doc, "finger-box");
    const before = shapes(doc);
    doc.stockThickness = 12.1;
    expect(regenerateStaleFeatures(doc)).toBe(true);
    expect(doc.features[0].params.thickness).toBe(12.1);
    expect(shapes(doc)).not.toBe(before);
    // Rebuilt exactly as a fresh insert at 12.1 would draw it.
    const fresh = plyDoc();
    fresh.stockThickness = 12.1;
    insert(fresh, "finger-box");
    expect(shapes(doc)).toBe(shapes(fresh));
    const groove = doc.operations.find((o) => o.name === "Bottom grooves — Pocket");
    expect(groove?.depth).toBeCloseTo(-12.1 / 2, 9);
  });

  test("a new fit allowance → wider joints", () => {
    const doc = plyDoc();
    insert(doc, "finger-box");
    const before = shapes(doc);
    doc.fitAllowance = 0.4;
    expect(regenerateStaleFeatures(doc)).toBe(true);
    expect(doc.features[0].params.jointClearance).toBe(0.4);
    expect(shapes(doc)).not.toBe(before);
  });

  test("nothing bound, nothing rebuilt: a box with typed numbers ignores the stock", () => {
    const doc = plyDoc();
    const dialog = openDialog(doc, "finger-box");
    const t = row(dialog, "Material thickness").querySelector("input") as HTMLInputElement;
    t.value = "17.6";
    (dialog.querySelector(".tp-apply-btn") as HTMLButtonElement).click();
    expect(doc.features[0].paramExprs?.thickness).toBeUndefined();
    doc.stockThickness = 12.1;
    regenerateStaleFeatures(doc);
    expect(doc.features[0].params.thickness).toBe(17.6);
  });
});

describe("the shelf's dados take the clearance", () => {
  const dados = (clearance: number) => {
    const s = new Sketch({ params: { thickness: 18, jointClearance: clearance, topBottomRabbet: 0 } });
    GENERATORS["cabinet-shelf"].build(s);
    return s.entities
      .filter((_, i) => s.entityKeys[i]?.startsWith("dado-left-"))
      .map((e) => {
        const ys = (e as PolylineEntity).points.map((p) => p.y);
        return { lo: Math.min(...ys), hi: Math.max(...ys) };
      });
  };

  test("a dado is the board plus the clearance, about the same centre line", () => {
    const tight = dados(0);
    const loose = dados(0.3);
    expect(loose).toHaveLength(tight.length);
    loose.forEach((d, i) => {
      expect(d.hi - d.lo).toBeCloseTo(18.3, 9);
      expect((d.hi + d.lo) / 2).toBeCloseTo((tight[i].hi + tight[i].lo) / 2, 9);
    });
  });

  test("clearance 0 is the old shelf exactly", () => {
    for (const d of dados(0)) expect(d.hi - d.lo).toBeCloseTo(18, 9);
  });

  test("a rabbet at the panel's end widens inward, not off the panel", () => {
    const s = new Sketch({ params: { height: 600, thickness: 18, jointClearance: 0.3, topBottomRabbet: 1 } });
    GENERATORS["cabinet-shelf"].build(s);
    const spans = s.entities
      .filter((_, i) => s.entityKeys[i]?.startsWith("dado-left-"))
      .map((e) => (e as PolylineEntity).points.map((p) => p.y));
    const bottom = spans[0];
    const top = spans[spans.length - 1];
    expect(Math.min(...bottom)).toBeCloseTo(0, 9);
    expect(Math.max(...bottom)).toBeCloseTo(18.3, 9);
    expect(Math.max(...top)).toBeCloseTo(600, 9);
    expect(Math.min(...top)).toBeCloseTo(600 - 18.3, 9);
  });
});
