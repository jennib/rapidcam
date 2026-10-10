import { makeConstraint } from "../../src/model/constraints";
import { makeDimension } from "../../src/model/dimensions";
import { CADDocument } from "../../src/model/document";
import { ArcEntity, LineEntity } from "../../src/model/entities";

/**
 * A Reuleaux triangle drawn the way a person draws one: a construction triangle,
 * then three arcs, each centred on one corner and running from the next corner to
 * the one after, every end tied to a corner with a coincident.
 *
 * It is a good fixture because it is REDUNDANT on purpose. Each arc forces two
 * sides equal (its radius reaches both its other corners); three arcs give three
 * such statements and the third follows from the first two. So the equations
 * outnumber the independent ones by exactly one, which is the case a DOF count
 * made of "variables minus equations" gets wrong.
 *
 * Free before any size or position is given: x, y and the size — 3. The base is
 * horizontal, which removes the turn.
 */
export interface Reuleaux {
  doc: CADDocument;
  /** The three sides, base (A→B) first. */
  lines: LineEntity[];
  /** The three arcs, centred on C, A and B in that order. */
  arcs: ArcEntity[];
}

const W = 80;
const A = { x: 100, y: 100 };
const B = { x: A.x + W, y: A.y };
const C = { x: A.x + W / 2, y: A.y + (W * Math.sqrt(3)) / 2 };

export function buildReuleaux(): Reuleaux {
  const doc = new CADDocument({ width: 400, height: 300 });
  const ab = doc.add(new LineEntity(A, B)) as LineEntity;
  const bc = doc.add(new LineEntity(B, C)) as LineEntity;
  const ca = doc.add(new LineEntity(C, A)) as LineEntity;
  for (const l of [ab, bc, ca]) l.isConstruction = true;

  const coincident = (e1: string, k1: string, e2: string, k2: string) =>
    doc.addConstraint(
      makeConstraint("coincident", {
        points: [
          { entityId: e1, key: k1 },
          { entityId: e2, key: k2 },
        ],
      }),
    );
  coincident(ab.id, "b", bc.id, "a");
  coincident(bc.id, "b", ca.id, "a");
  coincident(ca.id, "b", ab.id, "a");
  doc.addConstraint(makeConstraint("horizontal", { entities: [ab.id] }));

  // Corner → which line end sits on it.
  const at = {
    A: { id: ab.id, key: "a" },
    B: { id: ab.id, key: "b" },
    C: { id: bc.id, key: "b" },
  };
  const arc = (centre: keyof typeof at, from: keyof typeof at, to: keyof typeof at, ctr: typeof A, a0: number, a1: number) => {
    const e = doc.add(new ArcEntity(ctr, W, (a0 * Math.PI) / 180, (a1 * Math.PI) / 180)) as ArcEntity;
    coincident(e.id, "c", at[centre].id, at[centre].key);
    coincident(e.id, "start", at[from].id, at[from].key);
    coincident(e.id, "end", at[to].id, at[to].key);
    return e;
  };
  const arcs = [
    arc("C", "A", "B", C, -120, -60),
    arc("A", "B", "C", A, 0, 60),
    arc("B", "C", "A", B, 120, 180),
  ];
  return { doc, lines: [ab, bc, ca], arcs };
}

/** Size the shape: a radius on the first arc IS the width of a Reuleaux triangle. */
export function sizeReuleaux(r: Reuleaux, width: number): void {
  r.doc.addDimension(
    makeDimension("radius", { entities: [r.arcs[0].id], value: width, offset: 0, driving: true }),
  );
}

/** Pin the apex (the first arc's centre) where it is, which leaves nothing free. */
export function pinReuleaux(r: Reuleaux): void {
  const p = r.arcs[0].center;
  r.doc.addConstraint(
    makeConstraint("fixedPoint", {
      points: [{ entityId: r.arcs[0].id, key: "c" }],
      params: [p.x, p.y],
    }),
  );
}

/** Width of the outline in direction `deg`: the span of every arc sample along it. */
export function widthAt(r: Reuleaux, deg: number): number {
  const u = { x: Math.cos((deg * Math.PI) / 180), y: Math.sin((deg * Math.PI) / 180) };
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const a of r.arcs) {
    const span = (((a.endAngle - a.startAngle) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    for (let i = 0; i <= 200; i++) {
      const t = a.startAngle + (span * i) / 200;
      const v = (a.center.x + a.radius * Math.cos(t)) * u.x + (a.center.y + a.radius * Math.sin(t)) * u.y;
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
  }
  return hi - lo;
}
