/**
 * The pattern dialogs' live ghost.
 *
 * The load-bearing property is that the preview and the commit are ONE geometry
 * path: `previewPatternCopies` routes through the same resolveShape/buildSteps
 * that `createLinearPattern` does. A preview that drifts from what Apply writes
 * is worse than no preview, because it is believed.
 */

import { describe, it, expect } from "vitest";
import { CADDocument } from "../src/model/document";
import {
  CircleEntity,
  PolylineEntity,
  RectEntity,
  TextEntity,
  RasterImageEntity,
  PointEntity,
  type Entity,
} from "../src/model/entities";
import { createLinearPattern, previewPatternCopies } from "../src/model/patternEngine";
import { entityPreviews } from "../src/view/entityPreview";
import type { LinearPatternParams } from "../src/model/patterns";

function freshDoc(): CADDocument {
  return new CADDocument({ width: 500, height: 500 });
}

/** Every entity's DOF point coordinates, rounded — a positional fingerprint. */
function geometryOf(entities: Entity[]): string[] {
  return entities.map((e) =>
    e
      .dofPoints()
      .map((p) => {
        const pt = e.getPoint(p.key);
        return `${pt.x.toFixed(4)},${pt.y.toFixed(4)}`;
      })
      .join(" "),
  );
}

describe("preview matches what Apply commits", () => {
  it("ghosts exactly the geometry createLinearPattern goes on to write", () => {
    const params: LinearPatternParams = { countX: 3, countY: 2, spacingX: 25, spacingY: 40 };

    const doc = freshDoc();
    const src = doc.add(new CircleEntity({ x: 5, y: 7 }, 4));
    const ghost = previewPatternCopies(doc, [src.id], { kind: "linear", params });

    // Commit the same params and read back the instances it created.
    const pat = createLinearPattern(doc, [src.id], params);
    const committed = pat.instanceIds
      .flat()
      .map((id) => doc.entities.find((e) => e.id === id)) as Entity[];

    expect(ghost.length).toBe(committed.length);
    expect(geometryOf(ghost)).toEqual(geometryOf(committed));
  });

  it("adds nothing to the document — the ghost is not committed geometry", () => {
    const doc = freshDoc();
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 4));
    const before = doc.entities.length;
    const ghost = previewPatternCopies(doc, [src.id], {
      kind: "linear",
      params: { countX: 4, countY: 3, spacingX: 20, spacingY: 20 },
    });
    expect(ghost.length).toBe(11); // 4*3 cells, less the source's own
    expect(doc.entities.length).toBe(before);
  });

  it("ghosts nothing when the source ids resolve to no entities", () => {
    const doc = freshDoc();
    expect(
      previewPatternCopies(doc, ["nope"], {
        kind: "linear",
        params: { countX: 3, countY: 1, spacingX: 10, spacingY: 10 },
      }),
    ).toEqual([]);
  });
});

describe("entityPreviews covers the whole entity set", () => {
  // Text and raster images used to fall off the end of the mapper's if-chain
  // (generators can't emit them), so a patterned text motif ghosted as NOTHING —
  // the dialog looked broken rather than showing where the words would land.
  it("previews text as its oriented footprint rather than dropping it", () => {
    const t = new TextEntity("HELLO", "sans", 10, { x: 3, y: 4 }, 0);
    const shapes = entityPreviews([t]);
    expect(shapes).toHaveLength(1);
    expect(shapes[0].kind).toBe("polyline");
    const pts = (shapes[0] as { points: { x: number; y: number }[] }).points;
    expect(pts).toHaveLength(4);
    // A real footprint, not a degenerate point.
    const w = Math.max(...pts.map((p) => p.x)) - Math.min(...pts.map((p) => p.x));
    expect(w).toBeGreaterThan(0);
  });

  it("previews a raster image as its footprint", () => {
    const img = new RasterImageEntity("img1", { x: 0, y: 0 }, 40, 20);
    const shapes = entityPreviews([img]);
    expect(shapes).toHaveLength(1);
    expect(shapes[0].kind).toBe("polyline");
  });

  it("keeps a plain rectangle cheap but draws a filleted one's real corners", () => {
    const plain = new RectEntity({ x: 0, y: 0 }, { x: 30, y: 20 });
    expect(entityPreviews([plain])[0].kind).toBe("rect");

    const rounded = new RectEntity({ x: 0, y: 0 }, { x: 30, y: 20 });
    rounded.cornerRadii = [4, 4, 4, 4];
    const shape = entityPreviews([rounded])[0];
    expect(shape.kind).toBe("polyline");
    // A squared-off box would be 4 points; the rounded outline is many more.
    expect((shape as { points: unknown[] }).points.length).toBeGreaterThan(4);
  });

  it("applies the offset generators rely on", () => {
    const c = new CircleEntity({ x: 1, y: 2 }, 5);
    const shape = entityPreviews([c], { x: 100, y: 50 })[0] as {
      center: { x: number; y: number };
    };
    expect(shape.center).toEqual({ x: 101, y: 52 });
  });

  it("previews every copy of a patterned motif, not just the source", () => {
    const doc = freshDoc();
    const a = doc.add(
      new PolylineEntity(
        [
          { x: 0, y: 0 },
          { x: 5, y: 0 },
          { x: 5, y: 5 },
        ],
        true,
      ),
    );
    const b = doc.add(new CircleEntity({ x: 2, y: 2 }, 1));
    const ghost = previewPatternCopies(doc, [a.id, b.id], {
      kind: "linear",
      params: { countX: 3, countY: 2, spacingX: 20, spacingY: 20 },
    });
    // 6 cells less the source's own = 5 steps, 2 entities each.
    expect(entityPreviews(ghost)).toHaveLength(10);
  });
});

describe("mirrored columns and rows", () => {
  /** A chiral motif: a right triangle whose vertical edge is on the LEFT. */
  function tri(doc: CADDocument) {
    return doc.add(
      new PolylineEntity(
        [
          { x: 0, y: 0 },
          { x: 8, y: 0 },
          { x: 0, y: 12 },
        ],
        true,
      ),
    );
  }
  const base = { countX: 4, countY: 1, spacingX: 15, spacingY: 15 };

  function xs(e: Entity): number[] {
    return (e as PolylineEntity).points.map((p) => p.x).sort((a, b) => a - b);
  }

  it("reflects odd columns inside their own cell, leaving even ones alone", () => {
    const doc = freshDoc();
    const src = tri(doc);
    const copies = previewPatternCopies(doc, [src.id], {
      kind: "linear",
      params: { ...base, mirrorCols: true },
    });
    // Steps are col 1, 2, 3 (the source occupies 0,0).
    const [c1, c2, c3] = copies;

    // The cell SPAN is unchanged by mirroring — a reflected copy must not
    // wander into its neighbour's cell. (The x multiset does change: that is
    // the reflection, checked next.)
    const span = (e: Entity) => [xs(e)[0], xs(e)[xs(e).length - 1]];
    expect(span(c1)).toEqual([15, 23]);
    expect(span(c3)).toEqual([45, 53]);
    // ...but the shape within it is reflected: the doubled (vertical-edge) x
    // moves from the cell's LEFT to its RIGHT.
    const c1pts = (c1 as PolylineEntity).points;
    expect(c1pts.filter((p) => p.x === 23)).toHaveLength(2); // vertical edge now right
    // The even column is a plain repeat, vertical edge still left.
    const c2pts = (c2 as PolylineEntity).points;
    expect(c2pts.filter((p) => p.x === 30)).toHaveLength(2);
  });

  it("mirrors rows independently of columns", () => {
    const doc = freshDoc();
    const src = tri(doc);
    const copies = previewPatternCopies(doc, [src.id], {
      kind: "linear",
      params: { countX: 1, countY: 2, spacingX: 15, spacingY: 20, mirrorRows: true },
    });
    expect(copies).toHaveLength(1);
    const ys = (copies[0] as PolylineEntity).points.map((p) => p.y).sort((a, b) => a - b);
    // Row 1 occupies y 20..32 either way; reflected, the doubled (horizontal)
    // edge sits at the TOP of the cell rather than the bottom.
    expect(ys).toEqual([20, 32, 32]);
  });

  it("is a plain repeat when the flags are absent — files predating them still load", () => {
    const doc = freshDoc();
    const src = tri(doc);
    const plain = previewPatternCopies(doc, [src.id], { kind: "linear", params: base });
    expect(xs(plain[0])).toEqual([15, 15, 23]);
    const p0 = (plain[0] as PolylineEntity).points;
    expect(p0.filter((p) => p.x === 15)).toHaveLength(2); // vertical edge still LEFT
  });

  it("mirroring is visible through the preview, so the ghost shows the chevron", () => {
    const doc = freshDoc();
    const src = tri(doc);
    const shapes = entityPreviews(
      previewPatternCopies(doc, [src.id], {
        kind: "linear",
        params: { ...base, mirrorCols: true },
      }),
    );
    expect(shapes).toHaveLength(3);
    expect(shapes.every((s) => s.kind === "polyline")).toBe(true);
  });
});

describe("hexagonal (60° staggered) lattice", () => {
  const spacing = 10;

  function placements(orientation: "row" | "column", cols = 6, rows = 6) {
    const doc = freshDoc();
    const src = doc.add(new PointEntity({ x: 0, y: 0 }));
    const copies = previewPatternCopies(doc, [src.id], {
      kind: "hex",
      params: { cols, rows, spacing, orientation },
    });
    return [{ x: 0, y: 0 }, ...copies.map((c) => (c as PointEntity).pos)];
  }

  /** How many other placements sit exactly `spacing` away. */
  function neighbourCounts(pts: { x: number; y: number }[]): number[] {
    return pts.map(
      (a) =>
        pts.filter((b) => a !== b && Math.abs(Math.hypot(b.x - a.x, b.y - a.y) - spacing) < 1e-9)
          .length,
    );
  }

  // The defining property. A lattice that merely staggered alternate rows by
  // half a pitch would still look plausible while having FOUR equidistant
  // neighbours, not six — only the sqrt(3)/2 row pitch makes it hexagonal, and
  // that is exactly the constant an implementation is likely to fudge.
  it.each(["row", "column"] as const)(
    "gives every interior placement six neighbours at the pitch (%s stagger)",
    (orientation) => {
      const counts = neighbourCounts(placements(orientation));
      expect(Math.max(...counts)).toBe(6);
      // A 6x6 lattice has a 4x4 interior.
      expect(counts.filter((n) => n === 6)).toHaveLength(16);
    },
  );

  it("staggers rows by half a pitch and spaces them by sqrt(3)/2", () => {
    const pts = placements("row", 2, 2);
    const across = (spacing * Math.sqrt(3)) / 2;
    // (0,0) source, (0,1), (1,0), (1,1)
    expect(pts).toHaveLength(4);
    const row1 = pts.filter((p) => Math.abs(p.y - across) < 1e-9);
    expect(row1).toHaveLength(2);
    expect(row1.map((p) => p.x).sort((a, b) => a - b)).toEqual([spacing / 2, spacing * 1.5]);
  });

  it("turns the lattice through 90° for a column stagger", () => {
    const pts = placements("column", 2, 2);
    const across = (spacing * Math.sqrt(3)) / 2;
    const col1 = pts.filter((p) => Math.abs(p.x - across) < 1e-9);
    expect(col1).toHaveLength(2);
    expect(col1.map((p) => p.y).sort((a, b) => a - b)).toEqual([spacing / 2, spacing * 1.5]);
  });

  it("skips the source's own cell, like every other kind", () => {
    const doc = freshDoc();
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 4));
    const copies = previewPatternCopies(doc, [src.id], {
      kind: "hex",
      params: { cols: 3, rows: 3, spacing: 10, orientation: "row" },
    });
    expect(copies).toHaveLength(8); // 3x3 less the source
  });
});
