import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { collectClosedLoops } from "../src/cam/loops";
import { applyFile } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { ArcEntity, LineEntity, PolylineEntity } from "../src/model/entities";

/**
 * What `collectClosedLoops` finds in every shipped example, pinned by the thing
 * that actually breaks if it moves.
 *
 * A saved region reference names its loop by the loop's ENTITY-ID SET (see
 * `loopRefIds` in cam/regions.ts). Change which entities make up a loop and
 * every stored `.rcam` region ref silently re-points at different geometry —
 * the drawing and the program disagreeing, which is the worst failure this app
 * has. A change to the chaining is exactly what can do that, so this holds the
 * id sets of 16 real documents still while the chaining is worked on.
 *
 * It is a CHARACTERISATION test: the expected values were read out of the code
 * as it stood, not derived. A diff here is not automatically a bug — it is a
 * question that has to be answered before the change ships.
 */

const here = dirname(fileURLToPath(import.meta.url));
const EX = join(here, "..", "examples");

/** Every example's loops, as sorted id-sets, in a stable order. */
function loopIdSets(file: string): string[] {
  const doc = new CADDocument({ width: 400, height: 300 });
  applyFile(doc, JSON.parse(readFileSync(join(EX, file), "utf8")));
  return collectClosedLoops(doc.entities)
    .map((l) => [...l.ids].sort().join(",") + (l.sub === undefined ? "" : `#${l.sub}`))
    .sort();
}

describe("collectClosedLoops is stable across every shipped example", () => {
  const files = readdirSync(EX).filter((f) => f.endsWith(".rcam"));

  it("finds examples to check at all", () => {
    expect(files.length).toBeGreaterThan(10);
  });

  for (const f of files) {
    it(f, () => {
      expect(loopIdSets(f)).toMatchSnapshot();
    });
  }
});

/**
 * These also carry the two shapes that close on a SINGLE entity — a
 * full-circle arc and an open polyline whose ends meet. The old walk required
 * at least two segments in a chain and so found neither, though both are
 * closed outlines and a DXF import produces both. Finding them was a
 * consequence of the #228 fix rather than its aim, which is exactly why they
 * are pinned here.
 *
 * The shipped examples barely exercise chaining — exactly ONE of the sixteen
 * holds a loop made of more than one entity. So the shapes that the chaining
 * code actually has opinions about are built here, with FIXED ids so the
 * snapshot names real geometry rather than a fresh `ent-<time>-<rand>`.
 */
function ring(doc: CADDocument, tag: string, x: number, y: number, w: number, h: number): void {
  const c = [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
  for (let i = 0; i < 4; i++) doc.add(new LineEntity(c[i], c[(i + 1) % 4], `${tag}${i}`));
}

const SHAPES: Record<string, () => CADDocument> = {
  "one ring of four lines": () => {
    const d = new CADDocument({ width: 400, height: 400 });
    ring(d, "a", 0, 0, 100, 60);
    return d;
  },
  "two disjoint rings": () => {
    const d = new CADDocument({ width: 400, height: 400 });
    ring(d, "a", 0, 0, 100, 60);
    ring(d, "b", 200, 0, 50, 50);
    return d;
  },
  "a ring inside a ring": () => {
    const d = new CADDocument({ width: 400, height: 400 });
    ring(d, "a", 0, 0, 100, 60);
    ring(d, "b", 20, 20, 20, 20);
    return d;
  },
  "two rings sharing an edge line's endpoints": () => {
    const d = new CADDocument({ width: 400, height: 400 });
    ring(d, "a", 0, 0, 100, 60);
    ring(d, "b", 100, 0, 100, 60);
    return d;
  },
  "a filleted ring — lines and arcs": () => {
    const d = new CADDocument({ width: 400, height: 400 });
    const r = 10;
    d.add(new LineEntity({ x: r, y: 0 }, { x: 100 - r, y: 0 }, "f0"));
    d.add(new ArcEntity({ x: 100 - r, y: r }, r, -Math.PI / 2, 0, "f1"));
    d.add(new LineEntity({ x: 100, y: r }, { x: 100, y: 60 - r }, "f2"));
    d.add(new ArcEntity({ x: 100 - r, y: 60 - r }, r, 0, Math.PI / 2, "f3"));
    d.add(new LineEntity({ x: 100 - r, y: 60 }, { x: r, y: 60 }, "f4"));
    d.add(new ArcEntity({ x: r, y: 60 - r }, r, Math.PI / 2, Math.PI, "f5"));
    d.add(new LineEntity({ x: 0, y: 60 - r }, { x: 0, y: r }, "f6"));
    d.add(new ArcEntity({ x: r, y: r }, r, Math.PI, (3 * Math.PI) / 2, "f7"));
    return d;
  },
  "an open chain — three sides": () => {
    const d = new CADDocument({ width: 400, height: 400 });
    d.add(new LineEntity({ x: 0, y: 0 }, { x: 100, y: 0 }, "o0"));
    d.add(new LineEntity({ x: 100, y: 0 }, { x: 100, y: 60 }, "o1"));
    d.add(new LineEntity({ x: 100, y: 60 }, { x: 0, y: 60 }, "o2"));
    return d;
  },
  "a ring with an OPEN TAIL off a corner": () => {
    const d = new CADDocument({ width: 400, height: 400 });
    ring(d, "a", 0, 0, 100, 60);
    d.add(new LineEntity({ x: 100, y: 0 }, { x: 160, y: 0 }, "t0"));
    d.add(new LineEntity({ x: 160, y: 0 }, { x: 160, y: 60 }, "t1"));
    return d;
  },
  "a ring with a SPUR at a corner (GH #228)": () => {
    const d = new CADDocument({ width: 400, height: 400 });
    ring(d, "a", 0, 0, 100, 60);
    d.add(new LineEntity({ x: 0, y: 0 }, { x: -40, y: -40 }, "s0"));
    return d;
  },
  "a ring with a DUPLICATED edge": () => {
    const d = new CADDocument({ width: 400, height: 400 });
    ring(d, "a", 0, 0, 100, 60);
    d.add(new LineEntity({ x: 0, y: 0 }, { x: 100, y: 0 }, "dup"));
    return d;
  },
  "a ring with a DIAGONAL brace between two corners": () => {
    const d = new CADDocument({ width: 400, height: 400 });
    ring(d, "a", 0, 0, 100, 60);
    d.add(new LineEntity({ x: 0, y: 0 }, { x: 100, y: 60 }, "diag"));
    return d;
  },
  "a single entity that closes on ITSELF — a full-circle arc": () => {
    const d = new CADDocument({ width: 400, height: 400 });
    d.add(new ArcEntity({ x: 100, y: 100 }, 40, 0, 0, "fullarc"));
    return d;
  },
  "a single entity that closes on ITSELF — an open polyline whose ends meet": () => {
    const d = new CADDocument({ width: 400, height: 400 });
    d.add(
      new PolylineEntity(
        [
          { x: 0, y: 0 },
          { x: 60, y: 0 },
          { x: 60, y: 40 },
          { x: 0, y: 0 },
        ],
        false, // not FLAGGED closed, but the ends coincide
        "selfclose",
      ),
    );
    return d;
  },
  "loose lines that chain to nothing": () => {
    const d = new CADDocument({ width: 400, height: 400 });
    for (let i = 0; i < 5; i++)
      d.add(new LineEntity({ x: 0, y: i * 10 }, { x: 40, y: i * 10 }, `x${i}`));
    return d;
  },
};

describe("collectClosedLoops on the shapes chaining has opinions about", () => {
  for (const [name, build] of Object.entries(SHAPES)) {
    it(name, () => {
      expect(
        collectClosedLoops(build().entities)
          .map((l) => [...l.ids].sort().join(","))
          .sort(),
      ).toMatchSnapshot();
    });
  }
});
