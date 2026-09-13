import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, test, expect } from "vitest";
import { applyFile, parseRcam, serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { GENERATORS, runGenerator } from "../src/generators/index";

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

/**
 * The half the tests above structurally cannot reach.
 *
 * Every case up to here starts from a file on disk. A file on disk is already
 * in the order the LOADER produces, so re-serialising it is a no-op and the
 * comparison holds however the loader orders its keys. The property only bites
 * on the other direction: a document built in memory, saved, reopened and saved
 * again — which is what happens the first time anyone draws something and comes
 * back to it the next day.
 *
 * It was broken. `normalizeOperations` backfilled three defaults by spreading
 * the raw operation over a literal holding them, and a key written before a
 * spread keeps its POSITION even when the spread overwrites its value — so
 * every loaded operation came back with `side`, `stepdown` and `stepover`
 * hoisted to the front. The second save rewrote every operation in the file.
 *
 * Built through a generator rather than a hand-written fixture on purpose: a
 * fixture's key order is whatever the person typing it chose, so it can neither
 * confirm nor deny anything about the order the APP produces.
 */
describe("a document built in memory, then round-tripped", () => {
  const reload = (doc: CADDocument): CADDocument => {
    const file = parseRcam(JSON.stringify(serializeDoc(doc, "rt"), null, 2));
    const out = new CADDocument(file.canvas);
    applyFile(out, file);
    return out;
  };
  const save = (doc: CADDocument) => JSON.stringify(serializeDoc(doc, "rt"), null, 2);

  const withOps = Object.keys(GENERATORS).filter((k) => {
    const d = new CADDocument({ width: 400, height: 300 });
    runGenerator(d, GENERATORS[k], {}, { createOps: true });
    return d.operations.length > 0;
  });

  test("there are generators to sweep", () => {
    // A filter that quietly emptied would make every case below pass by not
    // existing.
    expect(withOps.length).toBeGreaterThan(3);
  });

  for (const key of withOps) {
    test(`${key}: saving after reopening does not rewrite the file`, () => {
      const doc = new CADDocument({ width: 400, height: 300 });
      runGenerator(doc, GENERATORS[key], {}, { createOps: true });

      const first = save(doc);
      const second = save(reload(doc));

      const NL = String.fromCharCode(10);
      const a = first.split(NL);
      const b = second.split(NL);
      const at = a.findIndex((l, i) => l !== b[i]);
      expect(
        at === -1 && a.length === b.length,
        at === -1
          ? `same lines, different count: ${a.length} vs ${b.length}`
          : `line ${at} was rewritten by a save-after-open: 1st=${a[at]} 2nd=${b[at]}`,
      ).toBe(true);
    });
  }

  test("an operation missing the older fields still gets them", () => {
    // The control on the fix: preserving key order must not stop the backfill
    // doing its job, which is what lets a file written before those fields
    // existed still load.
    const doc = new CADDocument({ width: 400, height: 300 });
    runGenerator(doc, GENERATORS[withOps[0]], {}, { createOps: true });
    const file = JSON.parse(JSON.stringify(serializeDoc(doc, "rt"))) as {
      operations: Record<string, unknown>[];
    };
    for (const op of file.operations) {
      delete op.side;
      delete op.stepdown;
      delete op.stepover;
    }
    const out = new CADDocument({ width: 400, height: 300 });
    applyFile(out, parseRcam(JSON.stringify(file)));
    for (const op of out.operations) {
      expect(op.side).toBeDefined();
      expect(op.stepdown).toBeDefined();
      expect(op.stepover).toBeDefined();
    }
  });
});
