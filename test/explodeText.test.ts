/**
 * Explode turns text into its outlines — "convert text to curves", which every
 * drawing program has and which Fusion likewise puts on Explode.
 *
 * Found by driving the app: selecting a text and pressing Ctrl+Shift+J changed
 * nothing and said nothing. Both halves were wrong. There was no way to get at
 * a letterform at all, and the command's silence is the same defect already
 * fixed in fillet, chamfer and extend — a command that runs, leaves the drawing
 * alone and stays quiet is indistinguishable from one that is broken.
 *
 * Why it matters beyond tidiness: outlines are how you edit a letterform, weld
 * overlapping script, and keep a design cuttable when the font is gone.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { loadFromFile } from "../src/core/fontManager";
import { textToContours } from "../src/cam/textOutlines";
import { CADDocument } from "../src/model/document";
import { CircleEntity, PolylineEntity, TextEntity } from "../src/model/entities";
import { explodeSelected } from "../src/tools/explodeCommand";
import { solve } from "../src/solver/solver";

let fontId: string;

beforeAll(async () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const bytes = readFileSync(join(here, "..", "public", "fonts", "roboto-regular.woff"));
  const fakeFile = {
    name: "roboto.woff",
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  } as unknown as File;
  ({ id: fontId } = await loadFromFile(fakeFile));
});

function docWithText(text: string, size = 20): { doc: CADDocument; t: TextEntity } {
  const doc = new CADDocument({ width: 300, height: 200 });
  const t = doc.add(new TextEntity(text, fontId, size, { x: 20, y: 60 })) as TextEntity;
  t.selected = true;
  return { doc, t };
}

describe("exploding text", () => {
  it("replaces the text with closed polylines", () => {
    const { doc } = docWithText("Hi");
    const r = explodeSelected(doc);

    expect(r.why).toBeNull();
    expect(r.exploded).toBe(1);
    expect(doc.entities.some((e) => e instanceof TextEntity)).toBe(false);
    const polys = doc.entities.filter((e): e is PolylineEntity => e instanceof PolylineEntity);
    expect(polys.length).toBeGreaterThan(0);
    expect(polys.every((p) => p.closed)).toBe(true);
  });

  it("gives back exactly the outlines the cutter would have used", () => {
    // The point of the whole feature: what you can now edit IS what would have
    // been machined. If these ever diverge, exploding would change the part.
    const { doc, t } = docWithText("Ag");
    const expected = textToContours(t);
    explodeSelected(doc);
    const polys = doc.entities.filter((e): e is PolylineEntity => e instanceof PolylineEntity);

    expect(polys).toHaveLength(expected.length);
    expect(polys.map((p) => p.points.length)).toEqual(expected.map((c) => c.points.length));
    expect(polys[0].points[0].x).toBeCloseTo(expected[0].points[0].x, 9);
    expect(polys[0].points[0].y).toBeCloseTo(expected[0].points[0].y, 9);
  });

  it("keeps a counter as its own ring rather than welding it shut", () => {
    // "o" is an outer ring plus a hole. Merging them would fill the letter in
    // when it is cut, and there would be no way to get the hole back.
    const { doc } = docWithText("o");
    explodeSelected(doc);
    expect(doc.entities.filter((e) => e instanceof PolylineEntity)).toHaveLength(2);
  });

  it("lands where the text was, not at the origin", () => {
    const { doc, t } = docWithText("Hi");
    const before = t.bounds();
    explodeSelected(doc);
    const polys = doc.entities.filter((e): e is PolylineEntity => e instanceof PolylineEntity);
    const xs = polys.flatMap((p) => p.points.map((q) => q.x));
    expect(Math.min(...xs)).toBeCloseTo(before.min.x, 1);
  });

  it("carries the layer and construction flag across", () => {
    const { doc, t } = docWithText("Hi");
    t.isConstruction = true;
    t.layerId = "layer-0";
    explodeSelected(doc);
    const polys = doc.entities.filter((e): e is PolylineEntity => e instanceof PolylineEntity);
    expect(polys.every((p) => p.isConstruction && p.layerId === "layer-0")).toBe(true);
  });

  it("leaves a solvable document behind", () => {
    // Every vertex becomes a free variable — measured at 792 for an 8-letter
    // sign — so this is worth pinning rather than assuming.
    const { doc } = docWithText("Hi");
    explodeSelected(doc);
    expect(solve(doc).converged).toBe(true);
  });

  it("says so instead of doing nothing when the font is not loaded", () => {
    const doc = new CADDocument({ width: 300, height: 200 });
    const t = doc.add(new TextEntity("Hi", "no-such-font", 20, { x: 20, y: 60 }));
    t.selected = true;

    const r = explodeSelected(doc);
    expect(r.exploded).toBe(0);
    expect(r.why).toMatch(/font/i);
    // and the text is still there to fix
    expect(doc.entities.some((e) => e instanceof TextEntity)).toBe(true);
  });
});

describe("what explode refuses", () => {
  it("names the reason for geometry that has no parts", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    doc.add(new CircleEntity({ x: 50, y: 50 }, 10)).selected = true;
    expect(explodeSelected(doc).why).toMatch(/already single objects/i);
  });

  it("distinguishes an empty selection from an unexplodable one", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    expect(explodeSelected(doc).why).toMatch(/select something/i);
  });

  it("stays silent when it actually did something — the positive control", () => {
    // A message on every path would be as useless as a message on none.
    const { doc } = docWithText("Hi");
    expect(explodeSelected(doc).why).toBeNull();
  });
});
