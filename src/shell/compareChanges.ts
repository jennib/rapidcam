/**
 * Turning a diff into rows a person can read.
 *
 * The canvas answers "where did something change". It cannot answer "by how
 * much" — a whole array nudged 0.2 mm is forty amber circles and an honest,
 * useless picture. That is what these rows are for.
 *
 * Every row names the entity with `describeEntity`, the same function the design
 * tree uses, so a circle is called the same thing in both places and there is
 * only one table of entity names to keep right.
 */

import { formatLengthWithUnit } from "../core/units";
import type { Unit } from "../core/units";
import type { ObjectDiff, RcamDiff } from "../io/rcamDiff";
import type { Bounds, Entity, EntityId } from "../model/entities";
import { describeEntity } from "../ui/designTree";
import type { DiffClass } from "../io/rcamDiff";

/** One line in the change list. Several identical changes collapse into one row. */
export interface ChangeRow {
  cls: DiffClass;
  /** What changed: "Circle ⌀8.00 mm". Empty for a document-level change. */
  label: string;
  /** How it changed: "moved 0.20 mm", "⌀8.00 mm → ⌀12.00 mm", "added". */
  detail: string;
  /** Entities this row covers — more than one when identical changes collapsed. */
  ids: EntityId[];
  /** Where to look. Null for a change with no geometry (a toolpath, the stock). */
  bounds: Bounds | null;
  /** True for the `other` (non-drawable) changes, which are listed apart. */
  offCanvas: boolean;
}

/** Union of several bounds, or null if there are none. */
export function unionBounds(list: readonly Bounds[]): Bounds | null {
  if (list.length === 0) return null;
  const out = {
    min: { x: Infinity, y: Infinity },
    max: { x: -Infinity, y: -Infinity },
  };
  for (const b of list) {
    out.min.x = Math.min(out.min.x, b.min.x);
    out.min.y = Math.min(out.min.y, b.min.y);
    out.max.x = Math.max(out.max.x, b.max.x);
    out.max.y = Math.max(out.max.y, b.max.y);
  }
  return out;
}

function centre(b: Bounds): { x: number; y: number } {
  return { x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2 };
}

/**
 * Below this a move is not worth printing — the same floor the diff itself uses
 * to decide a change happened at all, so the list can never say "moved 0.00 mm".
 */
const REPORTABLE_MM = 1e-4;

/**
 * How one changed entity changed, in words.
 *
 * Deliberately not a per-type rule table. `describeEntity` already renders a
 * circle's diameter and a rectangle's size, so comparing its output before and
 * after states a resize in the vocabulary the rest of the app uses — and gains
 * new entity types for free the moment that function learns them. Displacement
 * is measured separately because a shape that moved reads identically before and
 * after.
 */
export function describeChange(before: Entity, after: Entity, unit: Unit): string {
  const moved = (() => {
    const a = centre(before.bounds());
    const b = centre(after.bounds());
    return Math.hypot(b.x - a.x, b.y - a.y);
  })();
  const from = describeEntity(before, unit);
  const to = describeEntity(after, unit);

  const parts: string[] = [];
  if (moved >= REPORTABLE_MM) parts.push(`moved ${formatLengthWithUnit(moved, unit)}`);
  if (from !== to) parts.push(withoutSharedPrefix(from, to));
  return parts.join(" · ");
}

/**
 * "Circle ⌀8.00 mm → Circle ⌀12.00 mm" said next to a row already labelled
 * "Circle" names the type three times and buries the two numbers that matter.
 * Drop the words the two sides open with — on word boundaries, so a shared
 * "Circle ⌀1" never splits a number in half — and what is left is the change.
 * A change of TYPE shares no prefix and is printed whole.
 */
function withoutSharedPrefix(from: string, to: string): string {
  const a = from.split(" ");
  const b = to.split(" ");
  let i = 0;
  while (i < a.length - 1 && i < b.length - 1 && a[i] === b[i]) i++;
  return `${a.slice(i).join(" ")} → ${b.slice(i).join(" ")}`;
}

/**
 * A fallback for a change with nothing visible to say about it — a shape moved
 * to another layer, a flag flipped. The field paths are jargon, but naming the
 * field is honest where "changed" alone would leave someone hunting.
 */
function describeFields(d: ObjectDiff): string {
  const f = (d.fields ?? []).filter((x) => x !== ".");
  return f.length ? `changed: ${f.join(", ")}` : "changed";
}

/** Friendly names for the collections that have no geometry to point at. */
const COLLECTION_NOUN: Record<string, string> = {
  operations: "Toolpath",
  tools: "Tool",
  dimensions: "Dimension",
  constraints: "Constraint",
  layers: "Layer",
  variables: "Variable",
  bindings: "Binding",
  patterns: "Pattern",
  groups: "Group",
  blockDefinitions: "Block",
  features: "Feature",
  document: "Document",
};

/** A readable name for one non-geometry object, preferring whatever it calls itself. */
function offCanvasLabel(d: ObjectDiff & { collection: string }): string {
  const noun = COLLECTION_NOUN[d.collection] ?? d.collection;
  const named = (d.after ?? d.before ?? {}) as { name?: unknown; type?: unknown };
  if (d.collection === "document") return `${noun} ${d.id}`;
  if (typeof named.name === "string" && named.name.trim()) return `${noun} "${named.name}"`;
  if (typeof named.type === "string") return `${noun} (${named.type})`;
  return noun;
}

/** One value of a document-level scalar, short enough for a row. */
function scalarText(v: unknown, unit: Unit, key: string): string {
  if (typeof v === "number") {
    // Lengths are stored in mm; a raw number next to a display unit would print
    // millimetres wearing an inch label.
    return LENGTH_SCALARS.has(key) ? formatLengthWithUnit(v, unit) : String(v);
  }
  if (v === null || v === undefined) return "none";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/** Document scalars stored in mm, so they need converting before display. */
const LENGTH_SCALARS = new Set(["stockThickness"]);

/**
 * Build the change list.
 *
 * Identical changes collapse into one row with a count: a regenerated array
 * gives forty rows saying exactly the same sentence, which is no more readable
 * than the forty amber circles it was meant to explain.
 */
export function buildChangeRows(
  diff: RcamDiff,
  beforeById: ReadonlyMap<EntityId, Entity>,
  afterById: ReadonlyMap<EntityId, Entity>,
  unit: Unit,
): ChangeRow[] {
  const rows: ChangeRow[] = [];

  for (const d of diff.entities) {
    const before = beforeById.get(d.id);
    const after = afterById.get(d.id);
    const shown = after ?? before;
    if (!shown) continue; // a diff entry with no geometry either side: nothing to list

    let detail: string;
    if (d.cls === "added") detail = "added";
    else if (d.cls === "removed") detail = "removed";
    else detail = (before && after && describeChange(before, after, unit)) || describeFields(d);

    rows.push({
      cls: d.cls,
      label: describeEntity(shown, unit),
      detail,
      ids: [d.id],
      bounds: unionBounds([before?.bounds(), after?.bounds()].filter((b): b is Bounds => !!b)),
      offCanvas: false,
    });
  }

  for (const d of diff.other) {
    let detail = d.cls === "changed" ? describeFields(d) : d.cls;
    if (d.collection === "document" && d.cls === "changed") {
      const from = scalarText(d.before?.value, unit, d.id);
      const to = scalarText(d.after?.value, unit, d.id);
      detail = from === to ? "changed" : `${from} → ${to}`;
    }
    rows.push({
      cls: d.cls,
      label: offCanvasLabel(d),
      detail,
      ids: [],
      bounds: null,
      offCanvas: true,
    });
  }

  return collapse(rows);
}

/** Merge rows that say exactly the same thing, keeping every id they cover. */
function collapse(rows: readonly ChangeRow[]): ChangeRow[] {
  const out: ChangeRow[] = [];
  const seen = new Map<string, ChangeRow>();
  for (const r of rows) {
    // NUL-separated, written as an escape: a space would let a label of
    // "Circle A" with detail "B" collide with "Circle" / "A B". A raw NUL
    // byte in the source makes the file binary to grep, file and diff.
    const key = [r.offCanvas, r.cls, r.label, r.detail].join("\u0000");
    const hit = seen.get(key);
    if (!hit) {
      const copy = { ...r, ids: [...r.ids] };
      seen.set(key, copy);
      out.push(copy);
      continue;
    }
    hit.ids.push(...r.ids);
    hit.bounds = unionBounds([hit.bounds, r.bounds].filter((b): b is Bounds => !!b));
  }
  return out;
}
