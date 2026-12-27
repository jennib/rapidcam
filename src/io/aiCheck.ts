/**
 * Structured checking for externally-authored (hand- or AI-written) .rcam
 * text, and a paste-back error report for the AI that wrote it.
 *
 * The pipeline runs the same machinery a real open does — parse, (optionally)
 * schema-validate, load into a scratch CADDocument, solve, dry-run the machine
 * program(s) and Apollo pre-flight lint them — plus reference checks the
 * tolerant loader won't complain about, and reports everything as a flat
 * issue list instead of throwing at the first problem. Used by the AI
 * Assistant paste-import dialog and the headless CLI.
 *
 * Schema validation is injected: the browser lazy-loads ajv + fetches the
 * published schema only when the dialog is used, the CLI compiles it from
 * disk, and tests can pass a stub.
 */

import { isTwoSided } from "../cam/flip";
import { flipLintContext } from "../cam/flipLint";
import { buildLintContext, type LintFix, lintDocumentFast } from "../cam/lint";
import { postPrograms } from "../cam/postPrograms";
import { reliefRasterLengthMM } from "../cam/reliefEstimate";
import { validateExpr } from "../core/expr";
import { validateBlockTree } from "../model/blockTree";
import {
  builtinContext,
  CADDocument,
  entityToSnapshot,
  ORIGIN_ENTITY_ID,
  STOCK_ENTITY_ID,
} from "../model/document";
import { baseAnchorKey, RasterImageEntity } from "../model/entities";
import { varMap } from "../model/variables";
import { solve } from "../solver/solver";
import { applyFile, normalizeRcam, type RcamFile } from "./fileio";

/**
 * How far geometry may move under a solve before it is worth reporting. Well
 * under anything a machine can hold, and well over the ~1e-5 mm a converged
 * least-squares solve still shifts by when run again — a tolerance set at the
 * noise floor would fire on every constrained file, and the fix for that is
 * always to widen it until it means nothing.
 */
const DRIFT_TOLERANCE_MM = 0.01;

/** Every number in the document's geometry, in a fixed order for comparison. */
function geometryNumbers(doc: CADDocument): number[] {
  const out: number[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === "number") out.push(v);
    else if (Array.isArray(v)) for (const x of v) walk(x);
    else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x);
  };
  walk(doc.entities.map((e) => entityToSnapshot(e)));
  return out;
}

function maxDelta(a: number[], b: number[]): number {
  if (a.length !== b.length) return Number.POSITIVE_INFINITY;
  let worst = 0;
  for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(b[i] - a[i]));
  return worst;
}

export interface AiIssue {
  severity: "error" | "warning";
  /** Which check produced it: "json" | "schema" | "load" | "refs" | "blocks" | "solver" | "bounds" | "toolpath" | "lint". */
  check: string;
  message: string;
  /** Which lint finding it is, for a reader that leaves some out. */
  code?: string;
  /**
   * A lint finding's one-click fix, carried through so the box that reviews a file
   * just opened can offer the same button as pre-flight. Its ids are the file's own,
   * which the opened document keeps.
   */
  fix?: LintFix;
}

export interface AiCheckResult {
  /** The parsed file when it got far enough to load, else null. */
  file: RcamFile | null;
  /** The loaded scratch document when the file loaded, else null. */
  doc: CADDocument | null;
  issues: AiIssue[];
  /** True when there are no error-severity issues (warnings allowed). */
  ok: boolean;
}

/** Returns [] when valid, else one entry per violation. */
export type SchemaValidator = (data: unknown) => { path: string; message: string }[];

/**
 * Normalize an ajv error into a path + message, appending the enum options
 * when there are any — "must be equal to one of the allowed values" with the
 * values withheld sent one field-tested AI into a guessing loop.
 */
export function formatSchemaIssue(e: {
  instancePath?: string;
  message?: string;
  params?: Record<string, unknown>;
}): { path: string; message: string } {
  const allowed = e.params?.allowedValues;
  // Every `$defs` is `additionalProperties: false`, so "unknown persisted field"
  // is THE characteristic schema failure in this format — a field added to the
  // app without being added to the schema loads fine and validates false. Ajv's
  // message for it is a bare "must NOT have additional properties", which names
  // the object but not the field, leaving the reader (or the AI handed the
  // fix-it report) to diff by hand. The offender is in `params`; say it.
  const extra = e.params?.additionalProperty;
  const suffix = Array.isArray(allowed)
    ? ` (allowed: ${allowed.map((v) => JSON.stringify(v)).join(", ")})`
    : typeof extra === "string"
      ? `: ${extra}`
      : "";
  return { path: e.instancePath ?? "", message: `${e.message ?? "invalid"}${suffix}` };
}

/**
 * Chat replies usually wrap the file in a ```json fence with prose around it.
 * Accept raw JSON as-is, otherwise take the outermost { … } span.
 */
export function extractJson(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) return trimmed;
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first !== -1 && last > first) return trimmed.slice(first, last + 1);
  return trimmed;
}

function refIssues(file: RcamFile): AiIssue[] {
  const issues: AiIssue[] = [];
  const entityIds = new Set(
    (file.entities as { id?: string }[]).map((e) => e.id).filter((id): id is string => !!id),
  );
  const toolIds = new Set(
    ((file.tools ?? []) as { id?: string }[]).map((t) => t.id).filter(Boolean),
  );
  /**
   * Reserved synthetic entities. Neither is ever serialized into `entities`,
   * but both are legitimate, resolvable reference targets at runtime — the
   * origin point, and the stock rectangle's edges/corners (see
   * STOCK_ENTITY_ID in model/document.ts and stockRefDimension.test.ts).
   * Omitting __stock__ here rejected any file containing a dimension
   * anchored to a stock edge — a fully supported thing to draw — so a design
   * that saved cleanly then failed its own import check on reopen.
   */
  const SYNTHETIC_IDS = new Set<string>([ORIGIN_ENTITY_ID, STOCK_ENTITY_ID]);
  // Rigid blocks are referable as a whole (origin + bbox points), so a dimension
  // anchored to a block's group id is not a dangling reference.
  const blockIds = new Set(
    ((file.groups ?? []) as { id?: string; rigid?: boolean }[])
      .filter((g) => g.rigid === true)
      .map((g) => g.id)
      .filter(Boolean),
  );
  const missing = (id: string) => !SYNTHETIC_IDS.has(id) && !blockIds.has(id) && !entityIds.has(id);

  type PointRef = { entityId?: string };
  const scanPointRefs = (section: string, items: unknown[] | undefined) => {
    for (const item of (items ?? []) as { id?: string; points?: PointRef[] }[]) {
      for (const p of item.points ?? []) {
        if (p.entityId && missing(p.entityId)) {
          issues.push({
            severity: "error",
            check: "refs",
            message: `${section} "${item.id ?? "?"}" references entity "${p.entityId}", which does not exist`,
          });
        }
      }
    }
  };
  scanPointRefs("constraint", file.constraints);
  scanPointRefs("dimension", file.dimensions);

  /**
   * The `entities` array, which constraints and dimensions BOTH carry. Scanned
   * through one function for the reason the two point-ref scans already share
   * one: written out twice, the copies drift, and dimensions went unscanned —
   * a diameter or radius dimension names its target here and nowhere else, so
   * deleting the circle left a dangling reference that no check reported.
   */
  const scanEntityRefs = (section: string, items: unknown[] | undefined) => {
    for (const item of (items ?? []) as { id?: string; entities?: string[] }[]) {
      for (const ref of item.entities ?? []) {
        // A "<polylineId>#<vertexId>" segment reference resolves by the polyline id.
        const id = ref.split("#")[0];
        if (missing(id)) {
          issues.push({
            severity: "error",
            check: "refs",
            message: `${section} "${item.id ?? "?"}" references entity "${ref}", which does not exist`,
          });
        }
      }
    }
  };
  scanEntityRefs("constraint", file.constraints);
  scanEntityRefs("dimension", file.dimensions);

  for (const b of (file.bindings ?? []) as { entityId?: string; scalarKey?: string }[]) {
    if (b.entityId && missing(b.entityId)) {
      issues.push({
        severity: "error",
        check: "refs",
        message: `binding on "${b.entityId}.${b.scalarKey ?? "?"}" references an entity that does not exist`,
      });
    }
  }

  for (const op of (file.operations ?? []) as {
    id?: string;
    name?: string;
    entityIds?: string[];
    toolId?: string;
  }[]) {
    for (const id of op.entityIds ?? []) {
      if (missing(id)) {
        issues.push({
          severity: "error",
          check: "refs",
          message: `operation "${op.name ?? op.id ?? "?"}" targets entity "${id}", which does not exist`,
        });
      }
    }
    if (op.toolId && !toolIds.has(op.toolId)) {
      issues.push({
        severity: "warning",
        check: "refs",
        message: `operation "${op.name ?? op.id ?? "?"}" has toolId "${op.toolId}" that is not in the file's tools array — its inline tool fields will be used instead`,
      });
    }
  }

  // Two driving dimensions measuring the same thing are redundant; three with
  // differing values cannot all hold. The solver reports only that it failed,
  // so the duplicates have to be named here or they are near-impossible to
  // find by eye in a long dimension list.
  const bySubject = new Map<string, string[]>();
  for (const d of (file.dimensions ?? []) as {
    id?: string;
    type?: string;
    driving?: boolean;
    entities?: string[];
    points?: { entityId?: string; key?: string }[];
  }[]) {
    if (d.driving === false) continue;
    const ents = [...(d.entities ?? [])].sort().join(",");
    const pts = (d.points ?? [])
      .map((p) => `${p.entityId}:${baseAnchorKey(p.key ?? "")}`)
      .sort()
      .join(",");
    const k = `${d.type}|${ents}|${pts}`;
    bySubject.set(k, [...(bySubject.get(k) ?? []), d.id ?? "?"]);
  }
  for (const ids of bySubject.values()) {
    if (ids.length > 1) {
      issues.push({
        severity: "warning",
        check: "refs",
        message: `${ids.length} driving dimensions measure the same thing (${ids.join(", ")}) — only one can drive it, and further dimensions on that measurement will fail to solve`,
      });
    }
  }

  const imageIds = new Set(((file.images ?? []) as { id?: string }[]).map((i) => i.id));
  for (const e of file.entities as { type?: string; id?: string; imageId?: string }[]) {
    if (e.type === "image" && e.imageId && !imageIds.has(e.imageId)) {
      issues.push({
        severity: "warning",
        check: "refs",
        message: `image entity "${e.id ?? "?"}" references imageId "${e.imageId}" with no matching entry in the images array — its pixels only resolve if already loaded in this session`,
      });
    }
  }

  return issues;
}

/**
 * Formulas that name something the document cannot resolve.
 *
 * A dimension driven by `pcd / 2` where no `pcd` exists does not fail loudly:
 * `evaluateAll` calls `evalExpr`, gets null back, and leaves the dimension at
 * whatever value it last held. The design still opens, still cuts, and is no
 * longer parametric — editing the variable it was supposed to follow does
 * nothing. Silence is the whole problem.
 *
 * Renaming a variable IN THE APP rewrites its users (see `renameVariable`), so
 * this is not about that. It is about a file that ARRIVES holding a broken
 * reference: hand-authored, written by an assistant, or merged — one branch
 * renames a variable and updates its own formulas while the other adds a new
 * formula using the old name, and neither side is wrong on its own.
 *
 * The map is built by `varMap` with `builtinContext`, the same pair the
 * evaluator uses, because a checker with its own idea of which names exist
 * reports `stock` as undefined and is worse than no check at all.
 */
function exprIssues(doc: CADDocument): AiIssue[] {
  const issues: AiIssue[] = [];
  const vars = varMap(doc.variables, builtinContext(doc));

  const check = (what: string, expr: string | undefined) => {
    if (!expr || expr.trim() === "") return;
    const err = validateExpr(expr, vars);
    if (err) {
      issues.push({
        severity: "error",
        check: "refs",
        message: `${what} formula "${expr}" cannot be resolved: ${err.toLowerCase()} — the value is left at whatever it last held, so the design stops following it`,
      });
    }
  };

  // `variables[].expr` is deliberately NOT checked here: it has a different,
  // unit-aware grammar ("50mm", "1/2in") that this parser rejects, and
  // `evaluateVariables` owns it. Everything below is a plain expression
  // evaluated with `evalExpr`, so this parser is the right one to ask.
  for (const d of doc.dimensions) check(`dimension "${d.id}"`, d.expr);
  for (const b of doc.bindings) check(`binding on "${b.entityId}.${b.scalarKey}"`, b.expr);
  for (const op of doc.operations) {
    for (const [key, expr] of Object.entries(op.paramExprs ?? {})) {
      check(`operation "${op.id}" ${key}`, expr);
    }
  }
  for (const f of doc.features) {
    for (const [key, expr] of Object.entries(f.paramExprs ?? {})) {
      check(`feature "${f.id}" ${key}`, expr);
    }
  }
  return issues;
}

function boundsIssues(doc: CADDocument): AiIssue[] {
  const eps = 1e-6;
  const outside: string[] = [];
  for (const e of doc.entities) {
    if (e.id === ORIGIN_ENTITY_ID) continue;
    const b = e.bounds();
    if (!Number.isFinite(b.min.x) || !Number.isFinite(b.max.x)) continue;
    if (
      b.min.x < -eps ||
      b.min.y < -eps ||
      b.max.x > doc.canvas.width + eps ||
      b.max.y > doc.canvas.height + eps
    ) {
      outside.push(e.id);
    }
  }
  if (!outside.length) return [];
  return [
    {
      severity: "warning",
      check: "bounds",
      message: `${outside.length} entit${outside.length === 1 ? "y extends" : "ies extend"} outside the ${doc.canvas.width}×${doc.canvas.height} mm sheet: ${outside.slice(0, 8).join(", ")}${outside.length > 8 ? ", …" : ""}`,
    },
  ];
}

/**
 * Dry-run the real machine program(s) — routed by machine kind exactly as the
 * export button routes (mill / laser / rotary wrap / double-sided flip) — and
 * surface two kinds of findings:
 *
 * - every `; NOTE:` skip the generators emit (check "toolpath") — the field
 *   test showed a file can pass every structural check while its main
 *   operation silently produces zero cutting moves (e.g. geometry the profile
 *   chainer couldn't close);
 * - every Apollo pre-flight lint finding over each generated program (check
 *   "lint") — out-of-bounds toolpaths, over-deep cuts, fast plunges, missing
 *   tool-change pauses. These are ALWAYS reported as warnings (prefixed with
 *   the lint's own severity) so a machinability advisory never blocks an
 *   import the app itself would allow to export.
 *
 * A relief is dry-run only when it is affordable. Generation cost tracks the
 * raster length the op plans, which `reliefRasterLengthMM` predicts analytically
 * without emitting anything — measured on the bundled medallion: 120m of raster
 * posts in 0.3s, 220m in 0.8s, 420m in 4s, 620m in 11.5s. Past the budget the
 * checks are SKIPPED AND SAID TO BE, because the failure this whole function
 * exists to prevent is a file that passes every check while cutting nothing, and
 * silently returning "no issues" for the one op type we did not look at is that
 * same failure wearing a clean shirt.
 *
 * A laser raster has no such predictor, so it keeps the old behaviour — skipped,
 * and now reported as skipped.
 */
/**
 * The affordable half of pre-flight as issues: document checks that need
 * neither the posted program nor the in-process stock model.
 *
 * `lintDocumentFast`, not `lintDocument` — the latter measures stock floors,
 * which rasterizes the height field and on a fine relief takes MINUTES. Running
 * it here would have re-imposed the exact cost the budget exists to avoid, on
 * exactly the files the budget protects.
 */
function docOnlyIssues(doc: CADDocument): AiIssue[] {
  try {
    const sides = isTwoSided(doc)
      ? [flipLintContext(doc, "a"), flipLintContext(doc, "b")]
      : [buildLintContext(doc)];
    const found = new Map(sides.flatMap(lintDocumentFast).map((f) => [f.message, f]));
    return [...found.values()].map((f) => ({
      severity: "warning" as const,
      check: "lint" as const,
      message: `${f.severity}: ${f.message}`,
      code: f.code,
      ...(f.fix ? { fix: f.fix } : {}),
    }));
  } catch (e) {
    // This now runs on every file, including the ones too costly to post. It
    // must not be the thing that takes validation down with it.
    return [
      {
        severity: "warning",
        check: "toolpath",
        message: `document checks could not run: ${(e as Error).message}`,
      },
    ];
  }
}

/**
 * Raster length a file may plan before its dry-run is judged too slow to run
 * inside an import check — about a second of generation. See the note above
 * for the measurements this comes from.
 */
const RELIEF_DRY_RUN_BUDGET_MM = 250_000;

function toolpathIssues(doc: CADDocument): AiIssue[] {
  if (doc.operations.length === 0) return [];
  const imageIds = new Set(
    doc.entities.filter((e) => e instanceof RasterImageEntity).map((e) => e.id),
  );
  const imageOps = doc.operations.filter((op) => op.entityIds.some((id) => imageIds.has(id)));
  if (imageOps.length > 0) {
    let planned = 0;
    for (const op of imageOps) {
      const len = reliefRasterLengthMM(op, doc);
      // null = not a mill relief (a laser raster), so there is nothing cheap to
      // predict from. Treat it as unaffordable rather than guessing.
      if (len === null) {
        planned = Number.POSITIVE_INFINITY;
        break;
      }
      planned += len;
    }
    if (planned > RELIEF_DRY_RUN_BUDGET_MM) {
      // Not "no issues": the document half of pre-flight is affordable for any
      // file, so it still runs. Only the checks that need the emitted program
      // are given up, and the giving up is reported.
      return [
        {
          severity: "warning",
          check: "toolpath",
          message: Number.isFinite(planned)
            ? `the program was not dry-run: this file plans ${Math.round(planned / 1000)}m of raster scanning. Document checks below still ran; export in the app for the rest`
            : "the program was not dry-run: a raster image operation is too costly to post here. Document checks below still ran; export in the app for the rest",
        },
        ...docOnlyIssues(doc),
      ];
    }
  }
  try {
    const { programs } = postPrograms(doc, "check");
    const notes = new Set<string>();
    const lintKeys = new Set<string>();
    const lintIssues: AiIssue[] = [];
    for (const p of programs) {
      for (const line of p.gcode.split("\n")) {
        if (line.startsWith("; NOTE:")) notes.add(line.slice("; NOTE:".length).trim());
      }
      for (const f of p.lint) {
        const key = `${f.code}|${f.message}`;
        if (lintKeys.has(key)) continue;
        lintKeys.add(key);
        lintIssues.push({
          severity: "warning",
          check: "lint",
          message: `${f.severity}: ${f.message}`,
          code: f.code,
          ...(f.fix ? { fix: f.fix } : {}),
        });
      }
    }
    return [
      ...[...notes].map((n) => ({
        severity: "warning" as const,
        check: "toolpath",
        message: `the G-code generator skipped work: ${n}`,
      })),
      ...lintIssues,
    ];
  } catch (e) {
    // The document checks do not depend on the program, and one of them is
    // often WHY generation failed — so report them alongside rather than
    // handing back only "it failed".
    return [
      {
        severity: "error",
        check: "toolpath",
        message: `G-code generation failed: ${(e as Error).message}`,
      },
      ...docOnlyIssues(doc),
    ];
  }
}

/**
 * Run the full checking pipeline on raw .rcam text. Never throws; every
 * failure becomes an issue. Schema errors stop the pipeline (a file that
 * violates the schema isn't worth solver diagnostics), load errors likewise.
 */
export function checkRcamText(text: string, validateSchema?: SchemaValidator): AiCheckResult {
  const issues: AiIssue[] = [];
  const fail = (): AiCheckResult => ({ file: null, doc: null, issues, ok: false });

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    issues.push({
      severity: "error",
      check: "json",
      message: `not valid JSON: ${(e as Error).message}`,
    });
    return fail();
  }

  let file: RcamFile;
  try {
    file = normalizeRcam(raw);
  } catch (e) {
    issues.push({ severity: "error", check: "load", message: (e as Error).message });
    return fail();
  }

  if (validateSchema) {
    for (const err of validateSchema(file)) {
      issues.push({
        severity: "error",
        check: "schema",
        message: `${err.path || "<root>"}: ${err.message}`,
      });
    }
    if (issues.length) return fail();
  }

  const doc = new CADDocument({ width: 100, height: 100 }); // applyFile overwrites the canvas
  try {
    applyFile(doc, file);
  } catch (e) {
    issues.push({
      severity: "error",
      check: "load",
      message: `RapidCAM could not load the file: ${(e as Error).message}`,
    });
    return { file, doc: null, issues, ok: false };
  }

  issues.push(...refIssues(file));

  // Block-tree invariants — disjoint membership, a real forest, and no
  // definition containing itself. NONE of these is expressible in JSON Schema
  // ("entityIds are disjoint across groups" has no schema form), so a file with
  // a block inside a block validated cleanly, loaded, and then solved with three
  // phantom degrees of freedom per nesting. This surface is exactly where such a
  // file comes from: an assistant asked for a nested block will write one.
  for (const message of validateBlockTree(doc)) {
    issues.push({ severity: "error", check: "blocks", message });
  }

  try {
    const before = geometryNumbers(doc);
    const res = solve(doc);
    // Converging is not the same as being SOLVED. A file whose stored geometry
    // sits away from where its own driving dimensions put it converges fine —
    // the solver simply moves it on the way — so the check that only asked
    // "did it converge" reported OK on a design that visibly jumps the moment
    // you open it and touch anything. What you saved is then not what you cut.
    const moved = maxDelta(before, geometryNumbers(doc));
    if (res.hasConstraints && res.converged && moved > DRIFT_TOLERANCE_MM) {
      issues.push({
        severity: "warning",
        check: "solver",
        message: `the stored geometry does not satisfy the file's own constraints: solving moves it by up to ${moved.toFixed(3)} mm — open the design, let it solve, and save it back, or the drawing and the toolpath will disagree`,
      });
    }
    if (res.hasConstraints && !res.converged) {
      issues.push({
        severity: "error",
        check: "solver",
        message: `the constraint system did not converge (residual ${res.residualNorm.toExponential(2)} mm over ${res.equations} equations) — the constraints are contradictory or the starting geometry is too far from a solution`,
      });
    }
  } catch (e) {
    issues.push({
      severity: "error",
      check: "solver",
      message: `the constraint solver failed: ${(e as Error).message}`,
    });
  }

  issues.push(...exprIssues(doc));
  issues.push(...boundsIssues(doc));
  issues.push(...toolpathIssues(doc));

  return { file, doc, issues, ok: !issues.some((i) => i.severity === "error") };
}

/**
 * Format a check result as a markdown report the user pastes back to the AI
 * that authored the file. Written to the AI, not the user — it restates the
 * output contract so the fix comes back in one importable piece.
 */
export function buildErrorReport(result: AiCheckResult, name = "pasted file"): string {
  // ajv with allErrors reports every failed branch of a oneOf, so one bad
  // entity can produce dozens of near-duplicate lines. Dedupe and cap; an AI
  // fixes files better from a short precise list than an avalanche.
  const MAX_ERRORS = 25;
  const dedup = [...new Map(result.issues.map((i) => [`${i.check}|${i.message}`, i])).values()];
  const allErrors = dedup.filter((i) => i.severity === "error");
  const errors = allErrors.slice(0, MAX_ERRORS);
  const warnings = dedup.filter((i) => i.severity === "warning");
  const lines: string[] = [];
  lines.push(`# RapidCAM import report — ${name}`);
  lines.push("");
  lines.push(
    allErrors.length
      ? `The .rcam file failed ${allErrors.length} check${allErrors.length === 1 ? "" : "s"} in RapidCAM. Fix every issue below and reply with the complete corrected file as a single JSON code block.`
      : "The .rcam file imported, with warnings worth reviewing.",
  );
  if (errors.length) {
    lines.push("", "## Errors");
    for (const i of errors) lines.push(`- [${i.check}] ${i.message}`);
    if (allErrors.length > errors.length) {
      lines.push(`- …and ${allErrors.length - errors.length} more`);
    }
  }
  if (warnings.length) {
    lines.push("", "## Warnings");
    for (const i of warnings) lines.push(`- [${i.check}] ${i.message}`);
  }
  lines.push(
    "",
    "Reference: format guide https://rcamhub.com/docs/rcam-format-v3.md — schema https://rcamhub.com/schema/rcam-v3.schema.json",
  );
  return lines.join("\n");
}
