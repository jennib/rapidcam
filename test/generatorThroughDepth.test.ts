import { describe, it, expect } from "vitest";
import { CADDocument } from "../src/model/document";
import { GENERATORS, runGenerator } from "../src/generators/index";
import { buildLintContext, lintDocumentFast } from "../src/cam/lint";
import { SolveCoordinator, type SolveSinks } from "../src/shell/solveCoordinator";
import { applyFile, parseRcam, serializeDoc } from "../src/io/fileio";
import type { CAMOperation } from "../src/cam/types";

/**
 * A generated cutout follows the blank it is cutting.
 *
 * `suggestOps` has always understood a depth of `"through"`, and resolved it to
 * `-doc.stockThickness` at the moment the generator ran. That number was then
 * all the operation remembered. Generate a finger box for 6mm ply, change the
 * blank to 12mm, and the cutout is still 6mm deep — the part is never cut free,
 * and the hold-down tabs the generator added itself are bridging something that
 * was never loose.
 *
 * Found by sweeping every generator through pre-flight after a stock change,
 * which is also how the severity became obvious: EVERY generator did it, and
 * `tabs-on-shallow-cut` fired on every one.
 *
 * The fix records the intent instead of the answer — `paramExprs.depth =
 * "-stock"`, the binding mechanism CAM fields already have — so nothing needs a
 * regeneration hook. Note what that means for the tests below: the job as first
 * generated is unchanged, because "-stock" evaluates to exactly the literal it
 * replaced. Only a later change to the blank behaves differently.
 */

const sinks = (): SolveSinks => ({
  publishEntityStatus: () => {},
  publishSolveStatus: () => {},
  publishPatternStaleness: () => {},
  publishDetachedDimensions: () => {},
  partsOutgrown: () => {},
  shapesStranded: () => {},
  partProblems: () => {},
  requestRender: () => {},
  pushHistory: () => {},
});

function generated(key: string, thickness: number) {
  const doc = new CADDocument({ width: 400, height: 300 });
  doc.stockThickness = thickness;
  runGenerator(doc, GENERATORS[key], {}, { createOps: true });
  const co = new SolveCoordinator(doc, sinks());
  co.run();
  return { doc, co };
}

/** Every generator that emits operations at its default parameters. */
const withOps = Object.keys(GENERATORS).filter((k) => generated(k, 6).doc.operations.length > 0);

const cutout = (ops: CAMOperation[]) => ops.find((o) => o.tabs?.enabled) ?? ops[0];

describe("a generated through-cut follows the stock thickness", () => {
  it("there are generators to sweep at all", () => {
    // The glob-resolved-to-nothing guard: `withOps` filtering to empty would
    // make every parameterised test below vacuously pass by not existing.
    expect(withOps.length).toBeGreaterThan(3);
  });

  for (const key of withOps) {
    it(`${key}: the cutout deepens when the blank does`, () => {
      const { doc, co } = generated(key, 6);
      const before = cutout(doc.operations).depth;
      expect(before, "the generator cuts through its 6mm blank").toBeCloseTo(-6, 6);

      doc.stockThickness = 12;
      co.onStockChanged();

      expect(cutout(doc.operations).depth, "still frozen at the old blank").toBeCloseTo(-12, 6);
    });

    it(`${key}: pre-flight stays clean after the change`, () => {
      // The reason this matters rather than being a tidiness point: the
      // generator adds hold-down tabs to its cutout, and a tabbed cut that no
      // longer reaches through is an ERROR.
      const { doc, co } = generated(key, 6);
      doc.stockThickness = 12;
      co.onStockChanged();
      // Said of every thread until one has been cut, whatever the blank does.
      const always = doc.operations.some((o) => o.type === "thread")
        ? ["warning:thread-starter-tool", "warning:thread-untried"]
        : [];
      expect(lintDocumentFast(buildLintContext(doc)).map((f) => `${f.severity}:${f.code}`)).toEqual(
        always,
      );
    });
  }

  it("does not bind a depth that was never 'through'", () => {
    // The control, and the one that keeps this from being "bind everything".
    // The finger box cuts a 3mm groove for its panels; that depth is a joint
    // dimension, not the stock, and tying it to the blank would deepen the
    // groove every time the material changed.
    const { doc } = generated("finger-box", 6);
    const groove = doc.operations.find((o) => o.type === "pocket");
    expect(groove, "the finger box still cuts a groove").toBeTruthy();
    expect(groove?.paramExprs?.depth).toBeUndefined();
    expect(groove?.depth).toBeCloseTo(-3, 6);
  });

  it("changes nothing about the job as first generated", () => {
    // "-stock" evaluates to exactly the literal it replaces, so this is a pure
    // widening: no existing file and no fresh generate cuts differently.
    for (const key of withOps) {
      const { doc } = generated(key, 6);
      for (const op of doc.operations) {
        if (op.paramExprs?.depth) expect(op.depth).toBeCloseTo(-6, 6);
      }
    }
  });

  it("survives a save and reopen", () => {
    // paramExprs is already a persisted field, but a binding that is dropped on
    // save would restore the exact bug on the next open — silently, since the
    // depth would still look right until the blank changed.
    const { doc } = generated("panel", 6);
    const reopened = new CADDocument(doc.canvas);
    applyFile(reopened, parseRcam(JSON.stringify(serializeDoc(doc, "through-depth"))));
    // That a binding is PRESENT, not what it spells. `depth` is clamped with
    // `-Math.abs(v)` (see OP_PARAMS), so "stock" and "-stock" drive it
    // identically — the codebase says so on `startDepth` next door. Asserting
    // the exact string would fail a rename that changes nothing, which is a
    // worse test than none.
    expect(cutout(reopened.operations).paramExprs?.depth).toBeTruthy();

    const co = new SolveCoordinator(reopened, sinks());
    co.run();
    reopened.stockThickness = 12;
    co.onStockChanged();
    expect(cutout(reopened.operations).depth).toBeCloseTo(-12, 6);
  });
});
