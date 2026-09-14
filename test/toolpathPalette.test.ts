import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { opColor, syncOpColors, TP_PALETTE } from "../src/ui/camBar/opColors";
import { COLORS } from "../src/view/colors";

/**
 * The toolpath palette: what each colour means, and that it does not already
 * mean something else.
 *
 * A cutter path is drawn ON the canvas, beside the geometry, the dimensions and
 * the diff — and the same colour paints the operation's list swatch and its
 * selected row. So a palette entry that matches a colour the app already uses
 * for something else is not a matter of taste: `TP_PALETTE[0]` WAS `--accent`
 * exactly, which made the first toolpath in every document the same blue as the
 * interface's generic "this is active".
 *
 * Two guards, because two different things can go wrong.
 *
 * The first is a hard rule: no entry may BE one of those colours. The second is
 * a drift guard on the distances that remain — the palette is eight colours in
 * a space that already holds a dozen meanings, so some are close, and the point
 * is that each one is close BY A KNOWN AMOUNT. Change a colour and the table
 * below tells you what you actually did.
 */

/**
 * Colours the canvas draws SOLID and keeps: geometry, dimensions, the diff.
 * A cutter path is a thin line drawn among these and kept there too, so a
 * palette entry close to one of them is two meanings a glance apart.
 */
const PERSISTENT: Record<string, string> = {
  "--accent": "#4aa3ff",
  "--dimension": "#4ccdc9",
  "--text": "#d7dae0",
  "--text-dim": "#b0b7c3",
  "--canvas-dim": COLORS.entityConstruction,
  entity: COLORS.entity,
  entitySelected: COLORS.entitySelected,
  entityConflict: COLORS.entityConflict,
  entityUnderDefined: COLORS.entityUnderDefined,
  entityPatternStale: COLORS.entityPatternStale,
  diffAdded: COLORS.diffAdded,
  diffRemoved: COLORS.diffRemoved,
  diffChanged: COLORS.diffChanged,
  background: COLORS.background,
};

/**
 * Marks that are gone by the time you look again, or that are drawn dashed.
 * A snap glyph lasts a gesture; a drag ghost lasts a drag; a fixture is dashed
 * because it is a keep-out and not a cut. Being near one of these is liveable
 * in a way that being near a dimension is not — so they get their own, lower
 * bar rather than being left out of the guard entirely.
 */
const TRANSIENT: Record<string, string> = {
  preview: COLORS.preview,
  snapMarker: COLORS.snapMarker,
  fixture: COLORS.fixture,
  "--warn": "#c8982a",
  "--constraint-glyph": "#ffd98a",
  "--danger": "#ff5d5d",
};

const RIVALS: Record<string, string> = { ...PERSISTENT, ...TRANSIENT };

/** CIE76 ΔE — good enough to answer "would a person call these the same colour". */
function deltaE(a: string, b: string): number {
  const lin = (hex: string) => {
    const n = Number.parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
      const x = v / 255;
      return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    });
  };
  const lab = (hex: string) => {
    const [r, g, b] = lin(hex);
    const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047);
    const y = f(0.2126 * r + 0.7152 * g + 0.0722 * b);
    const z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  };
  const [l1, a1, b1] = lab(a);
  const [l2, a2, b2] = lab(b);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}

const nearestIn = (set: Record<string, string>, c: string): [string, number] =>
  Object.entries(set)
    .map(([n, h]) => [n, deltaE(c, h)] as [string, number])
    .sort((x, y) => x[1] - y[1])[0];

const nearestRival = (c: string): [string, number] => nearestIn(RIVALS, c);

describe("the toolpath palette", () => {
  it("has eight distinct colours", () => {
    expect(TP_PALETTE).toHaveLength(8);
    expect(new Set(TP_PALETTE).size).toBe(8);
    for (const c of TP_PALETTE) expect(c, `${c} is not a 6-digit hex`).toMatch(/^#[0-9a-f]{6}$/);
  });

  /**
   * The hard rule, in two parts, because two different situations are being
   * guarded.
   *
   * Against what the canvas draws solid and KEEPS, the bar is high: those marks
   * sit beside a cutter path indefinitely, and the path is the same kind of
   * thing — a thin line. Three entries used to fail this. `#4aa3ff` was
   * `--accent` exactly; `#f55a5a` was 3.3 from the red a conflicted entity is
   * drawn in; `#5ad8e0` was 8.1 from the dimension teal, which is on screen on
   * essentially every document.
   *
   * Against marks that are TRANSIENT or drawn dashed the bar is lower, and
   * deliberately so: the orange sits 9.9 from the fixture amber and that is
   * fine, because a fixture is dashed and a toolpath is not.
   */
  it("keeps clear of every colour the canvas draws solid and keeps", () => {
    for (const [i, c] of TP_PALETTE.entries()) {
      const [name, d] = nearestIn(PERSISTENT, c);
      expect(d, `TP_PALETTE[${i}] ${c} is ΔE ${d.toFixed(1)} from ${name}`).toBeGreaterThan(12);
    }
  });

  it("is at least tellable apart from the transient and dashed marks", () => {
    for (const [i, c] of TP_PALETTE.entries()) {
      const [name, d] = nearestIn(TRANSIENT, c);
      expect(d, `TP_PALETTE[${i}] ${c} is ΔE ${d.toFixed(1)} from ${name}`).toBeGreaterThan(8);
    }
  });

  /**
   * The drift guard. These are the distances as shipped; they are also written
   * into the palette's own comment, and this is what keeps the two agreeing.
   * A change here is fine — it just has to be deliberate.
   */
  it("keeps the measured distances the palette's comment claims", () => {
    const measured = TP_PALETTE.map((c) => {
      const [name, d] = nearestRival(c);
      return `${c} → ${name} ${d.toFixed(1)}`;
    });
    expect(measured).toEqual([
      "#38bdf8 → --accent 24.5",
      "#f59e42 → fixture 9.9",
      "#4cdc9a → diffAdded 24.9",
      "#e05a9f → entityConflict 38.6",
      "#b97cf5 → preview 16.4",
      "#f5e04c → snapMarker 11.6",
      "#bef264 → diffAdded 34.4",
      "#fca5a5 → entityConflict 31.8",
    ]);
  });

  /** Every entry has to be legible on the canvas it is drawn on. */
  it("reads against the canvas background", () => {
    const lum = (hex: string) => {
      const n = Number.parseInt(hex.slice(1), 16);
      const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
        const x = v / 255;
        return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const bg = lum(COLORS.background);
    for (const c of TP_PALETTE) {
      const contrast = (Math.max(lum(c), bg) + 0.05) / (Math.min(lum(c), bg) + 0.05);
      expect(contrast, `${c} is ${contrast.toFixed(1)}:1 on the canvas`).toBeGreaterThan(4.5);
    }
  });

  /**
   * The palette lives in one module now. It used to be exported from the card
   * builder and read by three files, each doing its own `[index % 8]`, which is
   * how the colour came to be a property of list position.
   */
  it("is defined in one place", () => {
    const hits = ["opItemBuilder.ts", "camHighlighter.ts", "camBackplotManager.ts"].filter((f) =>
      readFileSync(new URL(`../src/ui/camBar/${f}`, import.meta.url), "utf8").includes(
        "TP_PALETTE[",
      ),
    );
    expect(hits, "a second file indexes the palette itself").toEqual([]);
  });
});

function docWithOps(...ids: string[]): CADDocument {
  const doc = new CADDocument({ width: 200, height: 200 }, "mm");
  for (const id of ids) {
    doc.operations.push({
      id,
      name: id,
      type: "profile",
      entityIds: [],
    } as unknown as CAMOperation);
  }
  return doc;
}

describe("an operation's colour follows the operation", () => {
  it("gives the first operations the palette in list order", () => {
    const doc = docWithOps("a", "b", "c");
    syncOpColors(doc);
    expect([opColor(doc, "a"), opColor(doc, "b"), opColor(doc, "c")]).toEqual(
      TP_PALETTE.slice(0, 3),
    );
  });

  /**
   * The bug this replaces. Colours came from `TP_PALETTE[index % 8]`, so
   * dragging a toolpath up the list re-coloured every toolpath in the document
   * — the swatch you were following, the row you had selected, and the cutter
   * path on the drawing. The panel supports reordering because that is how cut
   * order is set, so this was not hypothetical.
   */
  it("keeps every colour when the operations are reordered", () => {
    const doc = docWithOps("a", "b", "c");
    syncOpColors(doc);
    const before = ["a", "b", "c"].map((id) => opColor(doc, id));

    doc.operations = [doc.operations[2], doc.operations[0], doc.operations[1]];
    syncOpColors(doc);

    expect(["a", "b", "c"].map((id) => opColor(doc, id))).toEqual(before);
  });

  it("frees a deleted operation's colour for the next one added", () => {
    const doc = docWithOps("a", "b");
    syncOpColors(doc);
    const bColor = opColor(doc, "b");

    doc.operations = doc.operations.filter((o) => o.id !== "b");
    syncOpColors(doc);
    doc.operations.push({ id: "c", name: "c", type: "profile" } as unknown as CAMOperation);
    syncOpColors(doc);

    expect(opColor(doc, "c")).toBe(bColor);
    expect(opColor(doc, "a")).toBe(TP_PALETTE[0]);
  });

  it("wraps when a document has more operations than colours", () => {
    const ids = Array.from({ length: 10 }, (_, i) => `op${i}`);
    const doc = docWithOps(...ids);
    syncOpColors(doc);
    const colors = ids.map((id) => opColor(doc, id));
    expect(new Set(colors).size).toBe(TP_PALETTE.length);
    expect(colors.slice(0, 8)).toEqual(TP_PALETTE);
  });

  /** Two documents are two colour spaces; one must not spend the other's slots. */
  it("assigns per document", () => {
    const a = docWithOps("x");
    const b = docWithOps("y");
    syncOpColors(a);
    syncOpColors(b);
    expect(opColor(a, "x")).toBe(TP_PALETTE[0]);
    expect(opColor(b, "y")).toBe(TP_PALETTE[0]);
  });
});
