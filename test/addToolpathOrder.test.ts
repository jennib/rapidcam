// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { buildLintContext, insertIndexForNewOp, lintGCode } from "../src/cam/lint";
import { type CAMOperation, seversOutline } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity, type Entity, LineEntity, RectEntity } from "../src/model/entities";
import { closeAllModals } from "../src/ui/modal";
import { mountCamBar } from "./support/camBar";

/**
 * A new toolpath goes before the outline that would cut its part free.
 *
 * "+ Add Toolpath" appended every toolpath, so a hole added after its part's
 * outline ran on a loose part. Pre-flight said so every time, in jobs 3 and 5 of
 * the v3 benchmark, and each time the fix was a hand drag. The place is
 * pre-flight's own test, so these tests hold the dialog to the check: after an
 * Apply, `cut-free-before-finish` must be silent.
 */

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
});
afterEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
});

const cutFree = (doc: CADDocument) =>
  lintGCode("", buildLintContext(doc)).filter((f) => f.code === "cut-free-before-finish");

const through = (doc: CADDocument, op: CAMOperation) =>
  seversOutline(op, { thickness: doc.stockThickness, isLaser: doc.isLaser });

/** Select exactly `es`, open "+ Add Toolpath", press Apply, return the toolpath it made. */
function addToolpath(doc: CADDocument, ...es: Entity[]): CAMOperation {
  for (const e of doc.entities) e.selected = es.includes(e);
  closeAllModals();
  document.body.innerHTML = "";
  const host = document.createElement("div");
  document.body.appendChild(host);
  mountCamBar(host, doc);
  const add = [...host.querySelectorAll<HTMLButtonElement>("button.cam-add-btn")].find((b) =>
    b.textContent?.includes("Add Toolpath"),
  );
  if (!add) throw new Error("no '+ Add Toolpath' button");
  add.click();
  const before = new Set(doc.operations.map((o) => o.id));
  (document.querySelector(".tp-dialog .tp-apply-btn") as HTMLButtonElement).click();
  const made = doc.operations.find((o) => !before.has(o.id));
  if (!made) throw new Error("Apply made no toolpath");
  return made;
}

/** Two 120 × 80 parts side by side, cut through. */
function twoParts(): { doc: CADDocument; left: RectEntity; right: RectEntity } {
  const doc = new CADDocument({ width: 400, height: 200 }, "mm");
  doc.stockThickness = 12;
  const left = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 130, y: 90 })) as RectEntity;
  const right = doc.add(new RectEntity({ x: 200, y: 10 }, { x: 320, y: 90 })) as RectEntity;
  return { doc, left, right };
}

/** The outline cut through, as the user sets it: the dialog's own depth default is not through. */
function outlineThrough(doc: CADDocument, part: RectEntity): CAMOperation {
  const op = addToolpath(doc, part);
  op.depth = -doc.stockThickness;
  expect(through(doc, op)).toBe(true); // control: this outline frees its part
  return op;
}

const order = (doc: CADDocument) => doc.operations.map((o) => o.id);

describe("a toolpath added after its part's outline", () => {
  test("goes before the outline, and pre-flight is silent", () => {
    const { doc, left } = twoParts();
    const outline = outlineThrough(doc, left);
    const hole = addToolpath(doc, doc.add(new CircleEntity({ x: 50, y: 50 }, 10)));
    expect(order(doc)).toEqual([hole.id, outline.id]);
    expect(cutFree(doc)).toEqual([]);
  });

  test("says where it went", () => {
    const { doc, left } = twoParts();
    const outline = outlineThrough(doc, left);
    addToolpath(doc, doc.add(new CircleEntity({ x: 50, y: 50 }, 10)));
    expect(document.body.textContent).toContain(`Placed before "${outline.name}"`);
  });

  test("goes before the FIRST outline that frees it, keeping the rest of the order", () => {
    const { doc, left, right } = twoParts();
    const rightOutline = outlineThrough(doc, right);
    const leftOutline = outlineThrough(doc, left);
    // A second outline lap over the left part, after the first: also through.
    const lap = addToolpath(doc, left);
    lap.depth = -doc.stockThickness;
    const hole = addToolpath(doc, doc.add(new CircleEntity({ x: 50, y: 50 }, 10)));
    expect(order(doc)).toEqual([rightOutline.id, hole.id, leftOutline.id, lap.id]);
    expect(cutFree(doc)).toEqual([]);
  });
});

describe("what still goes at the end", () => {
  test("a hole in a part whose outline does not cut through (a shallow profile frees nothing)", () => {
    const { doc, left } = twoParts();
    const shallow = addToolpath(doc, left);
    expect(through(doc, shallow)).toBe(false); // the dialog's own default depth
    const hole = addToolpath(doc, doc.add(new CircleEntity({ x: 50, y: 50 }, 10)));
    expect(order(doc)).toEqual([shallow.id, hole.id]);
  });

  test("a hole in a different part", () => {
    const { doc, left } = twoParts();
    const outline = outlineThrough(doc, left);
    const hole = addToolpath(doc, doc.add(new CircleEntity({ x: 260, y: 50 }, 10)));
    expect(order(doc)).toEqual([outline.id, hole.id]);
    expect(document.body.textContent).not.toContain("Placed before");
  });

  test("an outline added after its holes", () => {
    const { doc, left } = twoParts();
    const hole = addToolpath(doc, doc.add(new CircleEntity({ x: 50, y: 50 }, 10)));
    const outline = outlineThrough(doc, left);
    expect(order(doc)).toEqual([hole.id, outline.id]);
  });

  test("a second toolpath on the outline itself (a finishing lap is not inside its own part)", () => {
    const { doc, left } = twoParts();
    const outline = outlineThrough(doc, left);
    const lap = addToolpath(doc, left);
    expect(order(doc)).toEqual([outline.id, lap.id]);
  });
  test("a second lap on an outline drawn as separate lines", () => {
    const doc = new CADDocument({ width: 400, height: 200 }, "mm");
    doc.stockThickness = 12;
    const c = [
      { x: 10, y: 10 },
      { x: 130, y: 10 },
      { x: 130, y: 90 },
      { x: 10, y: 90 },
    ];
    const sides = c.map((a, i) => doc.add(new LineEntity(a, c[(i + 1) % 4])));
    const outline = addToolpath(doc, ...sides);
    outline.depth = -doc.stockThickness;
    expect(through(doc, outline)).toBe(true);
    const lap = addToolpath(doc, ...sides);
    expect(order(doc)).toEqual([outline.id, lap.id]);
  });
});

describe("editing", () => {
  test("an edited toolpath keeps its place, even where a new one would move", () => {
    const { doc, left } = twoParts();
    const hole = addToolpath(doc, doc.add(new CircleEntity({ x: 50, y: 50 }, 10)));
    const outline = outlineThrough(doc, left);
    // The user drags the hole after the outline, and edits it.
    doc.operations = [outline, hole];
    expect(insertIndexForNewOp(doc, hole)).toBe(0); // control: as a NEW toolpath it would move
    const host = document.createElement("div");
    document.body.appendChild(host);
    const bar = mountCamBar(host, doc);
    (bar as unknown as { openDialog(op: CAMOperation): void }).openDialog(hole);
    (document.querySelector(".tp-dialog .tp-apply-btn") as HTMLButtonElement).click();
    expect(order(doc)).toEqual([outline.id, hole.id]);
  });
});
