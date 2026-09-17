import { readFileSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "vitest";
import { CADDocument } from "../src/model/document";
import { COUNTER_ID_RE, nextId, uniqueId } from "../src/model/ids";
import { PolylineEntity } from "../src/model/entities";

const P = (x: number, y: number) => ({ x, y });

// Every id that a `.rcam` persists is minted by `uniqueId`, not by a counter.
//
// The bug this guards is a MERGE, and it cannot be reproduced in one process:
// `nextId`'s counters are module-global, so two documents in one test share
// them and never collide. Two branches are two processes, each starting the
// module fresh at zero — and each handing "ent8" to a different shape. What is
// testable here is the property that makes that impossible: a minted id is not
// a pure function of the document's contents or order, it carries per-process
// entropy. So these assert the SHAPE (not counter-like) and the DISTINCTNESS
// (two mints in one millisecond differ), each against a positive control that
// proves the assertion could fail.

test("ids minted for a loaded document carry entropy, not a counter", () => {
  const doc = new CADDocument({ width: 100, height: 100 });
  const snap = doc.snapshot();

  // A legacy file: every id counter-shaped, exactly as older saves wrote them.
  snap.operations = [{ id: "cam3", name: "cut", entityIds: [] } as never];
  snap.layers = [{ id: "layer2", name: "Loaded", color: "#fff", visible: true, locked: false }];
  snap.bindings = [{ id: "bind7", entityId: "ignored", scalarKey: "r", expr: "1" } as never];
  doc.restore(snap);

  const loaded = new Set([
    ...doc.operations.map((o) => o.id),
    ...doc.layers.map((l) => l.id),
    ...doc.bindings.map((b) => b.id),
  ]);
  expect(loaded.size).toBeGreaterThan(0); // never vacuous

  for (const prefix of ["cam", "layer", "bind"]) {
    const fresh = uniqueId(prefix);
    expect(loaded.has(fresh)).toBe(false);
    // The load-bearing half: a counter id could equal one already in the file
    // (that is the whole reason `restore` used to reconcile counters). A unique
    // id cannot, because it is not derived from the document at all.
    expect(fresh).not.toMatch(COUNTER_ID_RE);
  }

  // Positive control on the PATTERN: a counter id really does match it, so the
  // assertions above are discriminating rather than a pattern nothing can hit.
  expect(nextId("cam")).toMatch(COUNTER_ID_RE);
});

test("two ids minted in the same millisecond differ", () => {
  const ids = new Set<string>();
  const t = Date.now();
  for (let i = 0; i < 500; i++) ids.add(uniqueId("ent"));
  // Guard the premise: if the loop straddled a tick, the timestamp alone could
  // have separated them and the random suffix would be untested.
  expect(Date.now() - t).toBeLessThan(50);
  expect(ids.size).toBe(500);
});

test("a prefix is cosmetic: uniqueId() with none is still unique", () => {
  const bare = uniqueId();
  expect(bare).not.toMatch(/^-/);
  expect(bare).not.toMatch(COUNTER_ID_RE);
  expect(uniqueId()).not.toBe(bare);
});

// The families below are the ones a `.rcam` persists. A new collection that
// mints with `nextId` is the drift this catches: the id loads, the file merges
// clean, and two branches' objects fuse.
test("every persisted collection mints a non-counter id", () => {
  const doc = new CADDocument({ width: 200, height: 200 });

  const pl = doc.add(new PolylineEntity([P(0, 0), P(10, 0), P(10, 10)], true)) as PolylineEntity;
  pl.spliceVertices(0, 1, P(2, 0), P(0, 2)); // chamfer corner 0 -> two fresh vertex ids

  const minted: [string, string][] = [
    ["entity", pl.id],
    ["vertex", pl.vertexIds[0]],
    ["vertex", pl.vertexIds[1]],
  ];

  for (const [what, id] of minted) {
    expect(id, `${what} id ${id}`).not.toMatch(COUNTER_ID_RE);
    expect(id, `${what} id ${id}`).not.toMatch(/^\d+$/); // vertex ids have no prefix
  }
  // The surviving vertices keep their index-string defaults — same id on both
  // branches because it is the same physical vertex. Not a collision to fix.
  expect(pl.vertexIds.slice(2)).toEqual(["1", "2"]);
});

// The guard above knows the families that exist TODAY. This one catches the
// family added tomorrow: a new collection minted with `nextId` loads fine,
// merges without a conflict, and fuses two branches' objects — the whole defect
// this change removed, reintroduced one collection at a time.
test("no production source mints a counter id", () => {
  const root = fileURLToPath(new URL("../src", import.meta.url));
  const mints = (src: string) => /\bnextId\s*\(/.test(src);

  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.endsWith(".ts")) files.push(full);
    }
  };
  walk(root);

  // Assert the instrument before the result: a mistyped root or a broken walk
  // reports "no source mints a counter" by having read nothing at all.
  expect(files.length).toBeGreaterThan(100);
  expect(mints('const id = nextId("ent");')).toBe(true); // the scan can fire

  const offenders = files
    .filter((f) => !f.endsWith("ids.ts"))
    .filter((f) => mints(readFileSync(f, "utf8")))
    .map((f) =>
      f
        .slice(root.length + 1)
        .split(sep)
        .join("/"),
    );

  // `nextId` itself stays in ids.ts — it is still the right tool for an id that
  // never leaves one document, and the guards above use it as their control.
  expect(offenders).toEqual([]);
});
