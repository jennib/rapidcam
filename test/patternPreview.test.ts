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
    const a = doc.add(new PolylineEntity([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }], true));
    const b = doc.add(new CircleEntity({ x: 2, y: 2 }, 1));
    const ghost = previewPatternCopies(doc, [a.id, b.id], {
      kind: "linear",
      params: { countX: 3, countY: 2, spacingX: 20, spacingY: 20 },
    });
    // 6 cells less the source's own = 5 steps, 2 entities each.
    expect(entityPreviews(ghost)).toHaveLength(10);
  });
});
