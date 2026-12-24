import { add, cross, dist, dot, len, normalize, rotate, sub, type Vec2 } from "../core/vec2";
import { bindingResiduals } from "../model/bindings";
import {
  type Constraint,
  constraintResiduals,
  type Geo,
  measureAngleBetweenLines,
  type PointRef,
  resolveLineGeom,
  SEGMENT_SEP,
} from "../model/constraints";
import {
  angleArms,
  type Dimension,
  dimensionResiduals,
  makeDimension,
} from "../model/dimensions";
import { builtinContext, type CADDocument, docGeo, ORIGIN_ENTITY_ID } from "../model/document";
import {
  ArcEntity,
  baseAnchorKey,
  CircleEntity,
  type Entity,
  LineEntity,
  PointEntity,
  PolylineEntity,
} from "../model/entities";
import { varMap } from "../model/variables";
import { buildBlockModel, type DofBlock } from "./blockModel";

/**
 * Turn what an angle is about, before the solver runs.
 *
 * Each step of a solve is a straight line and a turn is not, so an angle left to
 * the solver is paid for in size: a loose 50 mm line taken from 0 to 90 degrees
 * came out 107 mm long, and a slot sent to 200 closed up altogether. So an angle
 * the sketch doesn't have yet is given to it here, by turning a piece of the
 * sketch rigidly. What the solver then does is only to bring the rest along.
 *
 * It sits in front of every settled solve, because that is where every way of
 * changing an angle meets: a dimension edited on the canvas or in Properties, a
 * formula, a variable, a file. A drag never comes here (see `solve`).
 *
 * The drawing is seen as BODIES: a line, one segment of a polyline, an arc, a
 * rigid block. Those whose direction is tied to the line turn with it. Whatever
 * hangs off them by one point is carried along as it is. What is joined at more
 * than one place, like the rest of an outline, is left for the solver.
 */

/** Everything that does not move: the origin, the stock, fixed shapes. */
const GROUND = "";

/** An angle this close (degrees or radians, as its equation reads) is already met. */
const MET = 1e-4;
/** Two points this close, in mm, are one. */
const SAME = 1e-6;

/** Constraints that fix one shape's direction by another's. */
const TIES_DIRECTION = new Set<Constraint["type"]>([
  "parallel",
  "perpendicular",
  "tangent",
  "collinear",
  "angle",
]);
/** Constraints that say nothing about where one shape is from another. */
const NOT_A_PLACE = new Set<Constraint["type"]>([
  "parallel",
  "perpendicular",
  "angle",
  "equal",
  "fixed",
]);

type Source = { constraint: Constraint } | { dimension: Dimension };

/** One angle the sketch does not have yet. */
interface Asked {
  source: Source;
  /** The line it is about, or both of them. */
  lines: string[];
  /** How far to turn `lines[side]`, in radians. */
  turn: (side: number) => number;
}

interface Handle {
  ent: Entity;
  key: string;
}

interface Body {
  points: Handle[];
  /** The two ends, for a line or a segment. */
  ends?: [Handle, Handle];
  round?: ArcEntity | CircleEntity;
  block?: DofBlock;
}

/** Two or more bodies held in place against each other, and the points that do it. */
interface Tie {
  bodies: string[];
  points: { body: string; at: Vec2 }[];
  /** For a coincident: the two points that are one. */
  joint?: [string, string];
}

/** A way to turn: which bodies turn about where, and which are only carried. */
interface Move {
  turning: Set<string>;
  pivot: Vec2;
  angle: number;
  carried: Map<string, Vec2>;
  /** Places where the sketch is pulled apart and the solver has to close it. */
  strain: number;
}

const pointId = (id: string, key: string): string => `${id}:${key}`;
const isSource = (s: Source, x: Constraint | Dimension): boolean =>
  ("constraint" in s ? s.constraint : s.dimension) === x;

/**
 * Give the sketch the angles it is asked for, by turning pieces of it, and settle
 * the rest with `settle`. If no way of turning ends with everything satisfied, the
 * document is left exactly as it was, for the solver to do what it can and say so.
 */
export function turnFirst(doc: CADDocument, settle: () => void): void {
  const asked = unmetAngles(doc);
  if (asked.length === 0) return;

  const ids = linkedTo(
    doc,
    asked.flatMap((a) => a.lines.map((ref) => ref.split(SEGMENT_SEP)[0])),
  );
  const undo = remember(doc);
  const corners = cornersOf(new Bodies(doc));

  const attempt = (pick: Pick, strict: boolean): boolean => {
    // What may change size: only what the solver has to stretch to close a gap.
    const loose = new Set<string>();
    for (const a of asked) {
      // Turning one can settle the next, or change how far it has to go.
      const now = askedNow(doc, a.source);
      if (!now) continue;
      const bodies = new Bodies(doc);
      const move = pick(bodies, now);
      if (!move) return false;
      for (const id of bodies.apply(move, now)) loose.add(id);
      if (askedNow(doc, a.source)) return false;
    }
    const dimensions = doc.dimensions;
    if (strict) doc.dimensions = [...dimensions, ...sizesHeld(doc, ids, loose)];
    try {
      settle();
      return satisfied(doc, ids) && (!strict || !turnedInsideOut(doc, corners, loose));
    } finally {
      doc.dimensions = dimensions;
    }
  };

  /** The nth way for each, turning the line alone or with all that is joined to it. */
  const nth =
    (n: number, whole = false): Pick =>
    (bodies, a) => {
      const moves = bodies.waysToTurn(a, whole);
      return moves[asked.length > 1 ? Math.min(n, moves.length - 1) : n];
    };
  if (attempt(nth(0), true)) return;
  undo();
  // An outline too stiff, or turned too far, for one edge of it to turn alone.
  if (attempt(nth(0, true), true)) return;
  undo();
  // Something else changes a size too: let it. But not before every way of
  // keeping the sizes has been tried.
  const fits = attempt(nth(0), false);
  undo();
  if (!fits) return;
  for (const n of [1, 2]) {
    if (attempt(nth(n), true)) return;
    undo();
  }
  attempt(nth(0), false);
}

type Pick = (bodies: Bodies, a: Asked) => Move | undefined;

function residualsOf(s: Source, geo: Geo): number[] {
  return "constraint" in s
    ? constraintResiduals(s.constraint, geo)
    : dimensionResiduals(s.dimension, geo);
}

/** `source` as something to turn for, or null when it is met or can't be read. */
function askedNow(doc: CADDocument, source: Source): Asked | null {
  const geo = docGeo(doc);
  const [off] = residualsOf(source, geo);
  if (off === undefined || !(Math.abs(off) > MET)) return null;

  if ("constraint" in source) {
    const c = source.constraint;
    const [p, q] = c.entities.map((ref) => resolveLineGeom(geo, ref));
    if (!p || !q) return null;
    // A locked angle does not tell a line from the same line reversed, so the
    // near one of the two is what is asked for.
    const by = (c.params?.[0] ?? 0) - measureAngleBetweenLines(p, q);
    const turn = by - Math.PI * Math.round(by / Math.PI);
    return { source, lines: c.entities.slice(0, 2), turn: (side) => (side ? turn : -turn) };
  }
  const d = source.dimension;
  if (d.type === "angle-x")
    return { source, lines: [d.entities[0]], turn: () => (-off * Math.PI) / 180 };
  const arms = angleArms(d, geo);
  if (!arms) return null;
  // The dimension reads 0 to 180 whichever way round; keep the way it lies now.
  const now = Math.atan2(cross(arms.d1, arms.d2), dot(arms.d1, arms.d2));
  const turn = (now < 0 ? -d.value : d.value) - now;
  return { source, lines: d.entities.slice(0, 2), turn: (side) => (side ? turn : -turn) };
}

function unmetAngles(doc: CADDocument): Asked[] {
  const sources: Source[] = [
    ...doc.constraints.filter((c) => c.type === "angle").map((constraint) => ({ constraint })),
    ...doc.dimensions
      .filter((d) => d.driving && (d.type === "angle-x" || d.type === "angle"))
      .map((dimension) => ({ dimension })),
  ];
  return sources.flatMap((s) => askedNow(doc, s) ?? []);
}

export const refsOf = (c: Constraint | Dimension): string[] => [
  ...(c.entities ?? []).map((ref) => ref.split(SEGMENT_SEP)[0]),
  ...(c.points ?? []).map((p) => p.entityId),
];

/** Every shape some chain of constraints and dimensions leads to from `from`. */
export function linkedTo(doc: CADDocument, from: readonly string[]): Set<string> {
  const still = new Set(doc.constraints.flatMap((c) => (c.type === "fixed" ? c.entities : [])));
  still.add(ORIGIN_ENTITY_ID);
  const links: string[][] = [
    ...doc.constraints.map(refsOf),
    ...doc.dimensions.filter((d) => d.driving).map(refsOf),
    ...doc.groups.filter((g) => g.rigid).map((g) => [g.id, ...g.entityIds]),
  ];
  const at = new Map<string, string[][]>();
  for (const link of links)
    for (const id of link) {
      const list = at.get(id);
      if (list) list.push(link);
      else at.set(id, [link]);
    }
  // A Set grows under its own iterator, so this walks what it finds.
  const ids = new Set(from);
  for (const id of ids)
    if (!still.has(id)) for (const link of at.get(id) ?? []) for (const x of link) ids.add(x);
  for (const id of still) ids.delete(id);
  return ids;
}

/** Whether everything that touches `ids` is satisfied, as the solver judges it. */
export function satisfied(doc: CADDocument, ids: Set<string>): boolean {
  const geo = docGeo(doc);
  const vars = varMap(doc.variables, builtinContext(doc));
  const met = (r: number[]) => r.every((v) => Math.abs(v) < MET);
  const ours = (c: Constraint | Dimension) => refsOf(c).some((id) => ids.has(id));
  return (
    doc.constraints.every((c) => !ours(c) || met(constraintResiduals(c, geo))) &&
    doc.dimensions.every((d) => !d.driving || !ours(d) || met(dimensionResiduals(d, geo))) &&
    doc.bindings.every((b) => !ids.has(b.entityId) || met(bindingResiduals(b, geo, vars)))
  );
}

/** Note where everything is; the function returned puts it back. */
export function remember(doc: CADDocument): () => void {
  const shapes = doc.entities.map((ent) => ({
    ent,
    points: [...ent.dofPoints(), ...ent.dragOnlyPoints()],
    scalars: ent.dofScalars(),
    // A polygon keeps its centre beside its corners.
    centre: ent instanceof PolylineEntity && ent.polygon ? { ...ent.polygon.center } : null,
  }));
  const groups = doc.groups.map((g) => ({ g, origin: g.origin && { ...g.origin }, angle: g.angle }));
  return () => {
    for (const { ent, points, scalars, centre } of shapes) {
      for (const p of points) ent.setPoint(p.key, p.pos);
      for (const s of scalars) ent.setScalar(s.key, s.value);
      if (centre && ent instanceof PolylineEntity && ent.polygon) ent.polygon.center = { ...centre };
    }
    for (const { g, origin, angle } of groups) {
      if (origin) Object.assign(g.origin!, origin);
      if (angle !== undefined) g.angle = angle;
    }
  };
}

/**
 * The lengths and radii in this piece as dimensions, to hold them for one solve.
 * Not one that has a dimension of its own, nor a length in `loose`.
 */
function sizesHeld(doc: CADDocument, ids: Set<string>, loose: Set<string>): Dimension[] {
  const own = new Set<string>();
  for (const d of doc.dimensions) {
    if (!d.driving) continue;
    if (d.points.length === 2) own.add(d.points.map((p) => pointId(p.entityId, p.key)).sort().join());
    if (d.type === "radius" || d.type === "diameter") own.add(d.entities[0]);
  }
  for (const b of doc.bindings) own.add(b.entityId);
  const holds: Dimension[] = [];
  for (const [id, body] of new Bodies(doc).all) {
    if (body.round && ids.has(id) && !own.has(id))
      holds.push(makeDimension("radius", { entities: [id], value: body.round.radius, offset: 0 }));
    if (!body.ends || loose.has(id) || !ids.has(body.ends[0].ent.id)) continue;
    const points: PointRef[] = body.ends.map(({ ent, key }) => ({ entityId: ent.id, key }));
    if (own.has(points.map((p) => pointId(p.entityId, p.key)).sort().join())) continue;
    const [a, b] = body.ends.map(({ ent, key }) => ent.getPoint(key));
    if (dist(a, b) > SAME)
      holds.push(makeDimension("distance", { points, value: dist(a, b), offset: 0 }));
  }
  return holds;
}

/** Where two straight bodies meet end to end, and which way the corner bends. */
type Corner = { bodies: [string, string]; bend: number };

function cornersOf(bodies: Bodies): Corner[] {
  return bodies.ties.flatMap((t): Corner[] => {
    if (!t.joint || t.bodies.length !== 2) return [];
    const [p, q] = t.bodies.map((id, i) => {
      const ends = bodies.all.get(id)?.ends;
      const from = ends?.findIndex((h) => pointId(h.ent.id, h.key) === t.joint![i]) ?? -1;
      if (!ends || from < 0) return null;
      const [here, there] = [ends[from], ends[1 - from]].map((h) => h.ent.getPoint(h.key));
      return normalize(sub(there, here));
    });
    return p && q ? [{ bodies: [t.bodies[0], t.bodies[1]], bend: cross(p, q) }] : [];
  });
}

/** Whether a corner of something that was stretched now bends the other way. */
function turnedInsideOut(doc: CADDocument, before: Corner[], loose: Set<string>): boolean {
  if (loose.size === 0) return false;
  const after = new Map(cornersOf(new Bodies(doc)).map((c) => [c.bodies.join(), c.bend]));
  return before.some(({ bodies, bend }) => {
    const now = after.get(bodies.join());
    const clear = now !== undefined && Math.min(Math.abs(bend), Math.abs(now)) > 1e-3;
    return clear && now * bend < 0 && bodies.some((id) => loose.has(id));
  });
}

/** The drawing as it lies now, seen as bodies and what ties them. */
class Bodies {
  readonly all = new Map<string, Body>();
  readonly ties: Tie[] = [];
  private readonly geo: Geo;
  private readonly byId: Map<string, Entity>;
  private readonly model: ReturnType<typeof buildBlockModel>;
  private readonly still: Set<string>;

  constructor(private readonly doc: CADDocument) {
    this.geo = docGeo(doc);
    this.byId = new Map(doc.entities.map((e) => [e.id, e]));
    this.model = buildBlockModel(doc, this.byId);
    this.still = new Set(doc.constraints.flatMap((c) => (c.type === "fixed" ? c.entities : [])));
    this.still.add(ORIGIN_ENTITY_ID);

    for (const block of this.model.blocks)
      if (!this.model.fixedBlocks.has(block.id)) this.all.set(this.of(block.id), { points: [], block });
    for (const ent of doc.entities) {
      if (this.still.has(ent.id) || this.model.blockByEntity.has(ent.id)) continue;
      if (ent instanceof PolylineEntity) this.addPolyline(ent);
      else this.addShape(ent);
    }
    for (const c of doc.constraints) if (!NOT_A_PLACE.has(c.type)) this.addTie(c);
    for (const d of doc.dimensions) if (d.driving && d.type !== "angle") this.addTie(d);
  }

  private addShape(ent: Entity): void {
    const points = [...ent.dofPoints(), ...ent.dragOnlyPoints()].map(({ key }) => ({ ent, key }));
    this.all.set(ent.id, {
      points,
      ends: ent instanceof LineEntity ? [points[0], points[1]] : undefined,
      round: ent instanceof ArcEntity || ent instanceof CircleEntity ? ent : undefined,
    });
  }

  private addPolyline(ent: PolylineEntity): void {
    const n = ent.segmentCount();
    const vertex = (i: number) => ({ ent, key: `v${ent.vertexIds[i % ent.points.length]}` });
    for (let i = 0; i < n; i++) {
      const ends: [Handle, Handle] = [vertex(i), vertex(i + 1)];
      this.all.set(`${ent.id}${SEGMENT_SEP}${i}`, { points: ends, ends });
      if (i + 1 === n && !ent.closed) break;
      const bodies = [i, (i + 1) % n].map((k) => `${ent.id}${SEGMENT_SEP}${k}`);
      const id = pointId(ent.id, ends[1].key);
      const at = ent.getPoint(ends[1].key);
      this.ties.push({ bodies, points: bodies.map((body) => ({ body, at })), joint: [id, id] });
    }
  }

  private addTie(c: Constraint | Dimension): void {
    const points = (c.points ?? []).flatMap((p) => {
      const at = this.read(p);
      return at ? [{ body: this.of(p.entityId, p.key), at }] : [];
    });
    const bodies = [...points.map((p) => p.body), ...(c.entities ?? []).map((ref) => this.ofLine(ref))];
    if (c.type === "fixedPoint") bodies.push(GROUND);
    if (new Set(bodies).size < 2) return;
    const joint = c.type === "coincident" && c.points.map((p) => pointId(p.entityId, p.key));
    this.ties.push({ bodies, points, joint: joint ? [joint[0], joint[1]] : undefined });
  }

  private read(p: PointRef): Vec2 | null {
    try {
      return this.geo(p.entityId)?.getPoint(p.key) ?? null;
    } catch {
      return null; // a stale key: the solver leaves it out too
    }
  }

  /** The body a shape, or one point or segment of it, belongs to. */
  private of(id: string, key = ""): string {
    const block = this.model.blockByEntity.get(id) ?? this.model.blockById.get(id);
    if (block) return this.model.fixedBlocks.has(block.id) ? GROUND : `block:${block.id}`;
    const ent = this.byId.get(id);
    if (!ent || this.still.has(id)) return GROUND;
    if (!(ent instanceof PolylineEntity)) return id;
    const raw = baseAnchorKey(key);
    const at = [raw, raw.replace(/^(mid_|v)/, "")].map((k) => ent.vertexIds.indexOf(k));
    const i = Math.max(...at, 0);
    return `${id}${SEGMENT_SEP}${Math.min(i, ent.segmentCount() - 1)}`;
  }

  private ofLine(ref: string): string {
    const [id, key] = ref.split(SEGMENT_SEP);
    return this.of(id, key);
  }

  /** The bodies that turn when `body` does: those tied to it by direction. */
  private turnsWith(body: string, source: Source, roundCorners: boolean): Set<string> {
    const links = [
      ...this.doc.constraints.filter(
        (c) => TIES_DIRECTION.has(c.type) && (roundCorners || c.type !== "tangent"),
      ),
      ...this.doc.dimensions.filter((d) => d.driving && d.type === "angle"),
    ]
      .filter((c) => !isSource(source, c))
      .map((c) => c.entities.map((ref) => this.ofLine(ref)));
    const found = new Set([body]);
    for (const at of found)
      if (at !== GROUND)
        for (const link of links) if (link.includes(at)) for (const x of link) found.add(x);
    return found;
  }

  /** Whether something says which way these bodies point, so that they can't turn. */
  private pointsOneWay(turning: Set<string>, source: Source): boolean {
    if (turning.has(GROUND)) return true;
    // A rectangle stays square to the axes; a picture or text turns only by hand.
    for (const id of turning) {
      const body = this.all.get(id);
      if (!body?.ends && !body?.round && !body?.block) return true;
    }
    const within = (c: Constraint | Dimension) => {
      const at = [
        ...(c.entities ?? []).map((ref) => this.ofLine(ref)),
        ...(c.points ?? []).map((p) => this.of(p.entityId, p.key)),
      ];
      return at.length > 0 && at.every((id) => turning.has(id));
    };
    return (
      this.doc.constraints.some(
        (c) => (c.type === "horizontal" || c.type === "vertical") && within(c),
      ) ||
      this.doc.dimensions.some(
        (d) =>
          d.driving &&
          !isSource(source, d) &&
          (d.type === "angle-x" || d.type === "horizontal" || d.type === "vertical") &&
          within(d),
      )
    );
  }

  /**
   * The ways to turn one side of `a`, the one that disturbs the least first. With
   * `whole`, what is joined to it at more than one place turns along; none, if
   * nothing is.
   */
  waysToTurn(a: Asked, whole = false): Move[] {
    const line = a.lines.map((ref) => this.ofLine(ref));
    const moves: Move[] = [];
    // Of two lines, the second is turned towards the first.
    for (const side of a.lines.length > 1 ? [1, 0] : [0]) {
      // Round corners pass a direction on, as a slot's ends do, unless that is
      // what makes the turn impossible: a corner's own radius joins both its sides.
      const turning = [true, false]
        .map((round) => this.turnsWith(line[side], a.source, round))
        .find((t) => !t.has(line[1 - side]) && !this.pointsOneWay(t, a.source));
      if (!turning) continue;
      if (whole) {
        const alone = turning.size;
        for (const { bodies, pulls } of this.hangingOff(turning))
          if (pulls.some((p) => dist(p, pulls[0]) > SAME) && !bodies.includes(line[1 - side]))
            for (const id of bodies) turning.add(id);
        if (turning.size === alone || this.pointsOneWay(turning, a.source)) continue;
      }
      for (const pivot of this.pivots(a, side, turning)) {
        const move = this.plan(turning, pivot, a.turn(side));
        if (!moves.some((m) => m.turning === turning && dist(m.pivot, pivot) < SAME)) moves.push(move);
      }
    }
    // A stable sort: between equals, the order above stands.
    moves.sort((p, q) => p.strain - q.strain);
    return a.lines.length > 1 ? moves.filter((m) => this.gets(m, a)) : moves;
  }

  /** The points a turn could be about, the most natural first. */
  private pivots(a: Asked, side: number, turning: Set<string>): Vec2[] {
    const mine = resolveLineGeom(this.geo, this.lineRef(a.lines[side]));
    if (!mine) return [];
    const held = this.ties
      .filter((t) => t.bodies.includes(GROUND))
      .flatMap((t) => t.points.filter((p) => turning.has(p.body)).map((p) => p.at));
    if (a.lines.length < 2) return [mine.a, mine.b, ...held];
    const arms = angleArms({ entities: a.lines }, this.geo);
    if (!arms) return [mine.a, mine.b, ...held];
    const ends = [mine.a, mine.b].sort((p, q) => dist(p, arms.vertex) - dist(q, arms.vertex));
    return [ends[0], arms.vertex, ends[1], ...held];
  }

  /** A line ref as the constraints read it: a segment by its vertex alone. */
  private lineRef(ref: string): string {
    const [id, key] = ref.split(SEGMENT_SEP);
    if (key === undefined || !(this.byId.get(id) instanceof PolylineEntity)) return ref;
    return `${id}${SEGMENT_SEP}${baseAnchorKey(key).replace(/^mid_/, "")}`;
  }

  /** What turning these bodies does to everything joined to them. */
  private plan(turning: Set<string>, pivot: Vec2, angle: number): Move {
    const shift = (p: Vec2) => sub(add(pivot, rotate(sub(p, pivot), angle)), p);
    const carried = new Map<string, Vec2>();
    let strain = 0;
    for (const { bodies, pulls, grounded } of this.hangingOff(turning)) {
      const moves = pulls.map(shift);
      const apart = moves.some((m) => dist(m, moves[0]) > SAME);
      if (grounded || bodies.length === 0) strain += moves.filter((m) => len(m) > SAME).length;
      else if (apart) strain += 1;
      else for (const id of bodies) carried.set(id, moves[0]);
    }
    return { turning, pivot, angle, carried, strain };
  }

  /** The pieces left when `turning` is taken out, and the points each is held by. */
  private hangingOff(
    turning: Set<string>,
  ): { bodies: string[]; pulls: Vec2[]; grounded: boolean }[] {
    const at = new Map<string, Tie[]>();
    for (const t of this.ties)
      for (const id of new Set(t.bodies)) {
        const list = at.get(id);
        if (list) list.push(t);
        else at.set(id, [t]);
      }
    const pieces: { bodies: string[]; pulls: Vec2[]; grounded: boolean }[] = [];
    const seen = new Set<string>();
    for (const start of turning)
      for (const tie of at.get(start) ?? []) {
        const mine = tie.points.filter((p) => turning.has(p.body)).map((p) => p.at);
        if (tie.bodies.includes(GROUND)) pieces.push({ bodies: [], pulls: mine, grounded: true });
        for (const first of tie.bodies) {
          if (first === GROUND || turning.has(first) || seen.has(first)) continue;
          const piece = new Set([first]);
          const pulls: Vec2[] = [];
          let grounded = false;
          for (const id of piece) {
            seen.add(id);
            for (const t of at.get(id) ?? []) {
              if (t.bodies.includes(GROUND)) grounded = true;
              if (t.bodies.some((x) => turning.has(x))) pulls.push(...this.pulledAt(t, turning, id));
              for (const x of t.bodies) if (x !== GROUND && !turning.has(x)) piece.add(x);
            }
          }
          pieces.push({ bodies: [...piece], pulls, grounded });
        }
      }
    return pieces;
  }

  /** Where the turning bodies pull on `body` through `t`. */
  private pulledAt(t: Tie, turning: Set<string>, body: string): Vec2[] {
    const mine = t.points.filter((p) => turning.has(p.body));
    const points = mine.length > 0 ? mine : t.points;
    if (points.length > 0) return points.map((p) => p.at);
    const own = this.all.get(body);
    const h = own?.points[0];
    return h ? [h.ent.getPoint(h.key)] : own?.block ? [own.block.origin] : [];
  }

  /** Whether `move` ends with the angle asked for. It does not always between
   *  lines that don't touch: their corner moves, and may come out on the other
   *  side of one of them. */
  private gets(move: Move, a: Asked): boolean {
    const undo = remember(this.doc);
    this.apply(move, a);
    const got = askedNow(this.doc, a.source) === null;
    undo();
    return got;
  }

  /**
   * Move the shapes. Returns the bodies left for the solver to stretch: those with
   * one end pulled along and the other not.
   */
  apply(move: Move, a: Asked): Set<string> {
    const { turning, pivot, angle, carried } = move;
    const to = new Map<string, Handle & { at: Vec2 }>();
    const put = (body: Body, place: (p: Vec2) => Vec2) => {
      for (const { ent, key } of body.points) {
        const id = pointId(ent.id, key);
        if (!to.has(id)) to.set(id, { ent, key, at: place(ent.getPoint(key)) });
      }
      if (body.block) body.block.origin = place(body.block.origin);
    };
    for (const id of turning) {
      const body = this.all.get(id);
      if (!body) continue;
      put(body, (p) => add(pivot, rotate(sub(p, pivot), angle)));
      if (body.block) body.block.angle = wrap(body.block.angle + angle);
      if (body.round instanceof ArcEntity) {
        body.round.startAngle = wrap(body.round.startAngle + angle);
        body.round.endAngle = wrap(body.round.endAngle + angle);
      }
    }
    for (const [id, by] of carried) put(this.all.get(id)!, (p) => add(p, by));

    // Line ends and points joined to one that moved go with it, so an outline
    // stays closed and only the lines next to the turned one change.
    const joined = new Map<string, string[]>();
    for (const { joint } of this.ties)
      if (joint)
        for (const [p, q] of [joint, [joint[1], joint[0]]])
          joined.set(p, [...(joined.get(p) ?? []), q]);
    for (const [id, { at }] of to)
      for (const next of joined.get(id) ?? []) {
        const [entId, key] = next.split(":");
        const ent = this.byId.get(entId);
        const free = ent && !this.still.has(entId) && !this.model.blockByEntity.has(entId);
        const loose =
          ent instanceof LineEntity || ent instanceof PolylineEntity || ent instanceof PointEntity;
        if (free && loose && !to.has(next)) to.set(next, { ent, key, at });
      }

    for (const { ent, key, at } of to.values()) ent.setPoint(key, at);
    this.model.reprojectBlocks();

    const named = new Set(a.lines.map((ref) => this.ofLine(ref)));
    const loose = new Set<string>();
    if (move.strain > 0)
      for (const id of this.all.keys())
        if (!turning.has(id) && !carried.has(id) && !named.has(id)) loose.add(id);
    return loose;
  }
}

/** An angle brought into (−π, π]. */
const wrap = (a: number): number => a - 2 * Math.PI * Math.ceil((a - Math.PI) / (2 * Math.PI));
