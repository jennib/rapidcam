/**
 * Naming the thing a merge conflict is about.
 *
 * `mergeRcam` addresses conflicts by id — `entities[ent-mfk3-a7b2].p0.x` — which
 * is exact, stable, and the seam anything programmatic should use. It is also
 * unfindable by a person: nobody can look at a canvas and pick out
 * `ent-mfk3-a7b2`. So every conflict also carries a sentence saying WHICH SHAPE,
 * and roughly where it is, which is all you need to go and look at it.
 *
 * Two constraints shape this file:
 *
 * 1. It works on PERSISTED JSON, not on `Entity` instances. The merge driver
 *    never builds a document — that is the dependency weight it exists to avoid
 *    — so `describeEntity` in ../ui/designTree, which needs real entities with
 *    `bounds()` and computed getters, cannot be reused. This is deliberately a
 *    second description of the same nine types, and `rcamObjectNames.test.ts`
 *    drives the list off the SCHEMA so a tenth type cannot be added without
 *    teaching this too.
 * 2. It must stay dependency-free. `../core/units` is imported for the mm
 *    conversion and has no imports of its own; nothing heavier belongs here.
 */

import { fromMM, type Unit } from "../core/units";

/** Persisted point shape, as every entity stores one. */
interface P {
  x?: unknown;
  y?: unknown;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** A length in the file's own display unit — reporting raw mm to someone
 *  working in inches is the units bug this codebase has fixed three times. */
function len(mm: unknown, unit: Unit): string {
  const v = num(mm);
  if (v === null) return "?";
  return `${fromMM(v, unit).toFixed(unit === "in" ? 3 : 2)} ${unit}`;
}

/** A bare coordinate pair, no unit suffix — the suffix goes on the whole pair. */
function at(p: unknown, unit: Unit): string {
  const o = (p ?? {}) as P;
  const x = num(o.x);
  const y = num(o.y);
  if (x === null || y === null) return "";
  const d = unit === "in" ? 3 : 1;
  return ` at (${fromMM(x, unit).toFixed(d)}, ${fromMM(y, unit).toFixed(d)}) ${unit}`;
}

/** The user's own name for an object, quoted, when they gave it one. */
function given(o: Record<string, unknown>): string {
  const n = o.name;
  return typeof n === "string" && n.trim() ? ` "${n.trim()}"` : "";
}

/**
 * Describe one persisted entity: what it is, how big, and where.
 *
 * Every branch names a SIZE as well as a position. A conflict report that said
 * only "Circle at (120, 45)" is no help in a design with a bolt circle in it —
 * the diameter is what tells two otherwise identical holes apart.
 */
function describeEntityJson(o: Record<string, unknown>, unit: Unit): string | null {
  const name = given(o);
  switch (o.type) {
    case "point":
      return `Point${name}${at(o.pos, unit)}`;
    case "line": {
      const a = (o.a ?? {}) as P;
      const b = (o.b ?? {}) as P;
      const ax = num(a.x);
      const ay = num(a.y);
      const bx = num(b.x);
      const by = num(b.y);
      const length =
        ax !== null && ay !== null && bx !== null && by !== null
          ? ` ${len(Math.hypot(bx - ax, by - ay), unit)}`
          : "";
      return `Line${name}${length}${at(o.a, unit)}`;
    }
    case "circle":
      return `Circle${name} ⌀${len(num(o.radius) === null ? null : (o.radius as number) * 2, unit)}${at(o.center, unit)}`;
    case "ellipse": {
      // Diameters, matching the Circle line above and the design tree — the
      // stored fields are semi-axes, so both are doubled here.
      const d = (v: unknown) => len(num(v) === null ? null : (v as number) * 2, unit);
      return `Ellipse${name} ${d(o.rx)} × ${d(o.ry)}${at(o.center, unit)}`;
    }
    case "arc":
      return `Arc${name} R${len(o.radius, unit)}${at(o.center, unit)}`;
    case "rectangle": {
      const p0 = (o.p0 ?? {}) as P;
      const p1 = (o.p1 ?? {}) as P;
      const w =
        num(p0.x) !== null && num(p1.x) !== null
          ? Math.abs((p1.x as number) - (p0.x as number))
          : null;
      const h =
        num(p0.y) !== null && num(p1.y) !== null
          ? Math.abs((p1.y as number) - (p0.y as number))
          : null;
      const size = w !== null && h !== null ? ` ${len(w, unit)} × ${len(h, unit)}` : "";
      return `Rectangle${name}${size}${at(o.p0, unit)}`;
    }
    case "polyline": {
      const pts = Array.isArray(o.points) ? o.points : [];
      const poly = (o.polygon ?? null) as { sides?: unknown } | null;
      const sides = num(poly?.sides);
      const what =
        sides !== null
          ? `Polygon${name} (${sides} sides)`
          : `${o.closed ? "Closed" : "Open"} polyline${name} (${pts.length} points)`;
      return `${what}${at(pts[0], unit)}`;
    }
    case "bezier":
      return `Bezier curve${name}${at(o.p0, unit)}`;
    case "polybezier": {
      const nodes = Array.isArray(o.nodes) ? o.nodes : [];
      // Segments, not nodes — a closed chain has one more segment than nodes,
      // and the segment count is what the shape actually has.
      const segs = nodes.length < 2 ? 0 : o.closed === true ? nodes.length : nodes.length - 1;
      const what = o.closed === true ? "Closed curve" : "Curve";
      const first = (nodes[0] ?? {}) as { pos?: unknown };
      return `${what}${name} (${segs} segment${segs === 1 ? "" : "s"})${at(first.pos, unit)}`;
    }
    case "text": {
      const t = typeof o.text === "string" ? o.text : "";
      const shown = t.length > 18 ? `${t.slice(0, 18)}…` : t;
      return `Text "${shown}"${at(o.position, unit)}`;
    }
    case "image":
      return `Image${name} ${len(o.widthMM, unit)} × ${len(o.heightMM, unit)}${at(o.position, unit)}`;
    default:
      return null;
  }
}

/** What each non-entity collection calls one of its members. */
const NOUN: Record<string, string> = {
  boards: "Board",
  groups: "Group",
  blockDefinitions: "Block",
  features: "Feature",
  layers: "Layer",
  constraints: "Constraint",
  dimensions: "Dimension",
  variables: "Variable",
  bindings: "Binding",
  patterns: "Pattern",
  fingerJoints: "Finger joint",
  operations: "Toolpath",
  tools: "Tool",
  fonts: "Font",
  images: "Image data",
};

/**
 * A human description of one object from a `.rcam` collection.
 *
 * Returns null when there is nothing better to say than the id the caller
 * already has — a caller must not print an empty parenthetical.
 */
export function describeObject(collection: string, obj: unknown, unit: Unit): string | null {
  if (obj === null || typeof obj !== "object") return null;
  const o = obj as Record<string, unknown>;
  if (collection === "entities") return describeEntityJson(o, unit);

  const noun = NOUN[collection];
  if (!noun) return null;
  const name = given(o);
  if (name) return `${noun}${name}`;
  // No name of its own: its type is the next most useful thing, and a
  // constraint or a toolpath always has one.
  const t = o.type;
  return typeof t === "string" ? `${noun} (${t})` : noun;
}

/**
 * Plain-English names for the single-valued document fields, so a conflict on
 * one reads as a setting rather than as a variable name.
 */
const SCALAR_LABEL: Record<string, string> = {
  name: "Document name",
  canvas: "Work area size",
  displayUnit: "Display units",
  stockThickness: "Stock thickness",
  fitAllowance: "Joint fit allowance",
  material: "Material",
  stockRect: "Stock position",
  nestSheets: "Sheets",
  origin: "Origin corner",
  machineKind: "Machine kind",
  endPosition: "End position",
  toolChangePosition: "Tool change position",
  flip: "Double-sided setup",
  rotary: "Rotary setup",
  metadata: "Job metadata",
  cutsView: "Show cuts slider",
  activeLayerId: "Active layer",
  counter: "Serial counter",
};

/** The label for a document-level field, or null if it is not one. */
export function describeScalar(field: string): string | null {
  return SCALAR_LABEL[field.split(".")[0]] ?? null;
}
