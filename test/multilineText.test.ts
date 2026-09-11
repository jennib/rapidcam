// @vitest-environment happy-dom

/**
 * Multi-line text: line breaks, alignment and line spacing (#244).
 *
 * The edit field was an `<input type="text">`, which cannot hold a newline at
 * all, and `font.getPath` lays out one line — so a sign with two rows was
 * unreachable however well anything else behaved.
 *
 * The thing these tests actually protect is not "text wraps". It is that
 * **three surfaces agree**: the canvas renderer, the ink box that hit-testing
 * and the selection frame use, and `textToContours`, which is what gets CUT.
 * Each used to call `textPath` itself. Laying out in any one of them is how you
 * get text that previews centred and cuts left-aligned, so every one now goes
 * through `layoutTextLines` and these tests check the layout and the contours
 * against each other rather than against hand-written numbers.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import {
  DEFAULT_LINE_SPACING,
  getFont,
  getTextInkBox,
  layoutTextLines,
  loadFromFile,
  textAdvance,
} from "../src/core/fontManager";
import { CADDocument } from "../src/model/document";
import { TextEntity } from "../src/model/entities";
import { textToContours } from "../src/cam/textOutlines";

/**
 * The real Roboto, loaded from disk — the fixture every other text test uses.
 *
 * `initBundledFonts()` fetches over HTTP, which vitest has no server for, so it
 * yields no font and every contour assertion below would pass VACUOUSLY on an
 * empty array. The first draft of this file did exactly that: nine tests
 * "passing" against nothing.
 */
let FONT: string;

beforeAll(async () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const bytes = readFileSync(join(here, "..", "public", "fonts", "roboto-regular.woff"));
  const fakeFile = {
    name: "roboto.woff",
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  } as unknown as File;
  ({ id: FONT } = await loadFromFile(fakeFile));
});

/** The x-extent of the contours a text actually produces. */
function inkSpan(ent: TextEntity): { min: number; max: number } | null {
  const cs = textToContours(ent);
  if (cs.length === 0) return null;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const c of cs)
    for (const p of c.points) {
      min = Math.min(min, p.x);
      max = Math.max(max, p.x);
    }
  return { min, max };
}

describe("the layout seam", () => {
  it("splits on newlines and steps each row down by the spacing", () => {
    const lines = layoutTextLines(FONT, "one\ntwo\nthree", 10, "left", 1.5);
    expect(lines.map((l) => l.text)).toEqual(["one", "two", "three"]);
    expect(lines.map((l) => l.dy)).toEqual([0, -15, -30]);
    expect(lines.every((l) => l.dx === 0)).toBe(true);
  });

  it("leaves a single left-aligned line exactly where it always was", () => {
    // Every text written before #244. If this moves, every existing file moves.
    const lines = layoutTextLines(FONT, "Hello", 10);
    expect(lines).toEqual([{ text: "Hello", dx: 0, dy: 0 }]);
  });

  it("centres and right-aligns by ADVANCE width, per line", () => {
    const font = getFont(FONT);
    expect(font, "the bundled font should have loaded").toBeTruthy();
    const wide = textAdvance(font!, "wwwwww", 10);
    const thin = textAdvance(font!, "i", 10);
    expect(wide).toBeGreaterThan(thin);

    const centred = layoutTextLines(FONT, "wwwwww\ni", 10, "center");
    expect(centred[0].dx).toBeCloseTo(-wide / 2, 6);
    expect(centred[1].dx).toBeCloseTo(-thin / 2, 6);

    const right = layoutTextLines(FONT, "wwwwww\ni", 10, "right");
    expect(right[0].dx).toBeCloseTo(-wide, 6);
    expect(right[1].dx).toBeCloseTo(-thin, 6);
  });

  it("keeps a blank line as a row, so it spaces the text", () => {
    // "a\n\nb" is a deliberate gap. Dropping empty rows would close it up.
    const lines = layoutTextLines(FONT, "a\n\nb", 10, "left", 1);
    expect(lines).toHaveLength(3);
    expect(lines[2].dy).toBeCloseTo(-20, 6);
  });
});

describe("what gets cut matches the layout", () => {
  it("produces contours for every line, not just the first", () => {
    const one = new TextEntity("A", FONT, 10, { x: 0, y: 0 });
    const two = new TextEntity("A\nA", FONT, 10, { x: 0, y: 0 });
    expect(textToContours(one).length).toBeGreaterThan(0);
    // Two identical rows means twice the contours — the second row is real
    // geometry, not the first one drawn again.
    expect(textToContours(two).length).toBe(textToContours(one).length * 2);
  });

  it("drops the second row by exactly the spacing", () => {
    // Measured on the BLOCK's overall height, not per contour. A first draft
    // compared the max-y of each contour, which quietly measured the top of an
    // 'A' against the top of the COUNTER inside the 'A' below it.
    const spacing = 1.4;
    const mk = (s: string) =>
      new TextEntity(s, FONT, 10, { x: 0, y: 0 }, 0, undefined, "left", spacing);
    const heightOf = (e: TextEntity) => {
      const ys = textToContours(e).flatMap((c) => c.points.map((p) => p.y));
      return Math.max(...ys) - Math.min(...ys);
    };
    // Adding an identical row adds exactly one row pitch of height.
    expect(heightOf(mk("A\nA")) - heightOf(mk("A"))).toBeCloseTo(spacing * 10, 2);
  });

  it("centres the CUT geometry, not just the preview", () => {
    // The bug this whole seam exists to prevent: a block that previews centred
    // and cuts left-aligned. Measured on the contours themselves.
    const left = new TextEntity("wwwwww\ni", FONT, 10, { x: 0, y: 0 });
    const centred = new TextEntity("wwwwww\ni", FONT, 10, { x: 0, y: 0 }, 0, undefined, "center");

    const l = inkSpan(left);
    const c = inkSpan(centred);
    expect(l).not.toBeNull();
    expect(c).not.toBeNull();
    // Left-aligned: the block starts at the anchor and runs right.
    expect(l!.min).toBeGreaterThanOrEqual(-0.5);
    // Centred: the anchor sits in the middle of it.
    expect((c!.min + c!.max) / 2).toBeCloseTo(0, 0);
  });

  it("rotates the whole block, not each line about its own anchor", () => {
    const ent = new TextEntity("A\nA", FONT, 10, { x: 0, y: 0 }, Math.PI / 2);
    const cs = textToContours(ent);
    // At 90° the second row sits to one side in x rather than below in y, so
    // the block's x-extent must exceed a single row's height.
    const xs = cs.flatMap((c) => c.points.map((p) => p.x));
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(10);
  });
});

describe("the ink box covers the block", () => {
  it("grows downward with each line", () => {
    const one = getTextInkBox(FONT, "A", 10);
    const three = getTextInkBox(FONT, "A\nA\nA", 10);
    expect(one).not.toBeNull();
    expect(three).not.toBeNull();
    expect(three!.min.y).toBeLessThan(one!.min.y);
    // Two extra rows at the default spacing.
    expect(one!.min.y - three!.min.y).toBeCloseTo(2 * DEFAULT_LINE_SPACING * 10, 3);
  });

  it("is not fooled by the cache when only the alignment changes", () => {
    // The cache key had to grow with the new parameters. If it did not, the
    // second call here returns the first one's box and centring looks broken
    // everywhere the selection frame is drawn.
    const left = getTextInkBox(FONT, "wwwwww", 10, "left");
    const centred = getTextInkBox(FONT, "wwwwww", 10, "center");
    expect(left).not.toBeNull();
    expect(centred).not.toBeNull();
    expect(centred!.min.x).toBeLessThan(left!.min.x);
  });

  it("frames the geometry it draws, for one row and for two alike", () => {
    // The selection frame must contain the contours. The tolerance is not
    // slack: `bounds()` comes from the exact curve bbox while the contours are
    // FLATTENED, so a chord pokes a fraction of a micron outside. Measured at
    // 0.0006mm — and identical for one line and two, which is what says the gap
    // is the flattening rather than the new layout.
    const TOL = 0.01;
    for (const s of ["Two", "Two\nrows"]) {
      const ent = new TextEntity(s, FONT, 10, { x: 5, y: 50 });
      const box = ent.bounds();
      const ys = textToContours(ent).flatMap((c) => c.points.map((p) => p.y));
      expect(ys.length, `${s} produced no contours`).toBeGreaterThan(0);
      expect(box.min.y).toBeLessThanOrEqual(Math.min(...ys) + TOL);
      expect(box.max.y).toBeGreaterThanOrEqual(Math.max(...ys) - TOL);
    }
  });
});

describe("persistence", () => {
  it("round-trips align and spacing", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    doc.add(new TextEntity("a\nb", FONT, 12, { x: 3, y: 4 }, 0, undefined, "right", 1.75));

    const back = new CADDocument({ width: 10, height: 10 });
    back.restore(doc.snapshot());
    const t = back.entities.find((e): e is TextEntity => e instanceof TextEntity);
    expect(t?.text).toBe("a\nb");
    expect(t?.align).toBe("right");
    expect(t?.lineSpacing).toBeCloseTo(1.75, 9);
  });

  it("omits both at their defaults, so existing files stay byte-identical", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    doc.add(new TextEntity("plain", FONT, 12, { x: 0, y: 0 }));
    const snap = doc.snapshot().entities.find((e) => e.type === "text") as object;
    expect("align" in snap).toBe(false);
    expect("lineSpacing" in snap).toBe(false);
  });

  it("carries them through duplicate, which copy/paste uses", () => {
    const t = new TextEntity("a\nb", FONT, 12, { x: 0, y: 0 }, 0, undefined, "center", 2);
    const copy = t.duplicate();
    expect(copy.align).toBe("center");
    expect(copy.lineSpacing).toBe(2);
  });
});
