import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { main } from "../cli/mergeDriver";

/**
 * The standalone driver — the tier that runs on plain `node` with no checkout
 * of this repo, which is the only tier most people keeping designs in git can
 * actually install. Its merge is `mergeRcam`, covered in rcamMerge.test.ts;
 * what is tested here is the part a git merge driver is judged on: writing to
 * the right path, and its EXIT CODE, which is the whole signal git reads.
 */

const dir = mkdtempSync(join(tmpdir(), "rcam-merge-"));
const out: string[] = [];
let logSpy: ReturnType<typeof vi.spyOn>;
let errSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  out.length = 0;
  logSpy = vi.spyOn(console, "log").mockImplementation((m) => void out.push(String(m)));
  errSpy = vi.spyOn(console, "error").mockImplementation((m) => void out.push(String(m)));
});
afterEach(() => {
  logSpy.mockRestore();
  errSpy.mockRestore();
});

const design = (over: Record<string, unknown> = {}) => ({
  version: 3,
  name: "d",
  canvas: { width: 100, height: 100 },
  displayUnit: "mm",
  layers: [{ id: "layer-0", name: "D", color: "#fff", visible: true, locked: false }],
  activeLayerId: "layer-0",
  entities: [
    {
      type: "rectangle",
      id: "ent-a",
      p0: { x: 0, y: 0 },
      p1: { x: 10, y: 10 },
      layerId: "layer-0",
    },
  ],
  constraints: [],
  dimensions: [],
  ...over,
});

function write(name: string, body: unknown): string {
  const path = join(dir, name);
  writeFileSync(path, `${JSON.stringify(body, null, 2)}\n`);
  return path;
}

/** Call it the way git does: argv[0] and [1] are the runtime and the script. */
const run = (...args: string[]) => main(["node", "rcam-merge.mjs", ...args]);

test("a clean merge writes over OURS and exits 0 — what git's %A expects", () => {
  const circle = {
    type: "circle",
    id: "ent-t",
    center: { x: 5, y: 5 },
    radius: 2,
    layerId: "layer-0",
  };
  const base = write("b1.rcam", design());
  const ours = write("o1.rcam", design());
  const theirs = write("t1.rcam", design({ entities: [...design().entities, circle] }));

  expect(run(base, ours, theirs)).toBe(0);
  const merged = JSON.parse(readFileSync(ours, "utf8"));
  expect(merged.entities.map((e: { id: string }) => e.id)).toEqual(["ent-a", "ent-t"]);
});

test("a conflict exits non-zero and still leaves a loadable design", () => {
  const moved = (x: number) => design({ entities: [{ ...design().entities[0], p0: { x, y: 0 } }] });
  const base = write("b2.rcam", design());
  const ours = write("o2.rcam", moved(111));
  const theirs = write("t2.rcam", moved(222));
  const outPath = join(dir, "m2.rcam");

  expect(run(base, ours, theirs, "-o", outPath)).toBe(1);
  // Non-zero is the whole signal git reads — but the file it leaves behind must
  // still parse and open, so there is something to look at. Conflict markers
  // would make it neither.
  const merged = JSON.parse(readFileSync(outPath, "utf8"));
  expect(merged.entities[0].p0.x).toBe(111);
  expect(out.join("\n")).toContain("entities[ent-a].p0.x");
});

test("an older file is refused by name, not merged on a guess", () => {
  // Upgrading v1/v2 means the migrations in fileio, and pulling those in is
  // exactly the dependency weight this tier exists to avoid. Guessing at an
  // older shape would merge something subtly wrong and say it worked.
  const base = write("b3.rcam", design());
  const old = write("o3.rcam", { ...design(), version: 2 });
  expect(run(base, old, base)).toBe(1);
  expect(out.join("\n")).toContain("version 2");
  expect(out.join("\n")).toContain("re-save it in RapidCAM");
});

test("a missing or unparseable file is reported, not thrown", () => {
  const base = write("b4.rcam", design());
  const junk = join(dir, "junk.rcam");
  writeFileSync(junk, "{ this is not json");
  expect(run(base, junk, base)).toBe(1);
  expect(out.join("\n")).toContain("not valid JSON");
  expect(run(base, join(dir, "nope.rcam"), base)).toBe(1);
  expect(out.join("\n")).toContain("cannot read");
});

test("too few arguments is a usage error, distinct from a merge failure", () => {
  // 2 tells a caller "you invoked me wrong"; 1 means "the merge needs a
  // person". A driver that returned 1 for both would make a typo in the git
  // config look like a conflict on every merge.
  expect(run(join(dir, "b1.rcam"))).toBe(2);
  expect(run()).toBe(2);
  expect(run("--help")).toBe(0);
});
