// @vitest-environment happy-dom
/**
 * Three faults in the pattern dialog, found by driving the pattern surface.
 *
 * The pattern ENGINE is thoroughly tested (test/patterns.test.ts, 18 tests on
 * id-stable regeneration, variable counts, clamping and staleness). None of it
 * reaches the dialog, which is where all three of these live.
 *
 *   1. Spacing of 0 with a count above 1 stacks every copy exactly on the
 *      original. Measured: countX 3, spacingX 0 gives three circles all at
 *      30,30 — the drawing looks unchanged and the toolpath cuts the contour
 *      three times.
 *   2. Winding an existing pattern back to 1x1 did nothing and said nothing,
 *      although `regenerateLinearPattern` collapses it correctly on its own.
 *   3. Every validation toast fired as the dialog CLOSED, so being told what
 *      was wrong cost you the other three fields.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import { createLinearPattern } from "../src/model/patternEngine";
import { openLinearPatternDialog } from "../src/ui/patternDialogs";

function docWithSelectedCircle() {
  const doc = new CADDocument({ width: 300, height: 300 });
  const c = doc.add(new CircleEntity({ x: 30, y: 30 }, 5));
  c.selected = true;
  return { doc, c };
}

/** The four text fields. Dialog order interleaves the axes. */
function fields() {
  return [...document.querySelectorAll<HTMLInputElement>(".tp-dialog-body input")];
}
const applyBtn = () => document.querySelector<HTMLButtonElement>(".tp-apply-btn");
const dialogOpen = () => !!document.querySelector(".tp-dialog-body");
const toastText = () =>
  [...document.querySelectorAll('[role="status"]')].map((t) => t.textContent).join(" | ");
const circles = (doc: CADDocument) => doc.entities.filter((e) => e instanceof CircleEntity);

/** Named rather than positional: the fields run countX, spacingX, countY,
 *  spacingY, and a positional helper had me reading a refusal of countY=20 as
 *  a refusal of countX=3. */
function apply(v: { countX: string; spacingX: string; countY: string; spacingY: string }) {
  const f = fields();
  f[0].value = v.countX;
  f[1].value = v.spacingX;
  f[2].value = v.countY;
  f[3].value = v.spacingY;
  applyBtn()?.click();
}

describe("the linear pattern dialog", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("creates the copies it was asked for", () => {
    // The positive control everything below is measured against.
    const { doc } = docWithSelectedCircle();
    openLinearPatternDialog(doc, () => {});
    apply({ countX: "3", spacingX: "20", countY: "1", spacingY: "0" });

    expect(circles(doc)).toHaveLength(3);
    expect(dialogOpen()).toBe(false); // and it closes when it worked
  });

  it("refuses a spacing of 0 that would stack the copies on the original", () => {
    const { doc } = docWithSelectedCircle();
    openLinearPatternDialog(doc, () => {});
    apply({ countX: "3", spacingX: "0", countY: "1", spacingY: "0" });

    expect(circles(doc)).toHaveLength(1); // nothing made
    expect(toastText()).toMatch(/stack the copies/i);
  });

  it("allows 0 spacing on an axis that only has one copy", () => {
    // countY is 1, so spacingY is meaningless rather than dangerous. Refusing
    // it would block the ordinary single-row pattern.
    const { doc } = docWithSelectedCircle();
    openLinearPatternDialog(doc, () => {});
    apply({ countX: "3", spacingX: "20", countY: "1", spacingY: "0" });
    expect(circles(doc)).toHaveLength(3);
  });

  it("keeps the dialog OPEN when it refuses, so the other fields survive", () => {
    const { doc } = docWithSelectedCircle();
    openLinearPatternDialog(doc, () => {});
    apply({ countX: "3", spacingX: "0", countY: "1", spacingY: "0" });

    expect(dialogOpen()).toBe(true);
    expect(fields()[0].value).toBe("3"); // still there to correct
  });

  it("says a new pattern needs more than one copy instead of doing nothing", () => {
    const { doc } = docWithSelectedCircle();
    openLinearPatternDialog(doc, () => {});
    apply({ countX: "1", spacingX: "20", countY: "1", spacingY: "20" });

    expect(doc.patterns).toHaveLength(0);
    expect(toastText()).toMatch(/more than one copy/i);
    expect(dialogOpen()).toBe(true);
  });

  it("lets an EXISTING pattern be wound back to 1x1, removing its copies", () => {
    // The engine has always handled this; the dialog returned early and blocked
    // it, so the Re-apply button looked dead.
    const { doc, c } = docWithSelectedCircle();
    const pat = createLinearPattern(doc, [c.id], {
      countX: 3,
      countY: 1,
      spacingX: 20,
      spacingY: 0,
    });
    expect(circles(doc)).toHaveLength(3);
    for (const e of doc.entities) e.selected = pat.sourceIds.includes(e.id);

    openLinearPatternDialog(doc, () => {});
    apply({ countX: "1", spacingX: "20", countY: "1", spacingY: "0" });

    expect(circles(doc)).toHaveLength(1);
    expect(pat.instanceIds.flat()).toEqual([]);
  });

  it("refuses a count that is not a number, and keeps what you typed", () => {
    const { doc } = docWithSelectedCircle();
    openLinearPatternDialog(doc, () => {});
    apply({ countX: "not-a-count", spacingX: "20", countY: "1", spacingY: "20" });

    expect(circles(doc)).toHaveLength(1);
    expect(toastText()).toMatch(/invalid count/i);
    expect(dialogOpen()).toBe(true);
    expect(fields()[1].value).toBe("20"); // spacingX kept
  });
});

describe("the boundary control", () => {
  // Each dialog appends to document.body; without this the previous test's
  // dialog is still there and every query reads both.
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  const checkboxes = () => [
    ...document.querySelectorAll<HTMLInputElement>('.tp-dialog-body input[type="checkbox"]'),
  ];
  const labels = () =>
    [...document.querySelectorAll(".tp-dialog-body .tp-field label")].map((l) => l.textContent);

  function docWithMotifInsidePanel() {
    const doc = new CADDocument({ width: 400, height: 400 });
    const motif = doc.add(new CircleEntity({ x: 30, y: 30 }, 5));
    const panel = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 200, y: 100 }));
    motif.selected = true;
    panel.selected = true;
    return { doc, motif, panel };
  }

  it("offers to confine the pattern when the selection encloses itself", () => {
    const { doc } = docWithMotifInsidePanel();
    openLinearPatternDialog(doc, () => {});
    expect(labels()).toContain("Fill the enclosing rectangle only");
  });

  it("does not offer it for a bare motif with nothing around it", () => {
    // Positive control: the option appears because of the ENCLOSING shape, not
    // merely because a pattern dialog is open.
    const { doc } = docWithSelectedCircle();
    openLinearPatternDialog(doc, () => {});
    expect(labels()).not.toContain("Fill the enclosing rectangle only");
    expect(checkboxes()).toHaveLength(2); // the two mirror boxes, and no more
  });

  it("is off by default, so selecting a surround still patterns both", () => {
    const { doc, panel } = docWithMotifInsidePanel();
    openLinearPatternDialog(doc, () => {});
    const box = checkboxes().find((_, i) => i === 2);
    expect(box?.checked).toBe(false);

    fields()[0].value = "2";
    fields()[1].value = "40";
    applyBtn()!.click();
    // Unticked, the rectangle is still part of the motif and gets copied.
    expect(doc.patterns[0].boundaryId).toBeUndefined();
    expect(doc.patterns[0].sourceIds).toContain(panel.id);
  });

  it("ticking it makes the shape the boundary and drops it from the motif", () => {
    const { doc, motif, panel } = docWithMotifInsidePanel();
    openLinearPatternDialog(doc, () => {});
    checkboxes()[2].checked = true;

    fields()[0].value = "6";
    fields()[1].value = "40";
    applyBtn()!.click();

    const pat = doc.patterns[0];
    expect(pat.boundaryId).toBe(panel.id);
    expect(pat.sourceIds).toEqual([motif.id]);
    expect(pat.sourceIds).not.toContain(panel.id);
    // The r=5 motif sits at x=30, so six columns at 40 put copies at 70, 110,
    // 150, 190 and 230. The panel reaches x=200: the 190 copy (185..195) fits,
    // the 230 one does not. Five asked for, four generated — culling bit.
    expect(pat.instanceIds).toHaveLength(4);
  });
});
