/**
 * Every entity type is either usable by Trim and Extend, or refused — never
 * INVISIBLE to them (#259).
 *
 * Both tools dispatch on `instanceof` and fall through to an empty segment
 * list, and an empty list is not a neutral default in either: Trim's hit loop
 * skips it, and Extend's ray simply meets nothing. So a type nobody added a
 * branch for does not get refused, it stops existing — no hover highlight, no
 * message, and no use as a cutting edge or an extension target for anything
 * else. `ellipse` and `polybezier` both shipped that way, from the same audit
 * that exists to catch exactly this.
 *
 * `BUILDERS` is a `Record<EntityType, …>`, so adding a member to the union is a
 * COMPILE error here. That is the part that lasts: the assertions below could
 * be argued with, but a new type cannot quietly skip them.
 *
 * Driven through the tools' own surfaces rather than through their private
 * segment helpers — the symptom is "hovering it highlights nothing", so that is
 * what is measured. A test of the helper would have passed all along for
 * anything the helper was asked about.
 */

import { describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import {
  ArcEntity,
  BezierEntity,
  CircleEntity,
  EllipseEntity,
  type Entity,
  type EntityType,
  LineEntity,
  PointEntity,
  PolyBezierEntity,
  PolylineEntity,
  RasterImageEntity,
  RectEntity,
  TextEntity,
} from "../src/model/entities";
import { bezierNode } from "../src/model/polyBezier";
import { lineExtension } from "../src/tools/extend";
import { TrimTool } from "../src/tools/trimTool";
import type { ToolContext, ToolPointerEvent } from "../src/tools/tool";
import type { Vec2 } from "../src/core/vec2";

/**
 * One specimen per type, all sitting across the band y ≈ 0…40 around x ≈ 20 so
 * a single probe line and a single hover point work for every one of them.
 */
const BUILDERS: Record<EntityType, () => Entity> = {
  line: () => new LineEntity({ x: 0, y: 20 }, { x: 40, y: 20 }),
  circle: () => new CircleEntity({ x: 20, y: 20 }, 15),
  ellipse: () => new EllipseEntity({ x: 20, y: 20 }, 18, 12),
  polybezier: () => {
    const a = bezierNode("a", { x: 0, y: 20 });
    const b = bezierNode("b", { x: 40, y: 20 });
    a.outH = { x: 14, y: 38 };
    b.inH = { x: 26, y: 38 };
    return new PolyBezierEntity([a, b], false);
  },
  arc: () => new ArcEntity({ x: 20, y: 20 }, 15, 0, Math.PI),
  polyline: () =>
    new PolylineEntity(
      [
        { x: 0, y: 20 },
        { x: 20, y: 34 },
        { x: 40, y: 20 },
      ],
      false,
    ),
  rectangle: () => new RectEntity({ x: 0, y: 6 }, { x: 40, y: 34 }),
  bezier: () =>
    new BezierEntity({ x: 0, y: 20 }, { x: 14, y: 38 }, { x: 26, y: 38 }, { x: 40, y: 20 }),
  point: () => new PointEntity({ x: 20, y: 20 }),
  text: () => new TextEntity("Ag", "bundled-sans", 10, { x: 0, y: 14 }),
  image: () => new RasterImageEntity("img-1", { x: 0, y: 6 }, 40, 28),
};

/**
 * The types Trim and Extend deliberately ignore, with the reason.
 *
 * Text and points are named in Trim's own hit loop — cutting a letterform is
 * Explode-then-trim, and a point has no extent to cut or to reach. An image is
 * a picture, not geometry. These are decisions; everything else must work.
 */
const NOT_GEOMETRY: EntityType[] = ["text", "point", "image"];

function ctxFor(doc: CADDocument): ToolContext {
  return {
    doc,
    view: { scale: 1, toWorldLen: (px: number) => px } as unknown as ToolContext["view"],
    requestRender() {},
    solve() {},
    pushHistory() {},
    openDimEditor() {},
    currentDof: () => 0,
    openTypeToDraw() {},
    activateTool() {},
    closeTypeToDraw() {},
    notify() {},
    setHint() {},
    snap: undefined as unknown as ToolContext["snap"],
  } as ToolContext;
}

function moveEvent(pos: Vec2): ToolPointerEvent {
  return {
    world: pos,
    worldRaw: pos,
    screen: pos,
    snap: null,
    button: 0,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
  };
}

describe("Trim can SEE every geometric entity type", () => {
  // The specimen is ALONE in the document. Trim erases an entity that crosses
  // nothing, so a visible one previews whole — and with nothing else present,
  // a preview can only be the specimen. A first draft put a cutter line
  // through the middle and probed where they met, which highlighted the CUTTER
  // over a point entity and called that "Trim saw the point".
  for (const [type, build] of Object.entries(BUILDERS) as [EntityType, () => Entity][]) {
    const ignored = NOT_GEOMETRY.includes(type);

    it(`${ignored ? "ignores" : "highlights"} a ${type}`, () => {
      const doc = new CADDocument({ width: 200, height: 200 });
      const ent = doc.add(build());

      const tool = new TrimTool();
      tool.onPointerMove(moveEvent(nearestOutlinePoint(ent)), ctxFor(doc));

      expect(
        tool.getOverlay().previews.length > 0,
        ignored
          ? `Trim highlighted a ${type}, which it is supposed to ignore`
          : `Trim highlighted NOTHING over a ${type} — it is invisible to the tool, not refused by it`,
      ).toBe(!ignored);
    });
  }
});

describe("Trim can CUT AGAINST every geometric entity type", () => {
  // The other half, and the one that bites first: drawing a shape and trimming
  // a line back to it. Measured on the line, not the shape — if the specimen is
  // invisible as a cutting edge the line crosses nothing, and Trim previews it
  // WHOLE (the erase case) instead of previewing the piece to remove.
  for (const [type, build] of Object.entries(BUILDERS) as [EntityType, () => Entity][]) {
    const ignored = NOT_GEOMETRY.includes(type);

    it(`${ignored ? "does not cut against" : "cuts against"} a ${type}`, () => {
      const doc = new CADDocument({ width: 200, height: 200 });
      doc.add(build());
      // Vertical, through the specimen band, overhanging both ends.
      const line = doc.add(new LineEntity({ x: 20, y: -20 }, { x: 20, y: 60 })) as LineEntity;

      const tool = new TrimTool();
      // Probe the line's lower overhang, clear of every specimen.
      tool.onPointerMove(moveEvent({ x: 20, y: -15 }), ctxFor(doc));
      const previews = tool.getOverlay().previews;
      expect(previews.length, `nothing previewed over the line itself`).toBe(1);

      const pv = previews[0];
      expect(pv.kind).toBe("line");
      const shown = pv as { kind: "line"; a: Vec2; b: Vec2 };
      const shownLen = Math.hypot(shown.b.x - shown.a.x, shown.b.y - shown.a.y);
      const wholeLen = Math.hypot(line.b.x - line.a.x, line.b.y - line.a.y);

      if (ignored) {
        expect(shownLen, `a ${type} acted as a cutting edge`).toBeCloseTo(wholeLen, 6);
      } else {
        expect(
          shownLen,
          `the line previewed WHOLE (${wholeLen}mm) — a ${type} in its path was not seen as a cutting edge`,
        ).toBeLessThan(wholeLen - 1);
      }
    });
  }
});

/** Where a polyline outline crosses the horizontal line y = `y`, rightmost first. */
function crossingX(pts: Vec2[], y: number): number {
  let best = Number.NEGATIVE_INFINITY;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const c = pts[i + 1];
    if ((a.y - y) * (c.y - y) <= 0 && a.y !== c.y) {
      best = Math.max(best, a.x + ((y - a.y) / (c.y - a.y)) * (c.x - a.x));
    }
  }
  return best;
}

describe("a shaped corner cuts where the boundary IS, not where its vertex is", () => {
  /**
   * An L with a 20mm round at the elbow. The sharp vertex is at (40,0); the
   * boundary there is an arc from (20,0) to (40,20) about (20,20), so the real
   * edge is pulled a long way back from the corner.
   */
  function roundedL(): PolylineEntity {
    const pl = new PolylineEntity(
      [
        { x: 0, y: 0 },
        { x: 40, y: 0 },
        { x: 40, y: 40 },
      ],
      false,
    );
    pl.cornerRadii.set(pl.vertexIds[1], 20);
    return pl;
  }

  it("does not cut a line against a corner the drawing does not have", () => {
    // Trim's cutter geometry read a polyline's raw `points`, so this line was
    // cut at (40,2) — against the SHARP corner, 11mm outside the boundary as
    // drawn. The rectangle branch beside it had this fixed long ago, with the
    // reason written out; the polyline branch never got it.
    const doc = new CADDocument({ width: 200, height: 200 });
    const pl = doc.add(roundedL()) as PolylineEntity;
    // Sanity, measured rather than assumed: where does the boundary actually
    // cross y = 2? The sharp vertex is at x = 40; the round puts it at 28.62
    // (28.72 on the true arc, the rest is the tessellation chord). The probe
    // line below starts at x = 30, between the two — which is the entire point,
    // and is only a valid probe if this holds.
    expect(crossingX(pl.outlinePoints(), 2), "the corner was not rounded").toBeLessThan(30);

    doc.add(new LineEntity({ x: 30, y: 2 }, { x: 50, y: 2 }));
    const tool = new TrimTool();
    tool.onPointerMove(moveEvent({ x: 45, y: 2 }), ctxFor(doc));

    const pv = tool.getOverlay().previews[0] as { kind: string; a: Vec2; b: Vec2 };
    expect(pv.kind).toBe("line");
    const shownLen = Math.hypot(pv.b.x - pv.a.x, pv.b.y - pv.a.y);
    // Whole line: it crosses the L nowhere, because the boundary near the
    // elbow has receded to x ≈ 28.7 at this height.
    expect(shownLen, "the line was cut against the sharp corner").toBeCloseTo(20, 6);
  });

  it("still cuts against the boundary where the boundary really is", () => {
    // The positive control for the test above: the same L, a line placed to
    // cross the ROUND. Without it, "no cut" would pass just as well on a
    // polyline that had stopped cutting altogether.
    const doc = new CADDocument({ width: 200, height: 200 });
    doc.add(roundedL());
    const line = doc.add(new LineEntity({ x: 10, y: 2 }, { x: 50, y: 2 })) as LineEntity;
    const tool = new TrimTool();
    tool.onPointerMove(moveEvent({ x: 45, y: 2 }), ctxFor(doc));

    const pv = tool.getOverlay().previews[0] as { kind: string; a: Vec2; b: Vec2 };
    const shownLen = Math.hypot(pv.b.x - pv.a.x, pv.b.y - pv.a.y);
    const wholeLen = Math.hypot(line.b.x - line.a.x, line.b.y - line.a.y);
    expect(shownLen, "the rounded boundary cut nothing at all").toBeLessThan(wholeLen - 1);
  });
});

describe("Extend can reach every geometric entity type", () => {
  for (const [type, build] of Object.entries(BUILDERS) as [EntityType, () => Entity][]) {
    const expected = NOT_GEOMETRY.includes(type);

    it(`${expected ? "cannot reach" : "reaches"} a ${type}`, () => {
      const target = build();
      // A stub line well below the specimen band, pointing up at it. It stops
      // short, so an extension has somewhere to go.
      const line = new LineEntity({ x: 20, y: -30 }, { x: 20, y: -10 });
      const ext = lineExtension(line, { x: 20, y: -10 }, [target]);

      expect(
        ext !== null,
        expected
          ? `Extend reached a ${type}, which is not geometry`
          : `Extend found nothing in the way of a ${type} sitting directly ahead — it is invisible to the tool`,
      ).toBe(!expected);
      if (ext) expect(ext.end).toBe("b");
    });
  }
});

/** A point ON the entity's outline, found from its own `distanceTo`. */
function nearestOutlinePoint(ent: Entity): Vec2 {
  // Walk a coarse grid over the entity's bounds and keep the closest sample to
  // the outline. Cruder than asking each type for its geometry, and that is the
  // point: it works for every type without knowing any of them.
  const b = ent.bounds();
  let best: Vec2 = { x: b.min.x, y: b.min.y };
  let bestD = Number.POSITIVE_INFINITY;
  const N = 40;
  for (let i = 0; i <= N; i++) {
    for (let j = 0; j <= N; j++) {
      const p = {
        x: b.min.x + ((b.max.x - b.min.x) * i) / N,
        y: b.min.y + ((b.max.y - b.min.y) * j) / N,
      };
      const d = ent.distanceTo(p);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
  }
  return best;
}
