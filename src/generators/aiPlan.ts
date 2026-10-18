/**
 * Refine with AI: the model is shown a drawing and the rules' proposals, and
 * answers with operations drawn from the same three kinds the rules use. Desktop
 * only (the key lives in the main process, see electron/aiKey.ts).
 *
 * The model cannot write G-code, and it cannot invent a shape. Each operation it
 * returns is checked against the drawing (kind, targets that exist, no shape used
 * twice, a sane diameter), then built by the same path as the rules, and dry-run
 * through the G-code writer. An operation the writer would skip is dropped and
 * counted, never kept silently.
 */
import type { AiRequest } from "../../electron/aiRequest";
import { generateGCode } from "../cam/gcode";
import type { CAMOperation } from "../cam/types";
import type { CADDocument } from "../model/document";
import {
  CircleEntity,
  type Entity,
  EllipseEntity,
  PointEntity,
  PolyBezierEntity,
  PolylineEntity,
  RectEntity,
} from "../model/entities";
import { type DrawingSuggestions, coveredIds } from "./drawingSuggest";
import { assignToolNumbers, buildOp, orderInsideOut } from "./suggestOps";

/** More shapes than this is refused, not truncated: a partial drawing would get a partial plan. */
export const PLAN_MAX_SHAPES = 300;
/** A reply with more operations than this is a sign the model went off-script. */
const MAX_OPERATIONS = 60;
const DIAMETER_MIN = 0.5;
const DIAMETER_MAX = 25;
/** The user's note is context, not a prompt: a long one is cut, not sent in full. */
const NOTE_MAX_CHARS = 500;

export type PlanKind = "profile-outside" | "profile-inside" | "drill";
const KINDS = new Set<string>(["profile-outside", "profile-inside", "drill"]);

interface Pt {
  x: number;
  y: number;
}

export interface PlanShape {
  id: string;
  type: string;
  closed: boolean;
  /** Set for a circle: its diameter in mm. */
  circleDiameter?: number;
  bounds: { min: Pt; max: Pt };
  layer?: string;
}

export interface PlanSummary {
  stockThickness: number;
  tools: { name: string; toolType: string; diameter: number }[];
  shapes: PlanShape[];
  rulesProposed: { kind: PlanKind; targets: string[]; toolDiameter: number }[];
  rulesSkipped: { reason: string; entityIds: string[] }[];
}

/** What the model sees, or null when the drawing has more shapes than the cap. */
export function planSummary(doc: CADDocument, suggestions: DrawingSuggestions): PlanSummary | null {
  const covered = coveredIds(doc);
  const candidates = doc.entities.filter(
    (e: Entity) => !e.isConstruction && !(e instanceof PointEntity) && !covered.has(e.id),
  );
  if (candidates.length > PLAN_MAX_SHAPES) return null;

  const layerName = new Map(doc.layers.map((l) => [l.id, l.name] as const));
  const shapes: PlanShape[] = candidates.map((e) => {
    const b = e.bounds();
    const closed =
      e instanceof CircleEntity ||
      e instanceof RectEntity ||
      e instanceof EllipseEntity ||
      (e instanceof PolylineEntity && e.closed) ||
      (e instanceof PolyBezierEntity && e.closed);
    const shape: PlanShape = {
      id: e.id,
      type: e.type,
      closed,
      bounds: { min: { x: b.min.x, y: b.min.y }, max: { x: b.max.x, y: b.max.y } },
    };
    if (e instanceof CircleEntity) shape.circleDiameter = 2 * e.radius;
    const layer = layerName.get(e.layerId);
    if (layer !== undefined) shape.layer = layer;
    return shape;
  });

  return {
    stockThickness: doc.stockThickness,
    tools: doc.tools.map((t) => ({ name: t.name, toolType: t.toolType, diameter: t.diameter })),
    shapes,
    rulesProposed: suggestions.ops.map((op) => ({
      kind: planKindOf(op),
      targets: op.entityIds,
      toolDiameter: op.diameter,
    })),
    rulesSkipped: suggestions.skipped.map((s) => ({ reason: s.reason, entityIds: s.entityIds })),
  };
}

function planKindOf(op: CAMOperation): PlanKind {
  if (op.type === "drill") return "drill";
  return op.side === "inside" ? "profile-inside" : "profile-outside";
}

const PLAN_SYSTEM = `You plan CNC toolpaths for a drawing. You are given the drawing's shapes, each with an id, the tool library, the stock thickness, and the operations a rules engine proposed. Reply with JSON only, no prose, in exactly this form:
{"operations":[{"kind":"profile-outside" | "profile-inside" | "drill","targets":["<shape id>", ...],"toolDiameter":<mm>}]}

Rules:
- "profile-outside" cuts a part free from the sheet. "profile-inside" cuts a hole out of a part. "drill" makes one round hole, at the hole's own diameter.
- Target only ids that appear under "shapes". Each id may appear in at most one operation.
- Use a shape only when it should be cut. Leave out anything that should not be.
- Do not invent shapes or ids. Do not change the stock thickness.
- The rules' proposals are a starting point. Change them only where the drawing or the user's note gives a reason.`;

/** The request the main process forwards: the fixed system prompt, and the drawing and note as data. */
export function planRequest(summary: PlanSummary, note: string): AiRequest {
  return {
    system: PLAN_SYSTEM,
    user: JSON.stringify({ drawing: summary, note: note.trim().slice(0, NOTE_MAX_CHARS) }),
  };
}

export type PlanRejectReason = "kind" | "targets" | "unknown-target" | "reused-target" | "diameter" | "too-many" | "would-skip";

export interface PlanOperation {
  /** Position in the model's reply, so a rejection can name the operation it means. */
  index: number;
  kind: PlanKind;
  targets: string[];
  toolDiameter: number;
}

export interface ParsedPlan {
  operations: PlanOperation[];
  rejected: { index: number; reason: PlanRejectReason }[];
}

type ReadOperation =
  | { ok: true; kind: PlanKind; targets: string[]; toolDiameter: number }
  | { ok: false; reason: PlanRejectReason };

/** One operation from the reply, checked against the drawing's shape ids and the shapes already used. */
function readOperation(raw: unknown, known: Set<string>, used: Set<string>): ReadOperation {
  if (typeof raw !== "object" || raw === null) return { ok: false, reason: "kind" };
  const o = raw as { kind?: unknown; targets?: unknown; toolDiameter?: unknown };
  if (typeof o.kind !== "string" || !KINDS.has(o.kind)) return { ok: false, reason: "kind" };
  if (!Array.isArray(o.targets) || o.targets.length === 0) return { ok: false, reason: "targets" };
  if (!o.targets.every((id): id is string => typeof id === "string")) {
    return { ok: false, reason: "targets" };
  }
  if (!o.targets.every((id) => known.has(id))) return { ok: false, reason: "unknown-target" };
  if (o.targets.some((id) => used.has(id))) return { ok: false, reason: "reused-target" };
  const d = o.toolDiameter;
  if (typeof d !== "number" || !Number.isFinite(d) || d < DIAMETER_MIN || d > DIAMETER_MAX) {
    return { ok: false, reason: "diameter" };
  }
  return { ok: true, kind: o.kind as PlanKind, targets: o.targets, toolDiameter: d };
}

/**
 * Read the model's reply into operations, checking each one against the drawing.
 * Null when the reply is not a plan at all (no JSON object, or no operations list).
 */
export function parsePlanReply(text: string, summary: PlanSummary): ParsedPlan | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let json: unknown;
  try {
    json = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  const list = (json as { operations?: unknown } | null)?.operations;
  if (!Array.isArray(list)) return null;

  const known = new Set(summary.shapes.map((s) => s.id));
  const used = new Set<string>();
  const operations: PlanOperation[] = [];
  const rejected: ParsedPlan["rejected"] = [];

  for (const [index, raw] of list.entries()) {
    if (operations.length >= MAX_OPERATIONS) {
      rejected.push({ index, reason: "too-many" });
      continue;
    }
    const read = readOperation(raw, known, used);
    if (!read.ok) {
      rejected.push({ index, reason: read.reason });
      continue;
    }
    for (const id of read.targets) used.add(id);
    operations.push({
      index,
      kind: read.kind,
      targets: read.targets,
      toolDiameter: read.toolDiameter,
    });
  }

  return { operations, rejected };
}

const KIND_LABEL: Record<PlanKind, string> = {
  "profile-outside": "Outline — Profile (outside)",
  "profile-inside": "Hole — Profile (inside)",
  drill: "Hole — Drill",
};

/**
 * Turn accepted operations into real ones, the same way the rules do: the shared
 * builder, inside-out ordering and tool numbers. Each is dry-run through the
 * G-code writer on its own, and any that the writer would skip is dropped.
 */
export function opsFromPlan(
  doc: CADDocument,
  plan: ParsedPlan,
): { ops: CAMOperation[]; rejected: ParsedPlan["rejected"] } {
  const ops: CAMOperation[] = [];
  const rejected = [...plan.rejected];
  for (const p of plan.operations) {
    const name = `AI · ${KIND_LABEL[p.kind]}`;
    const op = buildOp(doc, { name, kind: p.kind, depth: "through", toolDiameter: p.toolDiameter }, p.targets);
    if (!op) {
      rejected.push({ index: p.index, reason: "would-skip" });
      continue;
    }
    if (/skipped/i.test(generateGCode([op], doc))) {
      rejected.push({ index: p.index, reason: "would-skip" });
      continue;
    }
    ops.push(op);
  }
  orderInsideOut(ops, doc);
  assignToolNumbers(doc, ops);
  rejected.sort((a, b) => a.index - b.index);
  return { ops, rejected };
}
