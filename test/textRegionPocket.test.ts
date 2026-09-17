/**
 * Flood-fill region picking inside live text.
 *
 * Reported from the app: picking the counter (the enclosed island) of a letter
 * for a pocket appeared to work — the hover fill highlighted the right face —
 * and then the operation cut nothing.
 *
 * Cause: `collectClosedLoops` stamped EVERY glyph contour of a TextEntity with
 * the same `ids: [text.id]`, so a region ref, which names its containing loops
 * by entity-id set, could not tell the counter of "e" from the counter of "o"
 * from the body of "H". On resolve, that one key matched all of them, and
 * `buildRegion` intersected disjoint letters down to nothing.
 *
 * The live pick was right and the resolve was wrong, which is why the UI lied.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { loadFromFile } from "../src/core/fontManager";
import { collectClosedLoops, pointInPolygon } from "../src/cam/loops";
import { interiorPoint, refAtPoint, regionAtPoint, resolveRegion } from "../src/cam/regions";
import { signedArea } from "../src/cam/offset";
import { generateGCode } from "../src/cam/gcode";
import { CADDocument } from "../src/model/document";
import { CircleEntity, TextEntity } from "../src/model/entities";
import { regionRefBaseId, type CAMOperation } from "../src/cam/types";
import type { Vec2 } from "../src/core/vec2";

let fontId: string;
let boldFontId: string;

const loadWoff = async (file: string) => {
  const here = dirname(fileURLToPath(import.meta.url));
  const bytes = readFileSync(join(here, "..", "public", "fonts", file));
  const fakeFile = {
    name: file,
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  } as unknown as File;
  return (await loadFromFile(fakeFile)).id;
};

beforeAll(async () => {
  fontId = await loadWoff("roboto-regular.woff");
  boldFontId = await loadWoff("roboto-bold.woff");
});

const area = (ring: Vec2[]) => Math.abs(signedArea(ring));

function docWithText(text: string, size = 30): CADDocument {
  const doc = new CADDocument({ width: 400, height: 200 });
  doc.add(new TextEntity(text, fontId, size, { x: 20, y: 60 }));
  return doc;
}

describe("region picking inside live text", () => {
  it("gives every glyph contour its own loop identity", () => {
    const loops = collectClosedLoops(docWithText("Hello").entities);
    expect(loops.length).toBeGreaterThan(5); // 5 letters + counters in e and o

    // `ids` stays the real entity id — that is what fixtures, machinability,
    // the laser hole split and the highlighter look entities up by — and `sub`
    // is what separates the loops of one entity.
    expect(new Set(loops.flatMap((l) => l.ids)).size).toBe(1);
    const keys = loops.map((l) => `${[...l.ids].sort().join("+")}#${l.sub}`);
    expect(new Set(keys).size).toBe(loops.length);
    expect(loops.every((l) => l.sub !== undefined)).toBe(true);
  });

  it("leaves an ordinary one-entity loop with no sub-index", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    doc.add(new CircleEntity({ x: 50, y: 50 }, 20));
    const loops = collectClosedLoops(doc.entities);
    expect(loops).toHaveLength(1);
    expect(loops[0].sub).toBeUndefined();
    // ...and its ref is still the plain entity-id set old files already store.
    const ref = refAtPoint({ x: 50, y: 50 }, loops);
    expect(ref?.containingLoops).toEqual([[loops[0].ids[0]]]);
  });

  it("resolves a counter (island) back to the same face that was picked", () => {
    const doc = docWithText("Hello");
    const loops = collectClosedLoops(doc.entities);

    // The counters: contours enclosed by another contour.
    const counters = loops.filter((inner) =>
      loops.some((o) => o !== inner && pointInPolygon(inner.verts[0], o.verts)),
    );
    expect(counters.length).toBeGreaterThanOrEqual(2); // e and o

    for (const c of counters) {
      const p = interiorPoint(c.verts);
      expect(p).not.toBeNull();
      const live = regionAtPoint(p as Vec2, loops);
      expect(live).not.toBeNull();

      const ref = refAtPoint(p as Vec2, loops);
      expect(ref).not.toBeNull();
      const resolved = resolveRegion(ref as NonNullable<typeof ref>, loops);
      expect(resolved).not.toBeNull();
      // The resolved face must be the same one the user clicked.
      expect(area((resolved as NonNullable<typeof resolved>).outer)).toBeCloseTo(
        area((live as NonNullable<typeof live>).outer),
        3,
      );
    }
  });

  it("resolves a letter body with its counter as a hole, not the counter itself", () => {
    const doc = docWithText("O");
    const loops = collectClosedLoops(doc.entities);
    expect(loops).toHaveLength(2); // outer ring + counter

    const outer = loops.find(
      (l) => !loops.some((o) => o !== l && pointInPolygon(l.verts[0], o.verts)),
    );
    const counter = loops.find((l) => l !== outer) as (typeof loops)[number];
    expect(outer).toBeDefined();

    // A point in the stroke of the O: inside the outer contour, outside the counter.
    const p = interiorPoint((outer as (typeof loops)[number]).verts, [counter.verts]) as Vec2;
    expect(pointInPolygon(p, (outer as (typeof loops)[number]).verts)).toBe(true);
    expect(pointInPolygon(p, counter.verts)).toBe(false);

    const ref = refAtPoint(p, loops);
    const resolved = resolveRegion(ref as NonNullable<typeof ref>, loops);
    expect(resolved).not.toBeNull();
    const r = resolved as NonNullable<typeof resolved>;
    // The face is the letter body: it contains the pick and has the counter as a hole.
    expect(pointInPolygon(p, r.outer)).toBe(true);
    expect(r.holes).toHaveLength(1);
    expect(area(r.outer)).toBeCloseTo(area((outer as (typeof loops)[number]).verts), 3);
  });

  it("cuts the counter of a letter, and only the counter", () => {
    // A word, not a single letter: with one shared id per contour the "O" alone
    // still resolved (outer ∩ counter == counter, by luck). It takes a second
    // glyph for the ambiguity to bite.
    const doc = docWithText("OO");
    const loops = collectClosedLoops(doc.entities);
    const counters = loops.filter((l) =>
      loops.some((o) => o !== l && pointInPolygon(l.verts[0], o.verts)),
    );
    expect(counters).toHaveLength(2);
    // The RIGHT-hand o's counter — the one a shared id could not name.
    const counter = counters.reduce((a, b) => (a.verts[0].x > b.verts[0].x ? a : b));

    const p = interiorPoint(counter.verts) as Vec2;
    const ref = refAtPoint(p, loops);
    expect(ref).not.toBeNull();

    const op: CAMOperation = {
      id: "op1",
      name: "counter",
      type: "pocket",
      side: "inside",
      entityIds: [],
      regions: [ref as NonNullable<typeof ref>],
      toolType: "end-mill",
      toolNumber: 1,
      diameter: 1,
      feedrate: 1000,
      plungeRate: 300,
      spindleSpeed: 10000,
      safeZ: 5,
      depth: -1,
      stepdown: 1,
      stepover: 0.4,
    };

    const code = generateGCode([op], doc);
    // It cut at all — the reported symptom was a toolpath that silently vanished.
    const cuts = [...code.matchAll(/G1 X(-?[\d.]+) Y(-?[\d.]+)/g)].map((m) => ({
      x: parseFloat(m[1]),
      y: parseFloat(m[2]),
    }));
    expect(cuts.length).toBeGreaterThan(10);
    expect(code).not.toMatch(/skipped|unresolved/i);

    // Every cut lies inside the counter, not in the letter's stroke and not in
    // some other face the ambiguous id used to resolve to.
    for (const c of cuts) expect(pointInPolygon(c, counter.verts)).toBe(true);
  });

  it("pockets every letter of a word picked as regions", () => {
    // Not just the islands: "+ From Selection" seeds each letter BODY, and the
    // shared id broke those too — one ref matched all five letters and
    // intersected them to nothing, so the whole op cut nothing.
    const doc = docWithText("Hello");
    const loops = collectClosedLoops(doc.entities);
    const bodies = loops.filter(
      (l) => !loops.some((o) => o !== l && pointInPolygon(l.verts[0], o.verts)),
    );
    expect(bodies).toHaveLength(5); // H e l l o

    const refs = bodies.map((b) => {
      const holes = loops.filter((h) => h !== b && pointInPolygon(h.verts[0], b.verts));
      const p = interiorPoint(
        b.verts,
        holes.map((h) => h.verts),
      ) as Vec2;
      return refAtPoint(p, loops) as NonNullable<ReturnType<typeof refAtPoint>>;
    });
    expect(refs.every(Boolean)).toBe(true);

    const op: CAMOperation = {
      id: "op1",
      name: "letters",
      type: "pocket",
      side: "inside",
      entityIds: [],
      regions: refs,
      toolType: "end-mill",
      toolNumber: 1,
      diameter: 1,
      feedrate: 1000,
      plungeRate: 300,
      spindleSpeed: 10000,
      safeZ: 5,
      depth: -1,
      stepdown: 1,
      stepover: 0.4,
    };

    const code = generateGCode([op], doc);
    const cuts = [...code.matchAll(/G1 X(-?[\d.]+) Y(-?[\d.]+)/g)].map((m) => ({
      x: parseFloat(m[1]),
      y: parseFloat(m[2]),
    }));
    expect(cuts.length).toBeGreaterThan(50);

    // Every letter got cut: each body contains at least one cut point.
    for (const b of bodies) expect(cuts.some((c) => pointInPolygon(c, b.verts))).toBe(true);
    // ...and no cut strays outside the glyphs entirely.
    for (const c of cuts) expect(bodies.some((b) => pointInPolygon(c, b.verts))).toBe(true);
  });

  // --- editing the text ------------------------------------------------------
  //
  // The first version of this named each contour by its INDEX in reading order,
  // and I wrote in the format guide that a shifted index "fails to resolve — a
  // skipped region with a G-code note, never a silent miscut elsewhere". That
  // was never true, and testing it is what showed it: a region on the last "o"
  // of "robo" re-resolved onto the "b" after the text became "arobo", and onto a
  // COUNTER after it became "rlbo". Both cut, both silently, both wrong.

  const areaOf = (r: Vec2[]) => area(r);
  const centroidX = (r: Vec2[]) => r.reduce((s, p) => s + p.x, 0) / r.length;

  function pickLastLetterBody(doc: CADDocument) {
    const loops = collectClosedLoops(doc.entities);
    const bodies = loops.filter(
      (l) => !loops.some((o) => o !== l && pointInPolygon(l.verts[0], o.verts)),
    );
    const last = bodies.reduce((a, b) => (centroidX(a.verts) > centroidX(b.verts) ? a : b));
    const holes = loops.filter((h) => h !== last && pointInPolygon(h.verts[0], last.verts));
    const p = interiorPoint(
      last.verts,
      holes.map((h) => h.verts),
    ) as Vec2;
    return { ref: refAtPoint(p, loops) as NonNullable<ReturnType<typeof refAtPoint>>, loops };
  }

  it("never silently moves a region to a different glyph when the text is edited", () => {
    const doc = new CADDocument({ width: 300, height: 150 });
    const t = doc.add(new TextEntity("robo", fontId, 40, { x: 20, y: 60 })) as TextEntity;
    const { ref, loops } = pickLastLetterBody(doc);
    const before = resolveRegion(ref, loops) as NonNullable<ReturnType<typeof resolveRegion>>;
    expect(before).not.toBeNull();
    const wantArea = areaOf(before.outer);

    // Inserting a letter EARLIER shifts every ordinal. The ref must not follow.
    for (const edited of ["arobo", "rlbo", "xyrobo"]) {
      t.text = edited;
      const after = resolveRegion(ref, collectClosedLoops(doc.entities));
      if (after !== null) {
        // Resolving is allowed only if it found the SAME contour, not a new one.
        expect(areaOf(after.outer)).toBeCloseTo(wantArea, 2);
      }
    }

    // ...and it comes back when the text does.
    t.text = "robo";
    const restored = resolveRegion(ref, collectClosedLoops(doc.entities));
    expect(restored).not.toBeNull();
    expect(areaOf((restored as NonNullable<typeof restored>).outer)).toBeCloseTo(wantArea, 2);
  });

  it("survives moving, rotating and resizing the text", () => {
    const doc = new CADDocument({ width: 300, height: 200 });
    const t = doc.add(new TextEntity("robo", fontId, 40, { x: 20, y: 60 })) as TextEntity;
    const { ref, loops } = pickLastLetterBody(doc);
    const before = resolveRegion(ref, loops) as NonNullable<ReturnType<typeof resolveRegion>>;
    const shape = areaOf(before.outer) / t.sizeMM ** 2; // scale-free signature

    t.position = { x: 90, y: 110 };
    t.angle = Math.PI / 5;
    t.sizeMM = 26;
    const after = resolveRegion(ref, collectClosedLoops(doc.entities));
    expect(after).not.toBeNull();
    // Same contour of the same glyph, just placed differently.
    expect(areaOf((after as NonNullable<typeof after>).outer) / t.sizeMM ** 2).toBeCloseTo(
      shape,
      2,
    );
  });

  it("survives editing a LATER character", () => {
    const doc = new CADDocument({ width: 300, height: 150 });
    const t = doc.add(new TextEntity("robo", fontId, 40, { x: 20, y: 60 })) as TextEntity;
    // Pick the FIRST letter body this time, then change what follows it.
    const loops = collectClosedLoops(doc.entities);
    const bodies = loops.filter(
      (l) => !loops.some((o) => o !== l && pointInPolygon(l.verts[0], o.verts)),
    );
    const first = bodies.reduce((a, b) => (centroidX(a.verts) < centroidX(b.verts) ? a : b));
    const ref = refAtPoint(interiorPoint(first.verts) as Vec2, loops) as NonNullable<
      ReturnType<typeof refAtPoint>
    >;
    const before = resolveRegion(ref, loops) as NonNullable<ReturnType<typeof resolveRegion>>;
    expect(before).not.toBeNull();
    const wantArea = areaOf(before.outer);

    t.text = "rxyz"; // same leading "r", everything after it replaced
    const after = resolveRegion(ref, collectClosedLoops(doc.entities));
    expect(after).not.toBeNull();
    expect(areaOf((after as NonNullable<typeof after>).outer)).toBeCloseTo(wantArea, 3);
  });

  // Every check above uses Roboto Regular. The key is derived from whatever
  // contours `textToContours` produces, so it should not care which face — but
  // "should not" is the kind of claim that has already been wrong once here, so
  // the second bundled face gets driven too. Bold matters specifically because
  // its strokes are thicker: counters are smaller and sit closer to their outer
  // contour, which is exactly where a centroid-only key would collide.
  it("holds for a second font face", () => {
    const doc = new CADDocument({ width: 300, height: 150 });
    doc.add(new TextEntity("Hello", boldFontId, 40, { x: 20, y: 60 }));
    const loops = collectClosedLoops(doc.entities);
    expect(loops.length).toBeGreaterThan(5);

    // Distinct identity for every contour, and one entity id across all of them.
    expect(new Set(loops.flatMap((l) => l.ids)).size).toBe(1);
    expect(new Set(loops.map((l) => l.sub)).size).toBe(loops.length);
    expect(loops.every((l) => l.sub !== undefined)).toBe(true);

    // Each counter still round-trips to the face that was picked.
    const counters = loops.filter((inner) =>
      loops.some((o) => o !== inner && pointInPolygon(inner.verts[0], o.verts)),
    );
    expect(counters.length).toBeGreaterThanOrEqual(2); // e and o
    for (const cnt of counters) {
      const p = interiorPoint(cnt.verts) as Vec2;
      const live = regionAtPoint(p, loops);
      const ref = refAtPoint(p, loops) as NonNullable<ReturnType<typeof refAtPoint>>;
      const resolved = resolveRegion(ref, loops);
      expect(resolved).not.toBeNull();
      expect(area((resolved as NonNullable<typeof resolved>).outer)).toBeCloseTo(
        area((live as NonNullable<typeof live>).outer),
        3,
      );
    }
  });

  it("does not confuse two text entities carrying the same string", () => {
    // Same string, same size, two faces, set apart so the flood fill is
    // unambiguous. `sub` is only unique WITHIN an entity — the entity id in front
    // of it is what separates these — so this is the case that would break if the
    // key were ever used without its id.
    const doc = new CADDocument({ width: 400, height: 150 });
    const a = doc.add(new TextEntity("Hello", fontId, 40, { x: 20, y: 60 })) as TextEntity;
    const b = doc.add(new TextEntity("Hello", boldFontId, 40, { x: 220, y: 60 })) as TextEntity;
    const loops = collectClosedLoops(doc.entities);

    expect(new Set(loops.map((l) => `${l.ids[0]}#${l.sub}`)).size).toBe(loops.length);
    expect(loops.some((l) => l.ids[0] === a.id)).toBe(true);
    expect(loops.some((l) => l.ids[0] === b.id)).toBe(true);

    // Pick a counter in each, and check each ref names only its own entity and
    // resolves to the face that was picked.
    for (const t of [a, b]) {
      const mine = loops.filter((l) => l.ids[0] === t.id);
      const counter = mine.find((l) =>
        mine.some((o) => o !== l && pointInPolygon(l.verts[0], o.verts)),
      ) as (typeof loops)[number];
      expect(counter).toBeDefined();

      const p = interiorPoint(counter.verts) as Vec2;
      const live = regionAtPoint(p, loops);
      const ref = refAtPoint(p, loops) as NonNullable<ReturnType<typeof refAtPoint>>;
      for (const id of ref.containingLoops.flat()) expect(regionRefBaseId(id)).toBe(t.id);

      const resolved = resolveRegion(ref, loops);
      expect(resolved).not.toBeNull();
      expect(area((resolved as NonNullable<typeof resolved>).outer)).toBeCloseTo(
        area((live as NonNullable<typeof live>).outer),
        3,
      );
    }
  });
});
