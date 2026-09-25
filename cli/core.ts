/**
 * Headless core for the RapidCAM CLI and MCP server: validate and post .rcam
 * files in Node, reusing the exact browser pipeline (parse → load → solve →
 * generate → Apollo lint). Nothing here touches the DOM.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020";
import type { GCodeOptions } from "../src/cam/gcode";
import { type PostResult, postPrograms } from "../src/cam/postPrograms";
import { BUNDLED, registerEmbeddedFont } from "../src/core/fontManager";
import {
  type AiCheckResult,
  checkRcamText,
  formatSchemaIssue,
  type SchemaValidator,
} from "../src/io/aiCheck";
import { applyFile, parseRcam } from "../src/io/fileio";
import { type MergeConflict, mergeRcam } from "../src/io/rcamMerge";
import { CADDocument } from "../src/model/document";

export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

let validator: SchemaValidator | null = null;
export function makeSchemaValidator(): SchemaValidator {
  if (validator) return validator;
  const schema = JSON.parse(
    readFileSync(join(repoRoot, "public", "schema", "rcam-v3.schema.json"), "utf8"),
  );
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const compiled = ajv.compile(schema);
  validator = (data: unknown) =>
    compiled(data) ? [] : (compiled.errors ?? []).map(formatSchemaIssue);
  return validator;
}

/**
 * In the browser the bundled fonts arrive over fetch; here they are read from
 * public/fonts and pushed through the embedded-font path (idempotent).
 */
export function registerBundledFonts(): void {
  for (const f of BUNDLED) {
    const bytes = readFileSync(join(repoRoot, "public", f.url.replace(/^\//, "")));
    registerEmbeddedFont({
      id: f.id,
      name: f.name,
      format: "woff",
      data: bytes.toString("base64"),
    });
  }
}

/** Full check pipeline (schema + load + refs + solve + bounds) on .rcam text. */
export function validateRcamText(text: string): AiCheckResult {
  registerBundledFonts();
  return checkRcamText(text, makeSchemaValidator());
}

export type { PostedProgram, PostResult } from "../src/cam/postPrograms";

/**
 * Generate the machine program(s) for a .rcam file — parse/load here (the
 * Node-only shell), then the shared browser-safe {@link postPrograms} routine
 * routes by machine kind (rotary wrap / double-sided flip / flat) and runs
 * the Apollo pre-flight lint over every program.
 */
export function postRcamText(text: string, baseName: string, opts: GCodeOptions = {}): PostResult {
  registerBundledFonts();
  const file = parseRcam(text);
  const doc = new CADDocument({ width: 100, height: 100 }); // applyFile overwrites
  applyFile(doc, file);
  return postPrograms(doc, baseName, opts);
}

export type { MergeConflict } from "../src/io/rcamMerge";

export interface MergeOutcome {
  /** The merged file, canonically formatted — ready to write over `ours`. */
  text: string;
  conflicts: MergeConflict[];
  /** The full semantic check, run on the RESULT: merging cannot see that a
   *  dimension one side kept now references an entity the other side deleted. */
  check: AiCheckResult;
  /** True when nothing needs a person: no conflict, and the result validates. */
  ok: boolean;
}

/**
 * Three-way merge of two edited `.rcam` files, then validate what came out.
 *
 * Structure and meaning are separate passes on purpose. `mergeRcam` reconciles
 * the two documents object by object; it cannot know that the result no longer
 * makes sense as a design, which is what the check is for.
 */
export function mergeRcamText(baseText: string, oursText: string, theirsText: string): MergeOutcome {
  registerBundledFonts();
  const result = mergeRcam(parseRcam(baseText), parseRcam(oursText), parseRcam(theirsText));
  const text = `${JSON.stringify(result.merged, null, 2)}
`;
  const check = checkRcamText(text, makeSchemaValidator());
  return { text, conflicts: result.conflicts, check, ok: result.ok && check.ok };
}
