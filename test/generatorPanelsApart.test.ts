import { expect, it } from "vitest";
import { GENERATORS, runGenerator } from "../src/generators";
import { CADDocument } from "../src/model/document";
import { PolylineEntity } from "../src/model/entities";

/**
 * A closed or sliding box deeper than it is long drew its bottom and lid on top of
 * its sides: they were set out past the front's length, and the sides are drawn in the
 * same column.
 */
it.each(["finger-box", "closed-box", "sliding-box"])(
  "%s draws no panel on another, whatever its shape",
  (id) => {
    const sizes: Record<string, number>[] = [
      {},
      { width: 160 },
      { length: 60 },
      { length: 80, width: 300 },
      { height: 150 },
      { width: 40 },
    ];
    for (const params of sizes) {
      const doc = new CADDocument({ width: 2000, height: 2000 }, "mm");
      doc.stockThickness = 12;
      runGenerator(doc, GENERATORS[id], params, { createOps: true });
      const cut = new Set(
        doc.operations.filter((o) => o.type === "profile").flatMap((o) => o.entityIds),
      );
      const panels = doc.entities
        .filter((e) => cut.has(e.id) && e instanceof PolylineEntity)
        .map((e) => e.bounds());
      expect(panels.length).toBeGreaterThanOrEqual(5);
      for (const [i, a] of panels.entries())
        for (const b of panels.slice(i + 1)) {
          const dx = Math.max(a.min.x - b.max.x, b.min.x - a.max.x);
          const dy = Math.max(a.min.y - b.max.y, b.min.y - a.max.y);
          // Room for a 6 mm cut round each.
          expect(Math.max(dx, dy), JSON.stringify(params)).toBeGreaterThanOrEqual(12);
        }
    }
  },
);
