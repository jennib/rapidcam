/**
 * "Somewhere along this" must work on curves, not just on straight lines.
 *
 * AutoCAD calls this NEArest. Here it existed only for `LineEntity` and
 * rectangle/stock edges, so hovering *directly on* a circle's rim, an arc, a
 * polyline segment or a bezier snapped to nothing at all and the cursor fell
 * through to grid snap (#240). Polyline is the one that hurt — imported DXF and
 * SVG geometry is mostly polylines.
 *
 * Two things this file is careful about:
 *
 * **Controls.** Every "it snaps now" case is paired with a case that already
 * worked, so a probe broken by a bad fixture cannot read as a fix. A reader that
 * reports NOTHING looks exactly like an app that does nothing.
 *
 * **A realistic view scale.** The pickup radius is 10 SCREEN px, so the world
 * band it covers is `10 / view.scale`. At the default `scale: 1` that is 10mm
 * and very nearly everything is "on" very nearly everything — a test written
 * there passes for the wrong reason. `scale: 4` below makes the band 2.5mm,
 * which is the size a real working zoom gives it.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import {
  ArcEntity,
  BezierEntity,
  CircleEntity,
  type Entity,
  LineEntity,
  PolylineEntity,
  RectEntity,
  type SnapKind,
} from "../src/model/entities";
import { SnapEngine } from "../src/input/snapping";
import { Viewport } from "../src/view/viewport";
import { resolveLineGeom } from "../src/model/constraints";

const TAU = Math.PI * 2;

let doc: CADDocument;
let view: Viewport;
let snap: SnapEngine;

/** Ask the engine what is under a WORLD point, the way a pointer move does. */
function snapAt(p: {
  x: number;
  y: number;
}): { kind: SnapKind; entityId: string; edgeKey?: string; pos: { x: number; y: number } } | null {
  const s = snap.resolve(view.worldToScreen(p), view, doc);
  return s.snap
    ? { kind: s.snap.kind, entityId: s.snap.entityId, edgeKey: s.snap.edgeKey, pos: s.snap.pos }
    : null;
}

function add<T extends Entity>(e: T): T {
  doc.add(e);
  return e;
}

beforeEach(() => {
  doc = new CADDocument({ width: 400, height: 400 });
  doc.stockRect = null;
  view = new Viewport();
  view.scale = 4; // see the header: at scale 1 the 10px band is 10mm
  view.width = 1200;
  view.height = 900;
  snap = new SnapEngine();
  snap.gridEnabled = false; // isolate the object snap; grid would mask a miss
});

describe("body snap on curves (#240)", () => {
  it("snaps to a circle's rim away from any quadrant", () => {
    const c = add(new CircleEntity({ x: 100, y: 100 }, 50));

    // Control: the quadrant already worked, and must keep its priority.
    expect(snapAt({ x: 150, y: 100 })?.kind).toBe("quadrant");
    // Control: so did the centre.
    expect(snapAt({ x: 100, y: 100 })?.kind).toBe("center");

    // The regression: 30° round the rim is no quadrant, and used to be nothing.
    const at30 = { x: 100 + 50 * Math.cos(Math.PI / 6), y: 100 + 50 * Math.sin(Math.PI / 6) };
    const hit = snapAt(at30);
    expect(hit?.kind).toBe("nearest");
    expect(hit?.entityId).toBe(c.id);
    // It lands ON the rim, not merely near it.
    expect(Math.hypot(hit!.pos.x - 100, hit!.pos.y - 100)).toBeCloseTo(50, 6);
  });

  it("pulls a nearby cursor onto the rim rather than leaving it beside", () => {
    add(new CircleEntity({ x: 100, y: 100 }, 50));
    // 1mm outside the rim at 40° — inside the 2.5mm band, so it should snap.
    const a = (40 * Math.PI) / 180;
    const hit = snapAt({ x: 100 + 51 * Math.cos(a), y: 100 + 51 * Math.sin(a) });
    expect(hit?.kind).toBe("nearest");
    expect(Math.hypot(hit!.pos.x - 100, hit!.pos.y - 100)).toBeCloseTo(50, 6);
  });

  it("leaves a cursor well clear of the rim alone", () => {
    add(new CircleEntity({ x: 100, y: 100 }, 50));
    // 10mm outside — four times the band. Snapping here would mean the fix
    // grabs geometry the user was not pointing at.
    const a = (40 * Math.PI) / 180;
    expect(snapAt({ x: 100 + 60 * Math.cos(a), y: 100 + 60 * Math.sin(a) })).toBeNull();
  });

  it("snaps along an arc's sweep, and not past its ends", () => {
    const arc = add(new ArcEntity({ x: 100, y: 100 }, 50, 0, Math.PI / 2));

    // Inside the sweep: 45° is neither endpoint, midpoint nor quadrant.
    const inside = { x: 100 + 50 * Math.cos(Math.PI / 4), y: 100 + 50 * Math.sin(Math.PI / 4) };
    // The arc's own midpoint snap sits at 45°, so probe a little off it.
    const a = (20 * Math.PI) / 180;
    const hit = snapAt({ x: 100 + 50 * Math.cos(a), y: 100 + 50 * Math.sin(a) });
    expect(hit?.kind).toBe("nearest");
    expect(hit?.entityId).toBe(arc.id);
    expect(inside).toBeDefined();

    // Control: the arc's midpoint still outranks the body snap.
    expect(snapAt(inside)?.kind).toBe("midpoint");

    // OUTSIDE the sweep — on the circle the arc lies on, but not on the arc.
    // The nearest point on the arc there is an ENDPOINT, which is already its
    // own higher-priority snap with its own marker; the body snap must not
    // report an endpoint under the "somewhere along this" glyph.
    const outside = { x: 100 + 50 * Math.cos(Math.PI), y: 100 + 50 * Math.sin(Math.PI) };
    expect(snapAt(outside)).toBeNull();
  });

  it("snaps partway along a polyline segment", () => {
    const pl = add(
      new PolylineEntity(
        [
          { x: 0, y: 200 },
          { x: 100, y: 200 },
          { x: 100, y: 260 },
        ],
        false,
      ),
    );

    // Controls: the vertex and the segment midpoint already worked.
    expect(snapAt({ x: 100, y: 200 })?.kind).toBe("vertex");
    expect(snapAt({ x: 50, y: 200 })?.kind).toBe("midpoint");

    // The regression: a quarter of the way along is neither.
    const hit = snapAt({ x: 25, y: 200 });
    expect(hit?.kind).toBe("pointOnLine");
    expect(hit?.entityId).toBe(pl.id);
    expect(hit?.pos.y).toBeCloseTo(200, 6);
  });

  it("snaps along a bezier's body", () => {
    const b = add(
      new BezierEntity({ x: 0, y: 0 }, { x: 20, y: 40 }, { x: 60, y: 40 }, { x: 80, y: 0 }),
    );
    // Control: its endpoints already worked.
    expect(snapAt({ x: 0, y: 0 })?.kind).toBe("endpoint");

    // t = 0.5 on this curve is (40, 30).
    const hit = snapAt({ x: 40, y: 30 });
    expect(hit?.kind).toBe("nearest");
    expect(hit?.entityId).toBe(b.id);
  });

  it("still snaps to a plain line and a rectangle edge", () => {
    // The three duplicated projections were collapsed into one helper; these
    // are the cases that already worked and must not have moved.
    const l = add(new LineEntity({ x: 0, y: 300 }, { x: 100, y: 300 }));
    const line = snapAt({ x: 25, y: 300 });
    expect(line?.kind).toBe("pointOnLine");
    expect(line?.entityId).toBe(l.id);

    const r = add(new RectEntity({ x: 200, y: 0 }, { x: 300, y: 80 }));
    const bottom = snapAt({ x: 225, y: 0 });
    expect(bottom?.kind).toBe("pointOnLine");
    expect(bottom?.entityId).toBe(r.id);
    expect(bottom?.edgeKey).toBe("mid_b"); // corners() order: edge 0 is the bottom
  });
});

describe("what each body snap promises a tool", () => {
  /**
   * The split is not cosmetic. `autoJoin` turns a `pointOnLine` snap into a
   * `pointOnLine` CONSTRAINT, and that constraint resolves its target through
   * `lineGeom`. A curve cannot be resolved there, so reporting a circle as
   * `pointOnLine` would build a constraint that holds the point nowhere — the
   * bug a bare rectangle id used to cause. Curves report `nearest`, which
   * `autoJoin` ignores.
   */
  it("gives a polyline segment a key that the pointOnLine constraint can resolve", () => {
    const pl = add(
      new PolylineEntity(
        [
          { x: 0, y: 200 },
          { x: 100, y: 200 },
          { x: 100, y: 260 },
        ],
        false,
      ),
    );
    const hit = snapAt({ x: 25, y: 200 });
    expect(hit?.kind).toBe("pointOnLine");
    expect(hit?.edgeKey).toBeDefined();

    // Exactly what autoJoin builds, resolved the way the solver resolves it.
    const geo = (id: string) => doc.entities.find((e) => e.id === id);
    const seg = resolveLineGeom(geo, `${pl.id}#${hit!.edgeKey}`);
    expect(seg, "the constraint target must resolve to a real segment").not.toBeNull();
    expect(seg!.a).toEqual({ x: 0, y: 200 });
    expect(seg!.b).toEqual({ x: 100, y: 200 });
  });

  it("keys the segment by its START VERTEX, so an inserted vertex cannot re-point it", () => {
    const pl = add(
      new PolylineEntity(
        [
          { x: 0, y: 200 },
          { x: 100, y: 200 },
          { x: 100, y: 260 },
        ],
        false,
      ),
    );
    const hit = snapAt({ x: 25, y: 200 });
    // An ordinal index would name a different segment after this; a vertex id
    // names the same one. This is why intersect.ts keys its segments the same.
    expect(hit?.edgeKey).toBe(pl.vertexIds[0]);
  });

  it("reports curves as `nearest`, which carries no line constraint", () => {
    add(new CircleEntity({ x: 100, y: 100 }, 50));
    const a = (30 * Math.PI) / 180;
    const hit = snapAt({ x: 100 + 50 * Math.cos(a), y: 100 + 50 * Math.sin(a) });

    expect(hit?.kind).toBe("nearest");
    // The negative that matters, with the positive control above proving the
    // resolver works at all: a circle is not resolvable as a line, so had this
    // been reported as pointOnLine the constraint would have held nothing.
    const geo = (id: string) => doc.entities.find((e) => e.id === id);
    expect(resolveLineGeom(geo, hit!.entityId)).toBeNull();
  });
});

describe("priority is unchanged", () => {
  it("an exact point beats a body snap sitting on top of it", () => {
    // A line's midpoint and its body are the same place. The midpoint must win,
    // or the marker tells the user one thing while the constraint does another.
    add(new LineEntity({ x: 0, y: 0 }, { x: 100, y: 0 }));
    expect(snapAt({ x: 50, y: 0 })?.kind).toBe("midpoint");
  });

  it("a crossing beats a body snap on either line through it", () => {
    add(new LineEntity({ x: 0, y: 0 }, { x: 100, y: 0 }));
    // Deliberately asymmetric: a first draft ran this line from -30 to +30, which
    // put its MIDPOINT on the crossing — and a midpoint is an exact point, so it
    // outranks an intersection by design. The test failed on its own fixture.
    add(new LineEntity({ x: 40, y: -10 }, { x: 40, y: 50 }));
    // (40, 0) is on both bodies and is their crossing, and is no named point.
    expect(snapAt({ x: 40, y: 0 })?.kind).toBe("intersection");
  });

  it("a full circle has no sweep to fall outside of", () => {
    // The arc path returns null outside its sweep; a circle must not inherit
    // that and go dead on some bearing.
    add(new CircleEntity({ x: 100, y: 100 }, 50));
    for (let deg = 0; deg < 360; deg += 7) {
      const a = (deg * Math.PI) / 180;
      const hit = snapAt({ x: 100 + 50 * Math.cos(a), y: 100 + 50 * Math.sin(a) });
      expect(hit, `no snap on the rim at ${deg}°`).not.toBeNull();
      expect(["nearest", "quadrant"]).toContain(hit!.kind);
    }
    expect(TAU).toBeGreaterThan(6); // guard against an unused-import lint edit
  });
});
