import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { test, expect } from "vitest";
import { applyFile, parseRcam, serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";

/**
 * What a `.rcam` must be to survive version control: the same document must
 * serialise to the same bytes every time. If it does not, opening a file and
 * saving it dirties lines nobody edited, and every one of those is a conflict
 * waiting for the next merge.
 *
 * These pass today — `JSON.stringify(file, null, 2)` already emits the shortest
 * round-tripping decimal for every float, and the snapshot builders use fixed
 * object literals so key order is fixed too. That is exactly why they are worth
 * pinning: nothing in the code announces those two properties, and a "tidy-up"
 * that sorted keys by content or rounded a coordinate for display would break
 * merges long before anyone noticed it had.
 *
 * PRECONDITION, and it is load-bearing: no font is registered in this file's
 * process. `serializeDoc` embeds the outlines of any font a text entity uses,
 * and the bundled examples are stored WITHOUT them (five carry text; embedding
 * Roboto would add ~100 KB to a 4 KB file). So the solve-drift guard, which
 * must register fonts to read a real ink box, lives in its own file — vitest
 * isolates per file, and sharing a process would make these tests depend on
 * which one ran first.
 */

const EXAMPLES = fileURLToPath(new URL("../examples", import.meta.url));
const files = readdirSync(EXAMPLES).filter((n) => n.endsWith(".rcam"));

const reserialize = (text: string) => {
  const file = parseRcam(text);
  const doc = new CADDocument(file.canvas);
  applyFile(doc, file);
  return JSON.stringify(serializeDoc(doc, file.name ?? "untitled"), null, 2);
};

const read = (name: string) =>
  readFileSync(join(EXAMPLES, name), "utf8").replace(/\r\n/g, "\n").trimEnd();

test("there are example files to check", () => {
  // The instrument first: a mistyped path makes every test below vacuous by
  // iterating nothing, and `test.each([])` is silently green.
  expect(files.length).toBeGreaterThan(5);
});

test.each(files)("%s survives a load/save round-trip byte-for-byte", (name) => {
  expect(reserialize(read(name))).toBe(read(name));
});

test.each(files)("%s re-serialises identically a second time", (name) => {
  const once = reserialize(read(name));
  expect(reserialize(once)).toBe(once);
});
