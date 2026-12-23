/**
 * Selection commands, the app's side: reading the selection a command is given,
 * and applying the edit log it gives back (plugin API 4).
 *
 * Reading is an ALLOW-LIST keyed on the entity type ({@link READERS}): a type is
 * given to a plugin only because a row here says how. `image` has no reader and
 * the hidden origin point is never selected, so neither ever leaves the app; a
 * new entity type is a compile error here until someone decides.
 *
 * Applying re-checks the whole log first (selectionData.ts `normalizeEdits`):
 * it came out of a sandbox. Only then does anything change, and the caller
 * (selectionCommands.ts) restores the document if applying throws partway.
 *
 * The rules a run keeps (each one has a test in test/selectionCommands.test.ts):
 *  - It changes only shapes it was given, and only the ones that are not read-only.
 *  - New shapes go on the layer of the shape they replace, or of the first
 *    selected shape, and into its plain group: never anywhere else.
 *  - Constraints, dimensions and variable bindings on a shape it changed are
 *    removed (re-solving them could move shapes that were not selected).
 *  - A toolpath that cut a replaced shape cuts its replacements.
 */

import { DEFAULT_LINE_SPACING, defaultFontId } from "../core/fontManager";
import type { Vec2 } from "../core/vec2";
import { stockDatum } from "../generators/index";
import { type Handle, NO_STOCK, Sketch } from "../generators/sketch";
import { constraintEntityIds, lineRefEntityId } from "../model/constraints";
import { type CADDocument, type GroupDef, ORIGIN_ENTITY_ID } from "../model/document";
import {
  ArcEntity,
  BezierEntity,
  CircleEntity,
  EllipseEntity,
  type Entity,
  type EntityId,
  type EntityType,
  LineEntity,
  PointEntity,
  PolyBezierEntity,
  PolylineEntity,
  RectEntity,
  TextEntity,
} from "../model/entities";
import { uniqueId } from "../model/ids";
import { applyCall, PluginCallError } from "./calls";
import {
  COMMAND_LIMITS,
  type DrawCall,
  type Edit,
  type EditFields,
  normalizeEdits,
  type SelectionType,
  type Selection,
  type SelShape,
} from "./selectionData";

const deg = (r: number): number => (r * 180) / Math.PI;
const rad = (d: number): number => (d * Math.PI) / 180;
const P = (p: Vec2): Vec2 => ({ x: p.x, y: p.y });

type Geometry<E> = (e: E) => Omit<SelShape, "ref" | "construction" | "readOnly">;

/**
 * How each entity type reaches a plugin, or `null` for never. `Record` over
 * EntityType, so adding a type without deciding here does not compile.
 */
const READERS: Record<EntityType, Geometry<never> | null> = {
  line: ((e: LineEntity) => ({ type: "line", a: P(e.a), b: P(e.b) })) as Geometry<never>,
  arc: ((e: ArcEntity) => ({
    type: "arc",
    center: P(e.center),
    radius: e.radius,
    startAngle: deg(e.startAngle),
    endAngle: deg(e.endAngle),
  })) as Geometry<never>,
  circle: ((e: CircleEntity) => ({ type: "circle", center: P(e.center), radius: e.radius })) as Geometry<never>,
  ellipse: ((e: EllipseEntity) => ({
    type: "ellipse",
    center: P(e.center),
    rx: e.rx,
    ry: e.ry,
    angle: deg(e.angle),
  })) as Geometry<never>,
  rectangle: ((e: RectEntity) => ({
    type: "rectangle",
    p0: P(e.minPt),
    p1: P(e.maxPt),
    cornerRadii: [...e.cornerRadii],
  })) as Geometry<never>,
  polyline: ((e: PolylineEntity) => ({ type: "polyline", points: e.points.map(P), closed: e.closed })) as Geometry<never>,
  bezier: ((e: BezierEntity) => ({
    type: "bezier",
    p0: P(e.p0),
    p1: P(e.p1),
    p2: P(e.p2),
    p3: P(e.p3),
  })) as Geometry<never>,
  polybezier: ((e: PolyBezierEntity) => ({
    type: "polybezier",
    nodes: e.nodes.map((n) => ({ pos: P(n.pos), inH: P(n.inH), outH: P(n.outH), smooth: n.smooth })),
    closed: e.closed,
  })) as Geometry<never>,
  point: ((e: PointEntity) => ({ type: "point", at: P(e.pos) })) as Geometry<never>,
  text: ((e: TextEntity) => ({
    type: "text",
    text: e.text,
    font: e.fontId,
    size: e.sizeMM,
    position: P(e.position),
    angle: deg(e.angle),
    align: e.align,
    lineSpacing: e.lineSpacing,
  })) as Geometry<never>,
  // Pixels are never given to a plugin.
  image: null,
};

/** Whether a selected entity of this type can be given to a command at all. */
export const readableType = (type: EntityType): type is SelectionType => READERS[type] !== null;

/** A selection read for one run, with the app-side map from each ref back to its entity. */
export interface ReadSelection {
  selection: Selection;
  /** ref → entity id. Never leaves the app. */
  ids: Map<string, EntityId>;
  /** Selected shapes the command was not given: images, and types it does not accept. */
  skipped: number;
}

/** The plain group an entity belongs to directly, when new shapes may join it. */
function plainGroupOf(doc: CADDocument, id: EntityId): GroupDef | null {
  const g = doc.groupOf(id);
  return g && !groupIsLinked(doc, g) ? g : null;
}

/** A group, or one it is nested in, is a generator part or a linked block. */
function groupIsLinked(doc: CADDocument, g: GroupDef | null): boolean {
  const seen = new Set<string>();
  for (let cur = g; cur && !seen.has(cur.id); cur = doc.groups.find((x) => x.id === cur!.parentGroupId) ?? null) {
    seen.add(cur.id);
    if (cur.definitionId !== undefined) return true;
    if (doc.features.some((f) => f.groupId === cur!.id)) return true;
  }
  return false;
}

/**
 * Whether a command may only read `e`: locked, or something regenerates or
 * syncs it (a generator part, a linked block, a pattern, a finger joint), so a
 * plugin's change would be undone or would break the link.
 */
export function isReadOnlyForCommands(doc: CADDocument, e: Entity): boolean {
  if (e.locked) return true;
  if (doc.patternOf(e.id)) return true;
  if (doc.fingerJoints.some((j) => j.a.entityId === e.id || j.b.entityId === e.id)) return true;
  return groupIsLinked(doc, doc.groupOf(e.id));
}

/** The selected shapes a command accepting `accepts` would be given. Cheap: for menus. */
export function acceptedSelection(doc: CADDocument, accepts: readonly SelectionType[]): Entity[] {
  return doc.selected.filter(
    (e) => e.id !== ORIGIN_ENTITY_ID && readableType(e.type) && accepts.includes(e.type as SelectionType),
  );
}

/**
 * Copy the selection a command accepting `accepts` is given. Throws
 * {@link PluginCallError} when more is selected than one run may take.
 */
export function readSelection(doc: CADDocument, accepts: readonly SelectionType[]): ReadSelection {
  const all = doc.selected.filter((e) => e.id !== ORIGIN_ENTITY_ID);
  const given = acceptedSelection(doc, accepts);
  if (given.length > COMMAND_LIMITS.shapes) {
    throw new PluginCallError(`more than ${COMMAND_LIMITS.shapes} shapes are selected`);
  }
  const ids = new Map<string, EntityId>();
  const shapes = given.map((e, i): SelShape => {
    const ref = `s${i}`;
    ids.set(ref, e.id);
    const read = READERS[e.type] as Geometry<Entity>;
    return {
      ref,
      construction: e.isConstruction,
      readOnly: isReadOnlyForCommands(doc, e),
      ...read(e),
    } as SelShape;
  });
  return {
    selection: { shapes, displayUnit: doc.displayUnit, stock: { ...stockDatum(doc) } },
    ids,
    skipped: all.length - given.length,
  };
}

/** What one applied run did, for the toast. */
export interface ApplyOutcome {
  added: number;
  changed: number;
  replaced: number;
  removed: number;
  constraintsRemoved: number;
  dimensionsRemoved: number;
  bindingsRemoved: number;
}

/** Build the entities a shape a command drew stands for. */
function drawEntities(call: DrawCall): Entity[] {
  if (call[0] === "text") {
    const s = call[2];
    return [
      new TextEntity(
        call[1],
        s.font ?? defaultFontId(),
        s.size,
        s.at,
        rad(s.angle),
        undefined,
        s.align,
        s.lineSpacing ?? DEFAULT_LINE_SPACING,
      ),
    ];
  }
  // Through the generators' own Sketch, so a command's line is a generator's line.
  const sketch = new Sketch({ params: {}, stock: NO_STOCK, displayUnit: "mm" });
  const handles: Handle[] = [];
  applyCall(sketch, call, handles);
  return [...sketch.entities];
}

const pt = (v: unknown): Vec2 => P(v as Vec2);

/**
 * A new entity of `old`'s type with `fields` applied: geometry from the edit,
 * everything else from `old`. Built fresh rather than mutated, so a half-applied
 * edit can never leave the document's own entity in between.
 */
function edited(old: Entity, f: EditFields): Entity {
  const get = <T>(k: string, cur: T): T => (k in f ? (f[k] as T) : cur);
  let e: Entity;
  switch (old.type) {
    case "line": {
      const o = old as LineEntity;
      e = new LineEntity(pt(get("a", o.a)), pt(get("b", o.b)));
      break;
    }
    case "arc": {
      const o = old as ArcEntity;
      e = new ArcEntity(
        pt(get("center", o.center)),
        get("radius", o.radius),
        "startAngle" in f ? rad(f.startAngle as number) : o.startAngle,
        "endAngle" in f ? rad(f.endAngle as number) : o.endAngle,
      );
      break;
    }
    case "circle": {
      const o = old as CircleEntity;
      e = new CircleEntity(pt(get("center", o.center)), get("radius", o.radius));
      break;
    }
    case "ellipse": {
      const o = old as EllipseEntity;
      e = new EllipseEntity(
        pt(get("center", o.center)),
        get("rx", o.rx),
        get("ry", o.ry),
        "angle" in f ? rad(f.angle as number) : o.angle,
      );
      break;
    }
    case "rectangle": {
      const o = old as RectEntity;
      const r = new RectEntity(pt(get("p0", o.minPt)), pt(get("p1", o.maxPt)));
      // Corners are the user's: kept as they were.
      r.cornerRadii = [...o.cornerRadii];
      r.cornerTypes = [...o.cornerTypes];
      e = r;
      break;
    }
    case "polyline": {
      const o = old as PolylineEntity;
      const points = (get("points", o.points) as Vec2[]).map(P);
      // Same count: the same vertices, so their ids (and the corners keyed to
      // them) stay. A different count: new vertices, and the corners go with the
      // old ones. Never a corner on the wrong vertex.
      const same = points.length === o.points.length;
      const p = new PolylineEntity(points, get("closed", o.closed), undefined, same ? o.vertexIds : undefined);
      if (same) {
        p.cornerRadii = new Map(o.cornerRadii);
        p.cornerTypes = new Map(o.cornerTypes);
      }
      // A moved vertex is no longer the regular polygon those params describe.
      if (o.polygon && !("points" in f)) p.polygon = { ...o.polygon, center: { ...o.polygon.center } };
      e = p;
      break;
    }
    case "bezier": {
      const o = old as BezierEntity;
      e = new BezierEntity(
        pt(get("p0", o.p0)),
        pt(get("p1", o.p1)),
        pt(get("p2", o.p2)),
        pt(get("p3", o.p3)),
      );
      break;
    }
    case "polybezier": {
      const o = old as PolyBezierEntity;
      if ("nodes" in f) {
        const given = f.nodes as { pos: Vec2; inH: Vec2; outH: Vec2; smooth: boolean }[];
        const same = given.length === o.nodes.length;
        // The handles are the plugin's now, so the curve is a drawn one, not fitted.
        e = new PolyBezierEntity(
          given.map((n, i) => ({
            id: same ? o.nodes[i].id : uniqueId(),
            pos: P(n.pos),
            inH: P(n.inH),
            outH: P(n.outH),
            smooth: n.smooth,
            symmetric: same ? o.nodes[i].symmetric : false,
          })),
          get("closed", o.closed),
          undefined,
          false,
        );
      } else {
        e = new PolyBezierEntity(o.nodes, get("closed", o.closed), undefined, o.fit);
      }
      break;
    }
    case "point": {
      const o = old as PointEntity;
      e = new PointEntity(pt(get("at", o.pos)));
      break;
    }
    case "text": {
      const o = old as TextEntity;
      e = new TextEntity(
        get("text", o.text),
        get("font", o.fontId),
        get("size", o.sizeMM),
        pt(get("position", o.position)),
        "angle" in f ? rad(f.angle as number) : o.angle,
        undefined,
        get("align", o.align),
        get("lineSpacing", o.lineSpacing),
      );
      break;
    }
    default:
      // image: never given, so never edited (normalizeEdits refuses its ref).
      throw new PluginCallError(`a ${old.type} cannot be edited by a command`);
  }
  e.layerId = old.layerId;
  e.isConstruction = "construction" in f ? (f.construction as boolean) : old.isConstruction;
  if (old.fixtureHeight !== undefined) e.fixtureHeight = old.fixtureHeight;
  if (old.name !== undefined) e.name = old.name;
  if (old.grain !== undefined) e.grain = old.grain;
  e.visible = old.visible;
  e.locked = old.locked;
  return e;
}

/**
 * Check `raw` (a command's edit log, straight out of the sandbox) against the
 * selection it was given, then apply it to `doc`. Throws {@link PluginCallError}
 * BEFORE changing anything when the log breaks a rule; the caller restores the
 * document if anything throws after that.
 */
export function applyEdits(doc: CADDocument, read: ReadSelection, raw: unknown): ApplyOutcome {
  const edits: Edit[] = normalizeEdits(raw, read.selection);
  const entityFor = (ref: string): Entity => {
    const id = read.ids.get(ref);
    const e = id === undefined ? undefined : doc.entities.find((x) => x.id === id);
    if (!e || e.id === ORIGIN_ENTITY_ID) throw new PluginCallError(`${ref} is no longer in the design`);
    return e;
  };
  // Where new shapes go: the first shape the run was given.
  const anchor = read.selection.shapes.length > 0 ? entityFor(read.selection.shapes[0].ref) : null;
  if (!anchor) throw new PluginCallError("the command was given no shapes");

  // Everything built and resolved before the first change.
  type Planned =
    | { kind: "draw"; entities: Entity[] }
    | { kind: "edit"; old: Entity; next: Entity }
    | { kind: "replace"; old: Entity; entities: Entity[] }
    | { kind: "remove"; old: Entity };
  const plan: Planned[] = edits.map((ed): Planned => {
    switch (ed[0]) {
      case "draw":
        return { kind: "draw", entities: drawEntities(ed[1]) };
      case "edit": {
        const old = entityFor(ed[1]);
        return { kind: "edit", old, next: edited(old, ed[2]) };
      }
      case "replace":
        return { kind: "replace", old: entityFor(ed[1]), entities: ed[2].flatMap(drawEntities) };
      case "remove":
        return { kind: "remove", old: entityFor(ed[1]) };
      default:
        // normalizeEdits admits only the four kinds above.
        throw new Error(`unknown edit "${String((ed as unknown[])[0])}"`);
    }
  });

  const touched = new Set<EntityId>();
  for (const p of plan) if (p.kind !== "draw") touched.add(p.old.id);

  // Parametrics on a changed shape go: the solve could otherwise move shapes
  // the user did not select, or pull the plugin's change straight back.
  const counts = { c: doc.constraints.length, d: doc.dimensions.length, b: doc.bindings.length };
  const refsTouched = (ref: EntityId) => touched.has(lineRefEntityId(ref));
  doc.constraints = doc.constraints.filter((c) => !constraintEntityIds(c).some(refsTouched));
  doc.dimensions = doc.dimensions.filter(
    (d) => !d.entities.some(refsTouched) && !d.points.some((p) => refsTouched(p.entityId)),
  );
  doc.bindings = doc.bindings.filter((b) => !touched.has(b.entityId));

  const place = (e: Entity, like: Entity): void => {
    e.layerId = like.layerId;
    if (like.fixtureHeight !== undefined && e.fixtureHeight === undefined) e.fixtureHeight = like.fixtureHeight;
    doc.entities.push(e);
    plainGroupOf(doc, like.id)?.entityIds.push(e.id);
  };

  const fresh: Entity[] = [];
  const gone: EntityId[] = [];
  const outcome: ApplyOutcome = {
    added: 0,
    changed: 0,
    replaced: 0,
    removed: 0,
    constraintsRemoved: counts.c - doc.constraints.length,
    dimensionsRemoved: counts.d - doc.dimensions.length,
    bindingsRemoved: counts.b - doc.bindings.length,
  };
  for (const p of plan) {
    if (p.kind === "draw") {
      for (const e of p.entities) place(e, anchor);
      fresh.push(...p.entities);
      outcome.added += p.entities.length;
    } else if (p.kind === "edit") {
      // The sanctioned id reuse: toolpaths keep cutting the same shape.
      doc.replaceInstanceEntity(p.old.id, p.next);
      fresh.push(p.next);
      outcome.changed++;
    } else if (p.kind === "replace") {
      for (const e of p.entities) place(e, p.old);
      fresh.push(...p.entities);
      const newIds = p.entities.map((e) => e.id);
      for (const op of doc.operations) {
        op.entityIds = op.entityIds.flatMap((id) => (id === p.old.id ? newIds : [id]));
        if (op.islandIds) op.islandIds = op.islandIds.flatMap((id) => (id === p.old.id ? newIds : [id]));
      }
      gone.push(p.old.id);
      outcome.replaced++;
    } else {
      gone.push(p.old.id);
      outcome.removed++;
    }
  }
  // What the run made or changed is the selection afterwards.
  doc.clearSelection();
  for (const e of fresh) e.selected = true;
  // Prunes what pointed at removed shapes, as Delete does, and emits.
  if (gone.length > 0) doc.batchRemove(gone);
  else doc.emitChange();
  return outcome;
}
