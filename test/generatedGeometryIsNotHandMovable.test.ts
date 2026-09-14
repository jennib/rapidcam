import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { regenerateStockPlacedFeatures } from "../src/generators/index";
import { applyFile, parseRcam } from "../src/io/fileio";
import { CADDocument, controlledEntityIds } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import { makeLinearPattern } from "../src/model/patterns";
import { computeEntityDofStatus, solve } from "../src/solver/solver";

/**
 * Geometry a feature or a pattern regenerates must not be movable by hand.
 *
 * The DOF analysis already treats it as `defined` rather than loose, and that is
 * RIGHT — a generator owns its output, so a freshly inserted gear should not
 * render blue just because no constraint holds it. What was wrong is that the
 * editor disagreed with that claim: the geometry dragged and nudged freely, the
 * move stuck, and the next regenerate threw it away without a word.
 *
 * Measured on `clamped-toolplate` before the fix:
 *
 *     as loaded           clamp at x = 12
 *     after a hand move   x = 17
 *     stock height +20    x = 12   <- the move is simply gone
 *
 * So the move was never real. Accepting a gesture that a later, unrelated action
 * silently discards is worse than refusing it, because nothing tells the user
 * which of the two positions the machine will cut.
 *
 * The status bar made it worse by reading "Fully constrained ✓" throughout: the
 * badge is derived from per-entity status, so a document whose only free
 * geometry belongs to a feature reported no loose geometry at all while
 * `solve()` reported `dof: 8`.
 *
 * The fix is one shared definition of "controlled", used by BOTH the DOF status
 * and the movability gate, so the two cannot drift apart again — which is the
 * defect class this repo keeps meeting.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function loadExample(name: string): CADDocument {
  const f = parseRcam(readFileSync(join(repoRoot, "examples", name), "utf8"));
  const doc = new CADDocument(f.canvas);
  applyFile(doc, f);
  return doc;
}

describe("generated geometry is not movable by hand", () => {
  it("refuses to move a clamp the generator owns, but not the part beside it", () => {
    const doc = loadExample("clamped-toolplate.rcam");
    const clamp = doc.entities.find((e) => e.id === "ent-clamp-left-clamp")!;
    const pocket = doc.entities.find((e) => e.id === "ent-pocket")!;

    expect(clamp, "fixture: the example should carry a generated clamp").toBeDefined();
    expect(doc.isMovable(clamp)).toBe(false);
    // The control. Without it, an `isMovable` that returned false for everything
    // would pass the assertion above and mean nothing.
    expect(doc.isMovable(pocket)).toBe(true);
  });

  it("is why: a regenerate discards a hand-move without saying so", () => {
    // The behaviour that makes the refusal correct rather than merely cautious.
    // If this ever stops being true — if a generator learns to keep a manual
    // offset — the refusal should be revisited, and this test is where that
    // conversation starts.
    const doc = loadExample("clamped-toolplate.rcam");
    const clamp = doc.entities.find((e) => e.id === "ent-clamp-left-clamp") as RectEntity;
    const startX = clamp.p0.x;

    clamp.p0.x += 5;
    expect(clamp.p0.x).toBe(startX + 5);

    doc.stockRect = { ...doc.stockRect!, height: doc.stockRect!.height + 20 };
    expect(regenerateStockPlacedFeatures(doc)).toBe(true);

    const after = doc.entities.find((e) => e.id === "ent-clamp-left-clamp") as RectEntity;
    expect(after.p0.x, "the hand-move survived a regenerate").toBe(startX);
  });

  it("uses ONE definition of controlled, shared with the DOF status", () => {
    // The point of the fix. Two copies of "which entities does a feature own"
    // is exactly how the editor and the DOF badge came to disagree.
    const doc = loadExample("clamped-toolplate.rcam");
    const controlled = controlledEntityIds(doc);

    expect([...controlled].sort()).toEqual(
      ["ent-clamp-left-clamp", "ent-clamp-right-clamp"].sort(),
    );

    const status = computeEntityDofStatus(doc, solve(doc));
    for (const id of controlled) {
      expect(status.get(id), `${id} is controlled, so the DOF pass must call it defined`).toBe(
        "defined",
      );
      expect(doc.isMovable(doc.entities.find((e) => e.id === id)!)).toBe(false);
    }
  });

  it("covers pattern instances too, and leaves the pattern SOURCE alone", () => {
    // A pattern regenerates its copies the same way a generator regenerates its
    // output, so a hand-moved copy is discarded the same way. The source is
    // ordinary geometry the user drew and must stay movable.
    const doc = new CADDocument({ width: 200, height: 200 }, "mm");
    const source = doc.add(new CircleEntity({ x: 50, y: 50 }, 5, "ent-source"));
    const copyA = doc.add(new CircleEntity({ x: 80, y: 50 }, 5, "ent-copy-a"));
    const copyB = doc.add(new CircleEntity({ x: 110, y: 50 }, 5, "ent-copy-b"));
    // Through the real factory, so the fixture cannot drift from the shape the
    // app actually writes.
    doc.patterns.push(
      makeLinearPattern(
        [source.id],
        [[copyA.id], [copyB.id]],
        { countX: 3, countY: 1, spacingX: 30, spacingY: 0 },
      ),
    );

    expect(doc.isMovable(copyA)).toBe(false);
    expect(doc.isMovable(copyB)).toBe(false);
    expect(doc.isMovable(source), "the pattern source is geometry the user drew").toBe(true);
  });

  it("still refuses a locked or `fixed` entity, and still allows a plain one", () => {
    // The behaviour that existed before this change, pinned so the new clause
    // cannot quietly replace it rather than adding to it.
    const doc = new CADDocument({ width: 200, height: 200 }, "mm");
    const plain = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 50, y: 40 }, "ent-plain"));
    const locked = doc.add(new RectEntity({ x: 60, y: 10 }, { x: 100, y: 40 }, "ent-locked"));
    locked.locked = true;

    expect(doc.isMovable(plain)).toBe(true);
    expect(doc.isMovable(locked)).toBe(false);
  });
});
