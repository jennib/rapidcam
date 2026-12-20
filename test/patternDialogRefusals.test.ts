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
import { openCircularPatternDialog, openLinearPatternDialog } from "../src/ui/patternDialogs";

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

const modeSel = () => document.querySelector<HTMLSelectElement>(".tp-dialog-body select");

/** Named rather than positional: the fields run countX, spacingX, countY,
 *  spacingY, and a positional helper had me reading a refusal of countY=20 as
 *  a refusal of countX=3.
 *
 *  `mode` is explicit in every call. The dialog defaults a NEW pattern to a gap,
 *  where 0 is the seamless case rather than the stacking one — leaving it implied
 *  silently changed what several of these tests were asserting. */
function apply(
  v: { countX: string; spacingX: string; countY: string; spacingY: string },
  mode: "step" | "gap" = "step",
) {
  const sel = modeSel();
  if (sel) {
    sel.value = mode;
    sel.dispatchEvent(new Event("change"));
  }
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

  it("refuses a STEP of 0 that would stack the copies on the original", () => {
    const { doc } = docWithSelectedCircle();
    openLinearPatternDialog(doc, () => {});
    apply({ countX: "3", spacingX: "0", countY: "1", spacingY: "0" });

    expect(circles(doc)).toHaveLength(1); // nothing made
    expect(toastText()).toMatch(/stack the copies/i);
  });

  // The counterpart to the refusal above, and the reason it had to start
  // measuring the step rather than the number in the box: a gap of 0 is the
  // seamless tiling the dialog now opens with, not a mistake.
  it("accepts a GAP of 0 — that is a seamless tiling, not stacked copies", () => {
    const { doc } = docWithSelectedCircle();
    openLinearPatternDialog(doc, () => {});
    apply({ countX: "3", spacingX: "0", countY: "1", spacingY: "0" }, "gap");

    expect(circles(doc)).toHaveLength(3);
    expect(toastText()).not.toMatch(/stack the copies/i);
  });

  it("still refuses a gap negative enough to collapse the step", () => {
    const { doc } = docWithSelectedCircle(); // radius 5, so 10 wide
    openLinearPatternDialog(doc, () => {});
    apply({ countX: "3", spacingX: "-10", countY: "1", spacingY: "0" }, "gap");

    expect(circles(doc)).toHaveLength(1); // nothing made
    expect(toastText()).toMatch(/stack the copies/i);
  });

  it("accepts a NEGATIVE step: copies run the other way, never onto the original", () => {
    // A nest that turns a patterned part writes exactly this (one axis of a
    // quarter-turned pattern runs backwards), so re-applying the pattern after
    // a nest must not be refused as "spacing of 0".
    const { doc } = docWithSelectedCircle();
    openLinearPatternDialog(doc, () => {});
    apply({ countX: "3", spacingX: "-20", countY: "1", spacingY: "0" });

    expect(circles(doc)).toHaveLength(3);
    expect(toastText()).not.toMatch(/stack the copies/i);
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

    // Centre-to-centre explicitly: this test is about the BOUNDARY culling, and
    // its arithmetic below is written in steps. Left implicit it inherited the
    // dialog's new gap default, where 40 means a 40 gap on a 10-wide motif — a
    // 50 step, and a different set of survivors.
    const sel = modeSel();
    if (sel) {
      sel.value = "step";
      sel.dispatchEvent(new Event("change"));
    }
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

/**
 * The circular pattern dialog, and the one setting that stacks every copy.
 *
 * Found by drawing a bolt circle for the "drill a ring of holes" guide. The dialog's default centre
 * is the centroid of the selection, which for a single circle IS the circle's own centre. Pressing
 * Create with it made six circles at exactly 70,90 (measured in the app), with no warning: the
 * drawing looks like one hole, and a Drill toolpath on it plunges the same hole six times. The
 * linear dialog has refused its equivalent (a step of 0) since the refusals above.
 */
describe("the circular pattern dialog", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  /** Count, Centre X, Centre Y, Total angle, in dialog order. */
  const set = (v: { count?: string; cx?: string; cy?: string }) => {
    const f = fields();
    if (v.count !== undefined) f[0].value = v.count;
    if (v.cx !== undefined) f[1].value = v.cx;
    if (v.cy !== undefined) f[2].value = v.cy;
  };

  it("makes a ring when the centre is somewhere else (the control)", () => {
    const { doc } = docWithSelectedCircle(); // circle at 30,30
    openCircularPatternDialog(doc, () => {});
    // Origin-agnostic: the fields are in WCS, so move the default centre 30 mm along X.
    const cx = String(Number(fields()[1].value) + 30);
    set({ count: "6", cx });
    applyBtn()?.click();

    expect(circles(doc)).toHaveLength(6);
    expect(dialogOpen()).toBe(false);
  });

  it("refuses the DEFAULT centre of a lone circle: every copy would land on it", () => {
    const { doc } = docWithSelectedCircle();
    openCircularPatternDialog(doc, () => {});
    applyBtn()?.click(); // nothing typed: the dialog's own defaults

    expect(circles(doc)).toHaveLength(1); // nothing made
    expect(toastText()).toMatch(/own centre/i);
    expect(toastText()).toMatch(/more than once/i);
    expect(dialogOpen()).toBe(true); // open, so the centre can be corrected
  });

  it("refuses a circle on the centre even when other shapes are selected with it", () => {
    const { doc, c } = docWithSelectedCircle();
    const other = doc.add(new CircleEntity({ x: 80, y: 30 }, 5));
    other.selected = true;
    openCircularPatternDialog(doc, () => {});
    // The centroid of the two is 55,30, so type the first circle's own centre instead.
    set({ cx: String(Number(fields()[1].value) + (c.center.x - 55)) });
    applyBtn()?.click();

    expect(circles(doc)).toHaveLength(2);
    expect(toastText()).toMatch(/own centre/i);
  });

  it("still refuses when the centre is a hair off, as typed numbers often are", () => {
    // The dialog shows two decimals; a circle at 30.004 displays as 30.00, so the default centre
    // is not EXACTLY the circle's. Copies 0.004 mm apart are the same hole to the cutter.
    const { doc, c } = docWithSelectedCircle();
    c.center = { x: 30.004, y: 30 };
    openCircularPatternDialog(doc, () => {});
    applyBtn()?.click();

    expect(circles(doc)).toHaveLength(1);
    expect(toastText()).toMatch(/own centre/i);
  });

  it("does NOT refuse a rectangle patterned about its own centre", () => {
    // The control that keeps the rule from being over-broad: turning a rectangle about its middle
    // makes six DIFFERENT outlines (a star of overlapping rectangles), not six stacked ones.
    const doc = new CADDocument({ width: 300, height: 300 });
    const r = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 60, y: 40 }));
    r.selected = true;
    openCircularPatternDialog(doc, () => {});
    applyBtn()?.click();

    // Six instances: the rotated ones are outlines rather than RectEntitys, so count the pattern.
    expect(doc.patterns).toHaveLength(1);
    expect(doc.patterns[0].instanceIds.flat().length + 1).toBeGreaterThanOrEqual(6);
    expect(toastText()).not.toMatch(/own centre/i);
    expect(dialogOpen()).toBe(false);
  });
});
