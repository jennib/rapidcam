/**
 * Stable (id-preserving) pattern regeneration.
 *
 * Guards the core Phase-1a behaviour: regenerating a pattern reuses the entity
 * ids of surviving instances, only adds/removes the delta, and refreshes
 * geometry in place — so references to surviving copies survive a count/spacing
 * change. Instances are keyed structurally (row,col / k), not by flat index.
 */

import { describe, it, expect } from "vitest";
import { CADDocument } from "../src/model/document";
import { CircleEntity } from "../src/model/entities";
import {
  createLinearPattern,
  regenerateLinearPattern,
  createCircularPattern,
  regenerateCircularPattern,
  createHexPattern,
  isParamStale,
  isSourceStale,
  regenerateStalePatterns,
  reconcileLoadedPatterns,
} from "../src/model/patternEngine";
import type { LinearPatternParams, CircularPatternParams } from "../src/model/patterns";
import { evaluateAll, pinVariableUnits } from "../src/model/variables";
import { applyFile, serializeDoc } from "../src/io/fileio";

function lin(countX: number, countY: number, sx = 20, sy = 20): LinearPatternParams {
  return { countX, countY, spacingX: sx, spacingY: sy };
}
function circ(count: number): CircularPatternParams {
  return { count, cx: 0, cy: 0, totalAngle: Math.PI * 2 };
}
function freshDoc(): CADDocument {
  return new CADDocument({ width: 500, height: 500 });
}
function exists(doc: CADDocument, id: string): boolean {
  return doc.entities.some((e) => e.id === id);
}

describe("stable linear pattern regeneration", () => {
  it("growing the count keeps existing instance ids and only adds new ones", () => {
    const doc = freshDoc();
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    const pat = createLinearPattern(doc, [src.id], lin(3, 1)); // copies at col 1, 2
    const before = pat.instanceIds.flat();
    expect(before.length).toBe(2);

    regenerateLinearPattern(doc, pat, lin(5, 1)); // now 4 copies
    const after = pat.instanceIds.flat();
    expect(after.length).toBe(4);
    expect(after.slice(0, 2)).toEqual(before); // first two preserved
    for (const id of before) expect(exists(doc, id)).toBe(true);
  });

  it("shrinking the count removes only the tail instances", () => {
    const doc = freshDoc();
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    const pat = createLinearPattern(doc, [src.id], lin(5, 1)); // 4 copies
    const all = pat.instanceIds.flat();

    regenerateLinearPattern(doc, pat, lin(3, 1)); // 2 copies
    const kept = pat.instanceIds.flat();
    expect(kept).toEqual(all.slice(0, 2));
    for (const id of all.slice(2)) expect(exists(doc, id)).toBe(false); // tail removed
  });

  it("repositions a surviving instance in place, keeping its id", () => {
    const doc = freshDoc();
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    const pat = createLinearPattern(doc, [src.id], lin(2, 1, 20, 0));
    const id = pat.instanceIds[0][0];
    expect((doc.entities.find((e) => e.id === id) as CircleEntity).center.x).toBeCloseTo(20);

    regenerateLinearPattern(doc, pat, lin(2, 1, 50, 0));
    expect(pat.instanceIds[0][0]).toBe(id); // same id
    expect((doc.entities.find((e) => e.id === id) as CircleEntity).center.x).toBeCloseTo(50);
  });

  it("keys instances by (row,col) so a countX change preserves identity", () => {
    const doc = freshDoc();
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    const pat = createLinearPattern(doc, [src.id], lin(2, 2, 10, 10));
    // order: (0,1), (1,0), (1,1)
    const id01 = pat.instanceIds[0][0];
    const id10 = pat.instanceIds[1][0];
    const id11 = pat.instanceIds[2][0];

    regenerateLinearPattern(doc, pat, lin(3, 2, 10, 10));
    // order: (0,1), (0,2), (1,0), (1,1), (1,2)
    expect(pat.instanceIds[0][0]).toBe(id01);
    expect(pat.instanceIds[2][0]).toBe(id10);
    expect(pat.instanceIds[3][0]).toBe(id11);
  });
});

describe("stable circular pattern regeneration", () => {
  it("growing the count keeps existing instance ids", () => {
    const doc = freshDoc();
    const src = doc.add(new CircleEntity({ x: 100, y: 0 }, 5));
    const pat = createCircularPattern(doc, [src.id], circ(4)); // 3 copies (k=1,2,3)
    const before = pat.instanceIds.flat();
    expect(before.length).toBe(3);

    regenerateCircularPattern(doc, pat, circ(6)); // 5 copies
    const after = pat.instanceIds.flat();
    expect(after.length).toBe(5);
    expect(after.slice(0, 3)).toEqual(before);
  });
});

describe("variable-driven count", () => {
  it("resolves count from a variable expression and updates on a variable change", () => {
    const doc = freshDoc();
    doc.variables.push({ id: "v", name: "n", expr: "3", value: 3 } as never);
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    // countX cache is intentionally stale (0); the expression "n" is the truth.
    const pat = createLinearPattern(doc, [src.id], {
      countX: 0,
      countY: 1,
      spacingX: 20,
      spacingY: 20,
      countXExpr: "n",
    });
    expect(pat.params.countX).toBe(3); // resolved from n=3
    const before = pat.instanceIds.flat();
    expect(before.length).toBe(2); // 3 columns → 2 copies

    doc.variables[0].value = 5; // bump the variable, then regenerate
    regenerateLinearPattern(doc, pat, pat.params);
    expect(pat.params.countX).toBe(5);
    const after = pat.instanceIds.flat();
    expect(after.length).toBe(4);
    expect(after.slice(0, 2)).toEqual(before); // surviving ids stable
  });

  it("accepts a scalar quantity formula in an inch drawing", () => {
    const doc = freshDoc();
    doc.variables.push({ id: "v", name: "quantity", expr: "2*1", value: 0 });
    evaluateAll(doc.variables, doc.dimensions, "in");
    expect(doc.variables[0].value).toBe(2);
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    const pat = createLinearPattern(doc, [src.id], { ...lin(2, 1), countXExpr: "quantity" });
    expect(pat.instanceIds).toHaveLength(1);
  });

  it("keeps explicitly scalar counts unitless across save/reopen and unit changes", () => {
    const doc = freshDoc();
    doc.displayUnit = "in";
    doc.variables.push({ id: "n", name: "quantity", expr: "2", value: 0, kind: "scalar" });
    doc.variables.push({ id: "w", name: "width", expr: "2", value: 0 });
    evaluateAll(doc.variables, doc.dimensions, "in");
    expect(doc.variables.map((v) => v.value)).toEqual([2, 50.8]);
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    createLinearPattern(doc, [src.id], { ...lin(2, 1), countXExpr: "quantity" });
    const reopened = freshDoc();
    applyFile(reopened, JSON.parse(JSON.stringify(serializeDoc(doc, "quantity"))));
    expect(reopened.variables[0].kind).toBe("scalar");
    expect(reopened.patterns[0].instanceIds).toHaveLength(1);
    pinVariableUnits(reopened.variables, "in");
    expect(reopened.variables[0].expr).toBe("2");
    expect(reopened.variables[1].expr).toBe("2in");
    evaluateAll(reopened.variables, reopened.dimensions, "mm");
    expect(reopened.variables.map((v) => v.value)).toEqual([2, 50.8]);
    reopened.variables[0].expr = "4";
    evaluateAll(reopened.variables, reopened.dimensions, "mm");
    expect(regenerateStalePatterns(reopened)).toBe(true);
    expect(reopened.patterns[0].instanceIds).toHaveLength(3);
  });

  it("rounds and clamps a non-integer / sub-minimum count expression", () => {
    const doc = freshDoc();
    doc.variables.push({ id: "v", name: "n", expr: "0.4", value: 0.4 } as never);
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    const pat = createLinearPattern(doc, [src.id], {
      countX: 4,
      countY: 1,
      spacingX: 10,
      spacingY: 10,
      countXExpr: "n",
    });
    expect(pat.params.countX).toBe(1); // round(0.4)=0 → clamped to ≥1
    expect(pat.instanceIds.flat().length).toBe(0);
  });

  it("falls back to the cached count when the expression references an unknown variable", () => {
    const doc = freshDoc();
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    const pat = createLinearPattern(doc, [src.id], {
      countX: 3,
      countY: 1,
      spacingX: 10,
      spacingY: 10,
      countXExpr: "missing",
    });
    expect(pat.params.countX).toBe(3); // bad expr → keep last good cache
    expect(pat.instanceIds.flat().length).toBe(2);
  });
});

describe("auto-regen of param-stale patterns", () => {
  it("regenerates only patterns whose resolved count drifted from a variable change", () => {
    const doc = freshDoc();
    doc.variables.push({ id: "v", name: "n", expr: "3", value: 3 } as never);
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    const pat = createLinearPattern(doc, [src.id], {
      countX: 0,
      countY: 1,
      spacingX: 20,
      spacingY: 20,
      countXExpr: "n",
    });
    const before = pat.instanceIds.flat();
    // A non-parametric pattern (no expr) must be left untouched.
    const src2 = doc.add(new CircleEntity({ x: 0, y: 200 }, 5));
    const pat2 = createCircularPattern(doc, [src2.id], {
      count: 4,
      cx: 0,
      cy: 200,
      totalAngle: Math.PI * 2,
    });
    const before2 = pat2.instanceIds.flat();

    expect(regenerateStalePatterns(doc)).toBe(false); // nothing changed yet

    doc.variables[0].value = 6;
    expect(isParamStale(doc, pat)).toBe(true);
    expect(isParamStale(doc, pat2)).toBe(false);

    expect(regenerateStalePatterns(doc)).toBe(true);
    expect(pat.params.countX).toBe(6);
    expect(pat.instanceIds.flat().length).toBe(5);
    expect(pat.instanceIds.flat().slice(0, 2)).toEqual(before); // surviving ids stable
    expect(pat2.instanceIds.flat()).toEqual(before2); // untouched
  });

  it("mirrors the app commit flow: edit a variable expr -> evaluateAll -> regen", () => {
    // Reproduces app.onVariablesChanged(): the variable's EXPR is updated and
    // evaluateAll recomputes its .value before the pattern (which references the
    // variable in its count expression) is regenerated.
    const doc = freshDoc();
    doc.variables.push({ id: "vt", name: "tabs", expr: "5", value: 5 } as never);
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    const pat = createLinearPattern(doc, [src.id], {
      countX: 0,
      countY: 1,
      spacingX: 10,
      spacingY: 10,
      countXExpr: "tabs",
    });
    expect(pat.params.countX).toBe(5);

    doc.variables[0].expr = "8"; // user edits the variable, app re-evaluates...
    evaluateAll(doc.variables, doc.dimensions, "mm");
    expect(doc.variables[0].value).toBe(8);

    expect(regenerateStalePatterns(doc)).toBe(true); // ...then auto-regenerates
    expect(pat.params.countX).toBe(8);
    expect(pat.instanceIds.flat().length).toBe(7);
  });
});

describe("regenerateStalePatterns (param OR source staleness)", () => {
  it("regenerates a pattern whose source moved, following it with stable ids", () => {
    const doc = freshDoc();
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    const pat = createLinearPattern(doc, [src.id], lin(3, 1, 30, 0)); // copies at x=30,60
    const id1 = pat.instanceIds[0][0];
    expect(isSourceStale(doc, pat)).toBe(false);

    // Move the source (as a variable-driven dimension would after solve).
    src.translate({ x: 0, y: 100 });
    expect(isSourceStale(doc, pat)).toBe(true);

    expect(regenerateStalePatterns(doc)).toBe(true);
    expect(isSourceStale(doc, pat)).toBe(false); // snapshot refreshed
    expect(pat.instanceIds[0][0]).toBe(id1); // id preserved
    const moved = doc.entities.find((e) => e.id === id1) as CircleEntity;
    expect(moved.center.y).toBeCloseTo(100); // instance followed the source
  });

  it("also covers count-from-variable staleness in the same pass", () => {
    const doc = freshDoc();
    doc.variables.push({ id: "v", name: "n", expr: "3", value: 3 } as never);
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    const pat = createLinearPattern(doc, [src.id], {
      countX: 0,
      countY: 1,
      spacingX: 20,
      spacingY: 20,
      countXExpr: "n",
    });
    doc.variables[0].value = 5;
    expect(regenerateStalePatterns(doc)).toBe(true);
    expect(pat.params.countX).toBe(5);
  });

  it("is a no-op when nothing is stale", () => {
    const doc = freshDoc();
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    createLinearPattern(doc, [src.id], lin(3, 1));
    expect(regenerateStalePatterns(doc)).toBe(false);
  });

  // isParamStale compares a pattern's resolved params against its cached ones
  // generically, over every key rather than a hand-listed few. Count staleness
  // is covered above; SPACING is the field that comparison would silently drop,
  // and dropping it leaves the copies sitting at the old pitch with no redraw.
  it("regenerates when a spacing expression's variable changes, moving the copies", () => {
    const doc = freshDoc();
    doc.variables.push({ id: "v", name: "pitch", expr: "30", value: 30 } as never);
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    const pat = createLinearPattern(doc, [src.id], {
      countX: 3,
      countY: 1,
      spacingX: 30,
      spacingY: 20,
      spacingXExpr: "pitch",
    });
    const firstCopy = pat.instanceIds[0][0];
    expect((doc.entities.find((e) => e.id === firstCopy) as CircleEntity).center.x).toBeCloseTo(30);
    expect(isParamStale(doc, pat)).toBe(false);

    doc.variables[0].value = 50;
    expect(isParamStale(doc, pat)).toBe(true);
    expect(regenerateStalePatterns(doc)).toBe(true);

    expect(pat.params.spacingX).toBe(50);
    expect(pat.instanceIds[0][0]).toBe(firstCopy); // key survived, so did the id
    expect((doc.entities.find((e) => e.id === firstCopy) as CircleEntity).center.x).toBeCloseTo(50);
  });
});

describe("reconcileLoadedPatterns (load-time self-correction)", () => {
  it("fixes instanceIds that don't match the resolved count", () => {
    const doc = freshDoc();
    doc.variables.push({ id: "v", name: "n", expr: "4", value: 4 } as never);
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    const i1 = doc.add(new CircleEntity({ x: 20, y: 0 }, 5));
    // Hand-authored mismatch: countXExpr n=4 (wants 3 copies) but only 1 listed.
    doc.patterns.push({
      id: "pat",
      kind: "linear",
      sourceIds: [src.id],
      instanceIds: [[i1.id]],
      params: { countX: 4, countY: 1, spacingX: 20, spacingY: 20, countXExpr: "n" },
    } as never);

    reconcileLoadedPatterns(doc);

    expect(doc.patterns[0].instanceIds.length).toBe(3); // 4 cols -> 3 copies
    expect(doc.patterns[0].instanceIds[0][0]).toBe(i1.id); // existing copy kept
  });

  it("leaves a well-formed pattern untouched", () => {
    const doc = freshDoc();
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    const pat = createLinearPattern(doc, [src.id], lin(3, 1));
    const before = pat.instanceIds.flat();
    reconcileLoadedPatterns(doc);
    expect(doc.patterns[0].instanceIds.flat()).toEqual(before); // no churn
  });

  it("applyFile reconciles a mismatched pattern on open (real load path)", () => {
    const doc = freshDoc();
    const file = {
      version: 2,
      name: "t",
      canvas: { width: 500, height: 500 },
      displayUnit: "mm",
      variables: [{ id: "v", name: "n", expr: "4", value: 4 }],
      entities: [
        { type: "circle", id: "src", center: { x: 0, y: 0 }, radius: 5 },
        { type: "circle", id: "i1", center: { x: 20, y: 0 }, radius: 5 },
      ],
      constraints: [],
      dimensions: [],
      patterns: [
        {
          id: "pat",
          kind: "linear",
          sourceIds: ["src"],
          instanceIds: [["i1"]],
          params: { countX: 4, countY: 1, spacingX: 20, spacingY: 20, countXExpr: "n" },
        },
      ],
    };
    applyFile(doc, file as never);
    expect(doc.patterns[0].instanceIds.length).toBe(3); // self-corrected to n=4 -> 3 copies
  });
});

describe("variable rename rewrites references", () => {
  it("rewrites dimension and pattern expressions to the new name", () => {
    const doc = freshDoc();
    doc.variables.push({ id: "v", name: "n", expr: "3", value: 3 } as never);
    doc.dimensions.push({
      id: "d",
      type: "radius",
      entities: ["x"],
      points: [],
      value: 6,
      driving: true,
      offset: 5,
      expr: "n * 2",
    } as never);
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    const pat = createLinearPattern(doc, [src.id], {
      countX: 0,
      countY: 1,
      spacingX: 20,
      spacingY: 20,
      countXExpr: "n",
    });

    doc.renameVariableRefs("n", "holes");

    expect(doc.dimensions[0].expr).toBe("holes * 2");
    expect((pat.params as LinearPatternParams).countXExpr).toBe("holes");
  });

  it("does not touch a similarly-named token (word boundary)", () => {
    const doc = freshDoc();
    doc.dimensions.push({
      id: "d",
      type: "radius",
      entities: ["x"],
      points: [],
      value: 6,
      driving: true,
      offset: 5,
      expr: "nn + n",
    } as never);
    doc.renameVariableRefs("n", "m");
    expect(doc.dimensions[0].expr).toBe("nn + m"); // only the standalone n
  });
});

describe("reference integrity across regen", () => {
  it("keeps a dimension on a surviving copy and prunes it when the copy is removed", () => {
    const doc = freshDoc();
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    const pat = createLinearPattern(doc, [src.id], lin(3, 1)); // copies at col 1, 2
    const firstCopyId = pat.instanceIds[0][0];
    doc.dimensions.push({
      id: "d1",
      type: "radius",
      entities: [firstCopyId],
      points: [],
      value: 5,
      driving: false,
      offset: 5,
    } as never);

    regenerateLinearPattern(doc, pat, lin(2, 1)); // col-1 copy survives
    expect(doc.dimensions.some((d) => d.id === "d1")).toBe(true);

    regenerateLinearPattern(doc, pat, lin(1, 1)); // no copies left
    expect(pat.instanceIds.flat().length).toBe(0);
    expect(doc.dimensions.some((d) => d.id === "d1")).toBe(false); // pruned
  });
});

describe("a new pattern kind inherits the shared machinery", () => {
  // The point of making PatternDef a discriminated union was that adding a kind
  // needs code in exactly two places (resolveShape and stepSpecs) and nowhere
  // else. Staleness, regeneration and id-stable reconciliation are generic —
  // this drives all three against hex, which added no code to any of them.
  it("regenerates a variable-driven hex pattern with stable ids", () => {
    const doc = freshDoc();
    doc.variables.push({ id: "v", name: "n", expr: "3", value: 3 } as never);
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 2));
    const pat = createHexPattern(doc, [src.id], {
      cols: 3,
      rows: 1,
      spacing: 10,
      orientation: "row",
      colsExpr: "n",
    });
    expect(pat.instanceIds).toHaveLength(2); // 3 cols less the source's own
    const firstId = pat.instanceIds[0][0];
    expect(isParamStale(doc, pat)).toBe(false);

    doc.variables[0].value = 5;
    expect(isParamStale(doc, pat)).toBe(true);
    expect(regenerateStalePatterns(doc)).toBe(true);

    expect(pat.params.cols).toBe(5);
    expect(pat.instanceIds).toHaveLength(4);
    expect(pat.instanceIds[0][0]).toBe(firstId); // surviving key kept its id
  });

  it("reconciles a hand-authored hex pattern whose instance count is wrong", () => {
    const doc = freshDoc();
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 2));
    doc.patterns.push({
      id: "pat-hand",
      kind: "hex",
      sourceIds: [src.id],
      instanceIds: [], // claims none, params say 4
      params: { cols: 2, rows: 2, spacing: 10, orientation: "row" },
    });
    reconcileLoadedPatterns(doc);
    expect(doc.patterns[0].instanceIds).toHaveLength(3); // 2x2 less the source
  });
});
