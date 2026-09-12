import { describe, it, expect } from "vitest";
import {
  cursorReadout,
  patternStatusLabel,
  scaleForZoomPercent,
  solveStatusLabel,
  zoomPercent,
} from "../src/ui/statusBar";
import type { SolveResult } from "../src/solver/solver";
import { MM_PER_INCH } from "../src/core/units";
import { COLORS } from "../src/view/colors";

const res = (o: Partial<SolveResult>): SolveResult => ({
  hasConstraints: true,
  converged: true,
  residualNorm: 0,
  dof: 0,
  variables: 8, // nonzero by default → there is solvable geometry (override to 0 for "empty")
  equations: 8,
  ...o,
});

describe("solveStatusLabel", () => {
  it("shows nothing when there is no solvable geometry (empty canvas)", () => {
    expect(solveStatusLabel(null)).toBeNull();
    expect(solveStatusLabel(res({ variables: 0, dof: 0 }))).toBeNull();
  });

  it("reads under-constrained for fresh geometry even before any constraint (SolidWorks model)", () => {
    // Free geometry, no constraints yet: variables > 0, dof > 0, hasConstraints false.
    const l = solveStatusLabel(res({ hasConstraints: false, variables: 4, dof: 4 }))!;
    expect(l.html).toContain("Under-constrained");
    expect(l.html).toContain("4");
  });

  it("reads 'Fully constrained' at DOF 0", () => {
    const l = solveStatusLabel(res({ dof: 0 }))!;
    expect(l.html).toContain("Fully constrained");
    expect(l.tooltip).toMatch(/can't move|loose/i);
  });

  it("names the under-constrained state in plain language, not a bare DOF number", () => {
    const l = solveStatusLabel(res({ dof: 5 }))!;
    expect(l.html).toContain("Under-constrained");
    expect(l.html).toContain("5");
    // The tooltip must explain what DOF means and that geometry can move.
    expect(l.tooltip).toMatch(/degrees of freedom/i);
    expect(l.tooltip).toMatch(/can move|shift/i);
  });

  it("reads fully constrained when nothing is loose, even with free DOF (feature-only sketch)", () => {
    // A generator feature has free solver DOF but is controlled, so the caller
    // passes hasUnderDefined=false — the bar must agree with the layer-coloured
    // geometry, not contradict it with "under-constrained".
    const l = solveStatusLabel(res({ dof: 4, variables: 4 }), false)!;
    expect(l.html).toContain("Fully constrained");
  });

  it("respects an explicit hasUnderDefined=true even at a low DOF", () => {
    const l = solveStatusLabel(res({ dof: 2, variables: 8 }), true)!;
    expect(l.html).toContain("Under-constrained");
  });

  it("singularises the tooltip at DOF 1", () => {
    const l = solveStatusLabel(res({ dof: 1 }))!;
    expect(l.tooltip).toContain("1 degree of freedom");
  });

  it("flags a non-converged solve as over-constrained/conflicting", () => {
    const l = solveStatusLabel(res({ converged: false, dof: 0 }))!;
    expect(l.html).toMatch(/over-constrained|conflict/i);
    expect(l.color).toBe("var(--danger)");
  });
});

describe("the solve readout joins the number to the geometry", () => {
  it("names the colour the canvas is already painting", () => {
    // The canvas draws loose geometry blue and the bar reports a count; nothing
    // told a newcomer those were the same fact. The tooltip is the only place
    // the two can be joined, since the canvas has no legend.
    const l = solveStatusLabel(res({ dof: 3 }))!;
    expect(l.tooltip).toMatch(/blue/i);
    expect(COLORS.entityUnderDefined, "there must BE a distinct blue to name").toBeTruthy();
  });

  it("offers the click only in the state that has something to select", () => {
    // A pointer cursor over "Fully constrained" that does nothing when clicked
    // is worse than no cursor at all.
    expect(solveStatusLabel(res({ dof: 3 }))!.actionable).toBe(true);
    expect(solveStatusLabel(res({ dof: 0 }))!.actionable).toBeFalsy();
    expect(solveStatusLabel(res({ converged: false, dof: 2 }))!.actionable).toBeFalsy();
  });

  it("says what the click does, or nobody clicks a line of plain text", () => {
    expect(solveStatusLabel(res({ dof: 3 }))!.tooltip).toMatch(/click/i);
  });
});

describe("patternStatusLabel", () => {
  it("says nothing when no pattern needs attention", () => {
    expect(patternStatusLabel(0)).toBe("");
  });

  it("offers the shortcut for patterns a regenerate can actually fix", () => {
    expect(patternStatusLabel(1)).toBe("⟳ 1 pattern stale — Ctrl+Shift+P");
    expect(patternStatusLabel(3)).toBe("⟳ 3 patterns stale — Ctrl+Shift+P");
  });

  // The defect this exists for: a pattern whose panel was deleted is stale and
  // CANNOT be regenerated. Counted as plain "stale" it sat there forever beside
  // a shortcut that did nothing and explained nothing.
  it("names a blocked pattern separately, and never offers the shortcut for it", () => {
    const l = patternStatusLabel(1, 1);
    expect(l).not.toContain("Ctrl+Shift+P");
    expect(l).toContain("panel it fills was deleted");
  });

  it("subtracts blocked patterns from the count the shortcut can clear", () => {
    const l = patternStatusLabel(3, 1);
    expect(l).toContain("2 patterns stale");
    expect(l).toContain("1 pattern can't regenerate");
  });

  it("never reports a negative count when blocked outnumbers stale", () => {
    // A boundary replaced by an open polyline is blocked without changing the
    // source hash, so blockedCount can exceed staleCount.
    expect(patternStatusLabel(0, 2)).toBe(
      "⚠ 2 patterns can't regenerate — the panel it fills was deleted",
    );
  });
});

/**
 * The zoom readout had no test and no settled meaning. It was `scale * 10`,
 * i.e. 100% at 10 px/mm, under a comment claiming "1px ≈ 1 screen unit" (which
 * would be `* 100`), while a comment in dimensionLeaderExtender.test.ts read
 * 1.6 px/mm as "~55%" (which is neither). Three beliefs, one line, nothing
 * asserting any of them.
 *
 * 100% now means ACTUAL SIZE: a part measures on screen what it measures in the
 * material. That is the reading this app's percentage can usefully have — it is
 * the question a CAM user actually asks of a zoom number, it is what the mm-unit
 * design tools showing a percentage mean by it (Inkscape, Illustrator), and it
 * does not move when the document switches mm↔inch. AutoCAD and Fusion show no
 * percentage at all, so neither contradicts this.
 *
 * "Actual size" is at the browser's NOMINAL resolution: CSS defines 1in = 96px,
 * so it is exact in CSS pixels and only as true on glass as the display's real
 * pixel pitch is to 96dpi. Every tool that shows a percentage has this caveat.
 */
describe("zoomPercent", () => {
  it("reads 100% when one model inch covers one CSS inch", () => {
    // Not a restatement of the formula: 96 CSS px per inch is the CSS spec's
    // own definition, so this pins the readout to a fact outside this module.
    const scaleAt100 = scaleForZoomPercent(100); // px per mm
    expect(MM_PER_INCH * scaleAt100).toBeCloseTo(96, 6);
    expect(zoomPercent(scaleAt100)).toBe(100);
  });

  it("halves and doubles with the scale", () => {
    const s = scaleForZoomPercent(100);
    expect(zoomPercent(s / 2)).toBe(50);
    expect(zoomPercent(s * 2)).toBe(200);
  });

  it("does NOT call 10 px/mm actual size — that was the old magic number", () => {
    expect(zoomPercent(10)).not.toBe(100);
  });

  it("never rounds to a meaningless 0% at the zoomed-out limit", () => {
    // MIN_SCALE is 0.02 px/mm (viewport.ts). The old `* 10` showed "0%" there.
    expect(zoomPercent(0.02)).toBeGreaterThan(0);
  });

  it("stays an integer percentage across the whole zoom range", () => {
    for (const s of [0.02, 0.5, 1.6, 3, 10, 400]) {
      expect(Number.isInteger(zoomPercent(s))).toBe(true);
    }
  });
});

describe("cursorReadout", () => {
  // The usual project: 120 x 100 stock placed at (50,50), origin centred — so
  // resolveOrigin is world (110,100) and that is what G-code calls X0 Y0.
  const centred = { ox: 110, oy: 100 };

  it("reads zero where the origin glyph is drawn", () => {
    // Driven in the app before this existed: hovering the marker read
    // "X 110.00 Y 100.00" while the posted program called the same point X0 Y0.
    expect(cursorReadout({ x: 110, y: 100 }, centred, "mm")).toEqual({
      x: "0.00",
      y: "0.00",
    });
  });

  it("agrees with the coordinates the program is posted in", () => {
    // The NEMA 23 bolt hole at world (86.43, 76.43) posts as X-23.57 Y-23.57.
    expect(cursorReadout({ x: 86.43, y: 76.43 }, centred, "mm")).toEqual({
      x: "-23.57",
      y: "-23.57",
    });
  });

  it("is signed about which side of the origin the cursor is on", () => {
    expect(cursorReadout({ x: 170, y: 150 }, centred, "mm")).toEqual({
      x: "60.00",
      y: "50.00",
    });
    expect(cursorReadout({ x: 50, y: 50 }, centred, "mm")).toEqual({
      x: "-60.00",
      y: "-50.00",
    });
  });

  it("follows the origin corner, not the canvas", () => {
    // origin: left/front on the same stock — the front-left corner becomes zero
    // and every reading turns positive.
    const frontLeft = { ox: 50, oy: 50 };
    expect(cursorReadout({ x: 110, y: 100 }, frontLeft, "mm")).toEqual({
      x: "60.00",
      y: "50.00",
    });
  });

  it("converts inches at the unit's own precision", () => {
    // 25.4mm right of a centred origin is exactly one inch.
    expect(cursorReadout({ x: 135.4, y: 100 }, centred, "in")).toEqual({
      x: "1.000",
      y: "0.000",
    });
  });

  it("subtracts in mm, then converts ONCE", () => {
    // Formatting each term first and subtracting the display values loses the
    // third decimal: 110.015 and 110 both round to 4.331in, so that route reads
    // "0.000" for a cursor that is 0.001in off the origin. Chosen by search —
    // the obvious 25.4mm case gives the same answer either way and guards
    // nothing. Mutation-checked against exactly that wrong implementation.
    expect(cursorReadout({ x: 110.015, y: 100 }, centred, "in").x).toBe("0.001");
  });

  it("never shows a negative zero", () => {
    // The WCS zero is usually mid-stock, so the cursor crosses it constantly;
    // a hair to the left used to format as "-0.00".
    expect(cursorReadout({ x: 109.999, y: 99.999 }, centred, "mm")).toEqual({
      x: "0.00",
      y: "0.00",
    });
    expect(cursorReadout({ x: 109.99, y: 100 }, centred, "in")).toEqual({
      x: "0.000",
      y: "0.000",
    });
    // ...but a real negative still keeps its sign.
    expect(cursorReadout({ x: 109.9, y: 100 }, centred, "mm").x).toBe("-0.10");
  });
});
