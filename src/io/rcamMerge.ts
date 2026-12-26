/**
 * Three-way merge for `.rcam` files — the thing git calls when two people have
 * edited one design.
 *
 * Git's own merge is textual, and a design is not text. Two branches appending
 * an entity write to the same lines and conflict every time, on edits that do
 * not overlap at all; and a person resolving that by hand has to decide, per
 * hunk, whether two blocks of coordinates are the same shape. This merges by
 * IDENTITY instead: every collection is keyed by id, and an object is a conflict
 * only when both sides changed the SAME object to different values.
 *
 * That works only because the ids are globally unique. While they were
 * per-document counters, two branches both minted `ent8` for different shapes,
 * and keying by id would have FUSED them — a clean merge producing geometry
 * neither person drew. See `uniqueId` in ../model/ids.
 *
 * What this does not do is decide whether the merged design still makes sense: a
 * dimension kept by one side can reference an entity the other deleted. The
 * conflicts below are the ones visible from the file's structure alone; the full
 * semantic check (`checkRcamText`) is a separate pass the caller runs on the
 * result, because merging and validating are different jobs.
 */

import type { RcamFile } from "./fileio";
import { describeObject, describeScalar } from "./rcamObjectNames";
import { fromMM } from "../core/units";
import type { Unit } from "../core/units";

export interface MergeConflict {
  /**
   * Where it is, addressed by id: `entities[ent-mfk3-a7b2].p0.x`.
   *
   * Exact and stable, and the seam anything programmatic should key on — do not
   * change this format to make it prettier. {@link MergeConflict.what} is the
   * half meant for people.
   */
  where: string;
  /**
   * WHICH SHAPE, in words: `Circle ⌀8.00 mm at (120.0, 45.0) mm`.
   *
   * `where` is unfindable by eye — nobody can pick `ent-mfk3-a7b2` out of a
   * canvas — so a person reviewing a conflicted merge got an exact address they
   * could not act on. Absent only when there is nothing to say beyond the id.
   */
  what?: string;
  /**
   * The two values that disagreed, ready to read: `"44.00 mm"` / `"52.00 mm"`.
   *
   * Resolving a conflict means CHOOSING between two values, and the report used
   * to show only the one that survived — to see the alternative you had to dig
   * the other side's file out of git and read the raw JSON, which is the work
   * this driver exists to save. Present only for a field-level disagreement
   * between two simple values: two whole objects, or two polyline point lists,
   * are noise rather than a choice.
   */
  ours?: string;
  theirs?: string;
  reason: string;
}

export interface MergeResult {
  /**
   * The best-effort merge. Always a complete, loadable file: a conflicted object
   * keeps OUR version, so the result is something to open and look at rather
   * than a file with markers in it that no longer parses.
   */
  merged: RcamFile;
  conflicts: MergeConflict[];
  ok: boolean;
}

/** Every collection in the format that is keyed by `id`, in file order. */
const COLLECTIONS = [
  "boards",
  "groups",
  "blockDefinitions",
  "features",
  "layers",
  "entities",
  "constraints",
  "dimensions",
  "variables",
  "bindings",
  "patterns",
  "fingerJoints",
  "operations",
  "tools",
  "fonts",
  "images",
] as const satisfies readonly (keyof RcamFile)[];

/**
 * Single-valued fields, merged by taking whichever side changed. `counter` is
 * handled separately (a monotonic serial, so two branches bumping it are not in
 * conflict), and the collections above are excluded.
 */
const SCALARS = [
  "name",
  "canvas",
  "displayUnit",
  "stockThickness",
  "fitAllowance",
  "material",
  "stockRect",
  "nestSheets",
  "origin",
  "machineKind",
  "endPosition",
  "toolChangePosition",
  "flip",
  "rotary",
  "metadata",
  "cutsView",
  "activeLayerId",
] as const satisfies readonly (keyof RcamFile)[];

/**
 * A key-order-independent rendering of a value, for COMPARISON only.
 *
 * `JSON.stringify` preserves insertion order, so a hand-edited file that wrote
 * `id` before `type` would compare as "changed" against a design nobody
 * touched. Sorting keys makes "did this side change it" a question about
 * content. The original object is what gets written out, never this.
 */
export function canonical(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  const rec = v as Record<string, unknown>;
  const body = Object.keys(rec)
    .sort()
    // An `undefined` value is DROPPED, matching JSON.stringify. The two are the
    // same fact — a field that will not be in the file — and treating them
    // differently made `serializeDoc` output compare as changed against the file
    // it had just been read from: constraints are built with `params: undefined`,
    // a key that survives Object.keys and vanishes on write, so every constraint
    // in a design reported as edited by nobody. Merge only ever sees parsed JSON,
    // where this cannot arise; the diff compares parsed against in-memory, where
    // it always does.
    .filter((k) => rec[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonical(rec[k])}`)
    .join(",");
  return `{${body}}`;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Three-way merge of one value, down to the field.
 *
 * Object granularity is not enough, and the merge lab proved it: two people
 * moving DIFFERENT corners of one rectangle — one edits `p0.x`, the other
 * `p1.y` — changed the same object, so an object-level merge calls that a
 * conflict. Git's plain text merge handles it, because the two coordinates are
 * on different lines. A driver that has to be installed must not lose to the
 * thing it replaces, so this recurses into objects and disagrees only where the
 * two sides actually set the same field to different values.
 *
 * Arrays are treated as single values, deliberately. A polyline's `points` and
 * an operation's `entityIds` are ordered wholes: merging them element by
 * element would splice two different shapes together and call it success. One
 * side changing the list wins; both changing it differently is a conflict.
 */
function mergeValue(
  where: string,
  base: unknown,
  ours: unknown,
  theirs: unknown,
  conflicts: MergeConflict[],
): unknown {
  const b = canonical(base);
  const o = canonical(ours);
  const t = canonical(theirs);
  if (o === t) return ours;
  if (b === o) return theirs;
  if (b === t) return ours;

  if (isPlainObject(ours) && isPlainObject(theirs) && isPlainObject(base)) {
    const out: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(ours), ...Object.keys(theirs)])) {
      const inOurs = key in ours;
      const inTheirs = key in theirs;
      if (inOurs && inTheirs) {
        out[key] = mergeValue(`${where}.${key}`, base[key], ours[key], theirs[key], conflicts);
        continue;
      }
      // A key on one side only: added by that side, or dropped by the other.
      const side = inOurs ? ours : theirs;
      const had = key in base;
      if (!had || canonical(base[key]) === canonical(side[key])) {
        if (!had) out[key] = side[key]; // an addition; a plain drop writes nothing
      } else {
        out[key] = side[key];
        conflicts.push({
          where: `${where}.${key}`,
          reason: "removed on one side and changed on the other — kept the change",
        });
      }
    }
    return out;
  }

  conflicts.push({ where, reason: "changed on both sides, differently — kept ours" });
  return ours;
}

function idOf(o: unknown): string | undefined {
  const id = (o as { id?: unknown } | null)?.id;
  return typeof id === "string" ? id : undefined;
}

/** Index a collection by id, keeping the first of any duplicate. */
export function byId(list: readonly unknown[] | undefined): Map<string, unknown> {
  const m = new Map<string, unknown>();
  for (const o of list ?? []) {
    const id = idOf(o);
    if (id !== undefined && !m.has(id)) m.set(id, o);
  }
  return m;
}

/**
 * Merge one id-keyed collection.
 *
 * Order matters — for `entities` it IS the draw order — so the result follows
 * ours, then appends what only theirs added, in theirs' own order. A new object
 * from the other branch therefore lands on top of the stack, which is what
 * "added most recently" means anyway.
 */
function mergeCollection(
  name: string,
  base: readonly unknown[] | undefined,
  ours: readonly unknown[] | undefined,
  theirs: readonly unknown[] | undefined,
  conflicts: MergeConflict[],
): unknown[] {
  const b = byId(base);
  const o = byId(ours);
  const t = byId(theirs);

  const keep = new Map<string, unknown>();
  for (const id of new Set([...o.keys(), ...t.keys()])) {
    const inBase = b.has(id);
    const bv = inBase ? canonical(b.get(id)) : undefined;
    const ov = o.has(id) ? canonical(o.get(id)) : undefined;
    const tv = t.has(id) ? canonical(t.get(id)) : undefined;

    if (ov !== undefined && tv !== undefined) {
      if (!inBase && ov !== tv) {
        // Two sides minting the SAME id for different objects is the collision
        // globally-unique ids exist to prevent. If it happens, the file predates
        // that change or was hand-authored — either way, never fuse them.
        keep.set(id, o.get(id));
        conflicts.push({
          where: `${name}[${id}]`,
          reason: "added on both sides with the same id but different content — kept ours",
        });
      } else {
        keep.set(id, mergeValue(`${name}[${id}]`, b.get(id), o.get(id), t.get(id), conflicts));
      }
      continue;
    }

    // Present on one side only: either an addition, or the other side's delete.
    const survivor = ov !== undefined ? o.get(id) : t.get(id);
    const survivorValue = ov ?? (tv as string);
    if (!inBase) {
      keep.set(id, survivor); // a plain addition by one side
    } else if (bv === survivorValue) {
      // Unchanged where it survives, deleted on the other side: honour the delete.
    } else {
      keep.set(id, survivor);
      conflicts.push({
        where: `${name}[${id}]`,
        reason: `deleted on one side and changed on the other — kept the changed ${
          ov !== undefined ? "ours" : "theirs"
        }`,
      });
    }
  }

  const out: unknown[] = [];
  const seen = new Set<string>();
  for (const list of [ours, theirs]) {
    for (const obj of list ?? []) {
      const id = idOf(obj);
      if (id === undefined || seen.has(id) || !keep.has(id)) continue;
      seen.add(id);
      out.push(keep.get(id));
    }
  }
  return out;
}

/**
 * Checks that only make sense once both sides are in one document. The file is
 * well-formed either way — these are how a CLEAN merge still produces a broken
 * design, so they are reported the same way as a structural conflict.
 */
/**
 * The collections that OWN entities: each names, in a list, the entities it is
 * made of. A pattern names its generated copies, a group its members, an
 * operation the geometry it cuts.
 */
const OWNERS = [
  { key: "patterns", noun: "pattern", field: "instanceIds" },
  { key: "groups", noun: "group", field: "entityIds" },
  { key: "operations", noun: "toolpath", field: "entityIds" },
] as const;

/** The entity ids one owner names, flattened — `instanceIds` nests one level. */
function ownedIds(owner: unknown, field: string): Set<string> {
  const raw = (owner as Record<string, unknown> | null)?.[field];
  const out = new Set<string>();
  for (const v of Array.isArray(raw) ? raw : []) {
    if (typeof v === "string") out.add(v);
    else if (Array.isArray(v)) for (const x of v) if (typeof x === "string") out.add(x);
  }
  return out;
}

/**
 * Entities a side put INTO a pattern, group or toolpath that the merged file
 * leaves in no owner at all.
 *
 * These lists are merged whole (see mergeValue), so when both sides change one,
 * ours wins and theirs' additions fall out of the owner — while the entities
 * themselves, having unique ids, are kept as plain additions. The result is
 * geometry that is still drawn and no longer belongs to anything:
 *
 * - two people regenerating one pattern keep BOTH sets of instances, and the
 *   losing set becomes loose circles sitting exactly where the pattern is;
 * - a shape added to a toolpath by the other branch stays in the drawing and is
 *   NOT CUT, which is the quiet half of a wrong part;
 * - a shape added to a rigid block comes loose and stops moving with it.
 *
 * The list conflict is reported already, but it says "entityIds changed on both
 * sides" — nothing about the shape now missing from the job. Only ADDITIONS are
 * reported: an entity a side deliberately removed from its group was meant to
 * come loose, and flagging that would train people to ignore this.
 */
function orphanedEntities(
  ours: RcamFile,
  theirs: RcamFile,
  base: RcamFile,
  merged: RcamFile,
): MergeConflict[] {
  const stillPresent = new Set(
    ((merged.entities ?? []) as unknown[]).map(idOf).filter((id): id is string => !!id),
  );

  const ownedNow = new Set<string>();
  for (const { key, field } of OWNERS)
    for (const owner of (merged[key] as unknown[] | undefined) ?? [])
      for (const id of ownedIds(owner, field)) ownedNow.add(id);

  const out: MergeConflict[] = [];
  const reported = new Set<string>();
  for (const { key, noun, field } of OWNERS) {
    const baseOwners = byId(base[key] as unknown[] | undefined);
    for (const side of [ours, theirs]) {
      for (const owner of (side[key] as unknown[] | undefined) ?? []) {
        const ownerId = idOf(owner);
        if (ownerId === undefined) continue;
        const wasOwned = ownedIds(baseOwners.get(ownerId), field);
        for (const id of ownedIds(owner, field)) {
          if (wasOwned.has(id)) continue; // not an addition by this side
          if (ownedNow.has(id) || !stillPresent.has(id) || reported.has(id)) continue;
          reported.add(id);
          out.push({
            where: `entities[${id}]`,
            reason: `added to ${noun} "${ownerId}" on one side and left out of the merged ${noun} — the shape is still in the design but belongs to nothing`,
          });
        }
      }
    }
  }
  return out;
}

function semanticConflicts(merged: RcamFile): MergeConflict[] {
  const out: MergeConflict[] = [];

  // Variables are referenced BY NAME in expressions, so unique ids do not
  // protect them: two branches each adding a variable get different ids, the
  // merge is clean, and the result has two variables called `w` with every
  // formula using it ambiguous. Nothing else in the format is addressed by name.
  const byName = new Map<string, string[]>();
  for (const v of merged.variables ?? []) {
    const name = (v as { name?: unknown }).name;
    const id = idOf(v);
    if (typeof name !== "string" || id === undefined) continue;
    byName.set(name, [...(byName.get(name) ?? []), id]);
  }
  for (const [name, ids] of byName) {
    if (ids.length > 1) {
      out.push({
        where: `variables[${ids.join(", ")}]`,
        reason: `${ids.length} variables are named "${name}" — expressions reference a variable by name, so one of them has to be renamed`,
      });
    }
  }

  for (const key of COLLECTIONS) {
    const ids = new Set<string>();
    for (const o of (merged[key] as unknown[] | undefined) ?? []) {
      const id = idOf(o);
      if (id === undefined) continue;
      if (ids.has(id)) out.push({ where: `${key}[${id}]`, reason: "duplicate id after merge" });
      ids.add(id);
    }
  }
  return out;
}

/**
 * Merge `ours` and `theirs` against their common ancestor `base`.
 *
 * Never throws and never returns half a file: on conflict the result still
 * carries our version of the disputed object, so there is always something to
 * open. `ok` is false when anything needs a person.
 */
export function mergeRcam(base: RcamFile, ours: RcamFile, theirs: RcamFile): MergeResult {
  const conflicts: MergeConflict[] = [];

  // Each field is merged EXACTLY once: `mergeScalar` reports conflicts as a side
  // effect, so calling it again from inside a spread would report the same
  // disagreement twice and make the count wrong.
  const s = {} as Record<(typeof SCALARS)[number], unknown>;
  for (const key of SCALARS) s[key] = mergeValue(key, base[key], ours[key], theirs[key], conflicts);

  const c = {} as Record<(typeof COLLECTIONS)[number], unknown[]>;
  for (const key of COLLECTIONS) {
    c[key] = mergeCollection(
      key,
      base[key] as unknown[] | undefined,
      ours[key] as unknown[] | undefined,
      theirs[key] as unknown[] | undefined,
      conflicts,
    );
  }

  // A serial counter only ever goes up, so two branches advancing it disagree
  // about a number rather than about a fact. Take the higher.
  const counter = Math.max(base.counter ?? 1, ours.counter ?? 1, theirs.counter ?? 1);

  // Built in serializeDoc's key order, under its presence rules, so a merged
  // file is already in the form the app writes — the merge is one more author,
  // and a merge commit that reordered every key would bury the real change.
  // `absent` and `[]` are NOT the same thing: an empty `layers` array once made
  // a document draw half of itself.
  const merged = {
    version: ours.version,
    name: s.name,
    canvas: s.canvas,
    displayUnit: s.displayUnit,
    stockThickness: s.stockThickness,
    ...(s.fitAllowance !== undefined ? { fitAllowance: s.fitAllowance } : {}),
    ...(s.material !== undefined ? { material: s.material } : {}),
    ...(counter !== 1 ? { counter } : {}),
    ...(s.stockRect ? { stockRect: s.stockRect } : {}),
    ...(s.nestSheets ? { nestSheets: s.nestSheets } : {}),
    ...(c.boards.length ? { boards: c.boards } : {}),
    origin: s.origin,
    ...(s.machineKind !== undefined && s.machineKind !== "mill"
      ? { machineKind: s.machineKind }
      : {}),
    ...(s.endPosition ? { endPosition: s.endPosition } : {}),
    ...(s.toolChangePosition ? { toolChangePosition: s.toolChangePosition } : {}),
    ...(s.flip ? { flip: s.flip } : {}),
    ...(s.rotary ? { rotary: s.rotary } : {}),
    ...(s.metadata ? { metadata: s.metadata } : {}),
    ...(s.cutsView ? { cutsView: s.cutsView } : {}),
    groups: c.groups,
    ...(c.blockDefinitions.length ? { blockDefinitions: c.blockDefinitions } : {}),
    ...(c.features.length ? { features: c.features } : {}),
    layers: c.layers,
    activeLayerId: s.activeLayerId,
    entities: c.entities,
    constraints: c.constraints,
    dimensions: c.dimensions,
    variables: c.variables,
    bindings: c.bindings,
    patterns: c.patterns,
    ...(c.fingerJoints.length ? { fingerJoints: c.fingerJoints } : {}),
    operations: c.operations,
    tools: c.tools,
    ...(c.fonts.length ? { fonts: c.fonts } : {}),
    ...(c.images.length ? { images: c.images } : {}),
  } as unknown as RcamFile;

  conflicts.push(...semanticConflicts(merged));
  conflicts.push(...orphanedEntities(ours, theirs, base, merged));
  nameConflicts(conflicts, base, ours, theirs);
  return { merged, conflicts, ok: conflicts.length === 0 };
}

/** `entities[ent-x].p0.y` -> `["entities", "ent-x"]`; null for a bare scalar. */
function addressOf(where: string): [collection: string, id: string] | null {
  const m = /^([A-Za-z]+)\[([^\]]+)\]/.exec(where);
  return m ? [m[1], m[2]] : null;
}

/**
 * Fill in {@link MergeConflict.what} for every conflict.
 *
 * Done in one pass at the end rather than at each `conflicts.push`, because the
 * pushes happen deep inside `mergeValue`, where the field's value is in scope
 * and the object that owns it is not. Looking the id back up here needs no
 * plumbing through six call sites.
 *
 * The object is looked for in OURS first, then theirs, then base: a conflict
 * about something deleted on our side still has to be describable, and the base
 * is the last place it certainly existed.
 */
function nameConflicts(
  conflicts: MergeConflict[],
  base: RcamFile,
  ours: RcamFile,
  theirs: RcamFile,
): void {
  // The display unit of the side being merged INTO: the person reading this
  // report is working in ours, so those are the numbers they recognise.
  const unit: Unit = ours.displayUnit === "in" ? "in" : "mm";
  const indexes = new Map<string, Map<string, unknown>[]>();
  const lookup = (collection: string, id: string): unknown => {
    let idx = indexes.get(collection);
    if (!idx) {
      idx = [ours, theirs, base].map((f) => byId(f[collection as keyof RcamFile] as unknown[]));
      indexes.set(collection, idx);
    }
    for (const m of idx) if (m.has(id)) return m.get(id);
    return undefined;
  };

  for (const c of conflicts) {
    const addr = addressOf(c.where);
    if (addr) {
      const what = describeObject(addr[0], lookup(addr[0], addr[1]), unit);
      if (what) c.what = what;
    } else {
      const label = describeScalar(c.where);
      if (label) c.what = label;
    }
    // Both kinds get their values: a document-level setting is exactly the kind
    // of conflict where the discarded number matters ("theirs said 25 mm of
    // stock"), and an early `continue` here left it off.
    addValues(c, addr, ours, theirs, unit);
  }
}

/** Follow a dotted path into an object; undefined if any step is missing. */
function walkPath(obj: unknown, path: readonly string[]): unknown {
  let cur = obj;
  for (const key of path) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

/**
 * Paths whose numbers are LENGTHS in millimetres, and so must be converted
 * before they are shown next to a unit.
 *
 * Deliberately a short allow-list rather than "every number". `startAngle` and
 * `angle` are numbers on the same entities and are not lengths; printing a
 * radian count as "1.05 mm" would be the units bug this codebase has fixed
 * three times, wearing a new hat. Anything not listed prints as stored, with no
 * unit suffix, which cannot lie.
 */
const LENGTH_LEAVES = new Set(["x", "y", "radius", "widthMM", "heightMM", "sizeMM"]);
const LENGTH_ROOTS = new Set([
  "stockThickness",
  "fitAllowance",
  "canvas",
  "stockRect",
  "endPosition",
  "toolChangePosition",
]);

function isLengthPath(collection: string | null, path: readonly string[]): boolean {
  const leaf = path[path.length - 1];
  if (collection === null) return LENGTH_ROOTS.has(path[0]);
  // Only entity geometry. An operation's `depth` is millimetres too, but the
  // CAM collections carry feeds, powers and percentages on the same objects,
  // and guessing wrong there is worse than printing a bare number.
  return collection === "entities" && LENGTH_LEAVES.has(leaf);
}

/** A conflicting value as a person should read it. */
function showValue(v: unknown, length: boolean, unit: Unit): string | null {
  if (v === undefined) return "(absent)";
  if (v === null) return "none";
  if (typeof v === "number") {
    return length ? `${fromMM(v, unit).toFixed(unit === "in" ? 3 : 2)} ${unit}` : String(v);
  }
  if (typeof v === "string") return JSON.stringify(v);
  if (typeof v === "boolean") return String(v);
  return null; // an object or an array: not a choice a one-line report can put
}

/**
 * Attach the two disagreeing values to a conflict, when there are two simple
 * values to show.
 *
 * Read back out of the two source files by path rather than captured where the
 * conflict is raised: `mergeValue` pushes from six places, and the values are
 * already here in `ours` and `theirs`, addressed by the `where` string the
 * conflict carries.
 */
function addValues(
  c: MergeConflict,
  addr: [collection: string, id: string] | null,
  ours: RcamFile,
  theirs: RcamFile,
  unit: Unit,
): void {
  const rest = addr ? c.where.slice(`${addr[0]}[${addr[1]}]`.length).replace(/^\./, "") : c.where;
  // No field part means the whole object disagreed — there is nothing to line
  // up side by side, and two serialised objects would bury the report.
  if (!rest) return;
  const path = rest.split(".");
  const root = (f: RcamFile): unknown =>
    addr ? byId(f[addr[0] as keyof RcamFile] as unknown[]).get(addr[1]) : f;

  const a = walkPath(root(ours), path);
  const b = walkPath(root(theirs), path);
  if (a === undefined && b === undefined) return;
  const length = isLengthPath(addr ? addr[0] : null, path);
  const shownA = showValue(a, length, unit);
  const shownB = showValue(b, length, unit);
  if (shownA === null || shownB === null) return;
  if (shownA === shownB) return; // nothing to choose between
  c.ours = shownA;
  c.theirs = shownB;
}
