import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { CADDocument } from "../src/model/document";
import { applyFile, parseRcam, serializeDoc } from "../src/io/fileio";
import { registerEmbeddedFont } from "../src/core/fontManager";
import { solve } from "../src/solver/solver";
import { generateGCode } from "../src/cam/gcode";
import { generateRotaryProgram } from "../src/cam/klein";

/**
 * Saving and reopening a file must not change what it CUTS.
 *
 * `rcamCanonicalForm.test.ts` pins the bytes — the same document serialises to
 * the same text — which is what keeps merges clean. This pins the other half,
 * and it is the half that reaches the machine: the program posted from a
 * reopened file must be identical to the one posted before saving.
 *
 * They are not the same claim. Byte-stability compares a file with itself;
 * this compares the OUTPUT of a live document with the output of the document
 * rebuilt from it, so it covers everything that lives between the two — region
 * references resolved against rebuilt geometry, pattern expansion, tab
 * placement, embedded fonts, the rotary wrap. A field that serialises fine and
 * rebuilds into something that cuts differently passes the byte test and fails
 * this one.
 *
 * Comparison ignores the thumbnail and the run-time estimate: one is a PNG of
 * the toolpath and the other is a duration, and neither is geometry.
 */

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");
const examplesDir = join(repoRoot, "examples");
const exampleFiles = readdirSync(examplesDir).filter((f) => f.endsWith(".rcam"));

beforeAll(() => {
  // Text posts nothing without its font; the examples ship without embedding
  // one, so register the bundled bytes under the ids they reference.
  for (const [id, file] of [
    ["roboto-regular", "roboto-regular.woff"],
    ["roboto-bold", "roboto-bold.woff"],
  ] as const) {
    const bytes = readFileSync(join(repoRoot, "public", "fonts", file));
    registerEmbeddedFont({ id, name: id, format: "woff", data: bytes.toString("base64") });
  }
});

/** Drop the thumbnail block and the run-time estimate — neither is geometry. */
function strip(program: string): string {
  return program
    .split("\n")
    .filter((l) => !/^; (thumbnail|[A-Za-z0-9+/=]{40,})/.test(l))
    .filter((l) => !/Estimated run time/.test(l))
    .join("\n");
}

function post(doc: CADDocument): string {
  return strip(
    doc.isRotary ? generateRotaryProgram(doc).program : generateGCode(doc.operations, doc),
  );
}

function load(text: string): CADDocument {
  const file = parseRcam(text);
  const doc = new CADDocument(file.canvas);
  applyFile(doc, file);
  solve(doc);
  return doc;
}

describe("a saved and reopened file posts the same program", () => {
  for (const name of exampleFiles) {
    it(`${name}`, () => {
      const doc = load(readFileSync(join(examplesDir, name), "utf8"));
      if (doc.operations.length === 0) return;

      const before = post(doc);
      // The save/reopen round trip, through the same functions the app uses.
      const reopened = load(JSON.stringify(serializeDoc(doc, "round-trip"), null, 2));
      const after = post(reopened);

      // Compare line by line: a whole-program diff on a 100k-line relief is
      // unreadable, and the first differing line is the whole answer.
      const a = before.split("\n");
      const b = after.split("\n");
      const at = a.findIndex((l, i) => l !== b[i]);
      expect(
        at === -1 && a.length === b.length,
        at === -1
          ? `same lines, different count: ${a.length} vs ${b.length}`
          : `line ${at}: ${JSON.stringify(a[at])} vs ${JSON.stringify(b[at])}`,
      ).toBe(true);
    });
  }
});
