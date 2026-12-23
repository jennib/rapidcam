// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { selectionBounds } from "../src/core/transform";
import { t } from "../src/i18n";
import { CADDocument } from "../src/model/document";
import { CircleEntity, LineEntity } from "../src/model/entities";
import { Clipboard } from "../src/shell/clipboard";
import { type CommandContext, command, runCommand } from "../src/shell/commands";
import {
  overlapsStock,
  planFitToStock,
  stockAlignDelta,
} from "../src/tools/stockPlacement";
import { PropertiesBar } from "../src/ui/propertiesBar";

/**
 * Putting the selection on the STOCK, not the sheet.
 *
 * The panel's old "Fit to canvas" / "Center" measured from `doc.canvas`. With
 * the stock filling the sheet (the default these tests used to share) the two
 * answers are the same point and every test agrees with the bug — see the
 * stock-vs-sheet note in tools/stockPlacement.ts. So every fixture here puts
 * the blank somewhere that is NOT the sheet's centre: a 300×250 sheet with a
 * 200×150 blank whose corner is at (20, 30). Sheet centre (150, 125), stock
 * centre (120, 105).
 */

const STOCK = { x: 20, y: 30, width: 200, height: 150 };
const STOCK_CX = 120;
const STOCK_CY = 105;

/** A doc whose blank sits off-centre on its sheet, with one selected circle well off the blank. */
function offsetDoc(): { doc: CADDocument; circle: CircleEntity } {
  const doc = new CADDocument({ width: 300, height: 250 }, "mm");
  doc.stockRect = { ...STOCK };
  const circle = new CircleEntity({ x: 400, y: -200 }, 10);
  circle.selected = true;
  doc.add(circle);
  return { doc, circle };
}

function mount(doc: CADDocument): { host: HTMLElement; pushes: () => number } {
  let pushes = 0;
  const host = document.createElement("div");
  document.body.appendChild(host);
  new PropertiesBar(
    host,
    doc,
    () => {
      pushes++;
    },
    () => {},
    () => {},
    () => true,
  );
  doc.emitChange();
  return { host, pushes: () => pushes };
}

function buttonTitled(host: HTMLElement, title: string): HTMLButtonElement {
  const b = [...host.querySelectorAll("button")].find((x) => x.title === title);
  if (!b) throw new Error(`no button titled ${title}`);
  return b as HTMLButtonElement;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("the maths", () => {
  const b = { min: { x: 0, y: 0 }, max: { x: 40, y: 20 } };

  it("aligns each edge and centreline to the stock's, not the origin's", () => {
    expect(stockAlignDelta(b, STOCK, "left")).toEqual({ x: 20, y: 0 });
    expect(stockAlignDelta(b, STOCK, "right")).toEqual({ x: 220 - 40, y: 0 });
    expect(stockAlignDelta(b, STOCK, "bottom")).toEqual({ x: 0, y: 30 });
    // Y is up: "top" is the far edge, max.y.
    expect(stockAlignDelta(b, STOCK, "top")).toEqual({ x: 0, y: 180 - 20 });
    expect(stockAlignDelta(b, STOCK, "centerH")).toEqual({ x: STOCK_CX - 20, y: 0 });
    expect(stockAlignDelta(b, STOCK, "centerV")).toEqual({ x: 0, y: STOCK_CY - 10 });
    expect(stockAlignDelta(b, STOCK, "center")).toEqual({ x: STOCK_CX - 20, y: STOCK_CY - 10 });
  });

  it("fits uniformly to the tighter axis, inside the margin", () => {
    // 40×20 into 180×130 (200×150 less 10 each side): width limits, ×4.5.
    const plan = planFitToStock(b, STOCK, 10)!;
    expect(plan.scale).toBeCloseTo(4.5, 9);
    // Scaled about b.min to 180×90, then centred on the stock.
    expect(0 + 180 / 2 + plan.d.x).toBeCloseTo(STOCK_CX, 9);
    expect(0 + 90 / 2 + plan.d.y).toBeCloseTo(STOCK_CY, 9);
  });

  it("refuses what cannot be fitted rather than producing Infinity", () => {
    const flat = { min: { x: 0, y: 5 }, max: { x: 40, y: 5 } };
    expect(planFitToStock(flat, STOCK, 10)).toBeNull();
    expect(planFitToStock(b, STOCK, 100)).toBeNull(); // margin eats the 150mm height
  });

  it("knows when a drawing missed the blank", () => {
    expect(overlapsStock({ min: { x: 300, y: 300 }, max: { x: 400, y: 400 } }, STOCK)).toBe(false);
    expect(overlapsStock({ min: { x: 210, y: 170 }, max: { x: 400, y: 400 } }, STOCK)).toBe(true);
    // Touching an edge is not overlapping: there is no material under it.
    expect(overlapsStock({ min: { x: 220, y: 30 }, max: { x: 300, y: 100 } }, STOCK)).toBe(false);
  });
});

describe("the Properties panel's ALIGN TO STOCK section", () => {
  it("Center puts the selection on the stock's centre, not the sheet's", () => {
    const { doc, circle } = offsetDoc();
    const { host, pushes } = mount(doc);
    buttonTitled(host, t("properties.centerOnStockTip")).click();
    expect(circle.center.x).toBeCloseTo(STOCK_CX, 9);
    expect(circle.center.y).toBeCloseTo(STOCK_CY, 9);
    expect(pushes()).toBe(1);
  });

  it("Center pushes no undo step when it is already centred", () => {
    const { doc, circle } = offsetDoc();
    circle.center = { x: STOCK_CX, y: STOCK_CY };
    const { host, pushes } = mount(doc);
    buttonTitled(host, t("properties.centerOnStockTip")).click();
    expect(pushes()).toBe(0);
  });

  it("Fit & Center fills the stock less the margin and centres on it", () => {
    const { doc, circle } = offsetDoc();
    const { host } = mount(doc);
    buttonTitled(host, t("properties.fitToStockTip")).click();
    // 200×150 less 10mm each side → 180×130; a circle is limited by the 130.
    expect(circle.radius).toBeCloseTo(65, 6);
    expect(circle.center.x).toBeCloseTo(STOCK_CX, 6);
    expect(circle.center.y).toBeCloseTo(STOCK_CY, 6);
  });

  it("each edge button lands the matching edge on the stock's", () => {
    const expected: Record<string, (b: ReturnType<typeof selectionBounds>) => number[]> = {
      left: (b) => [b!.min.x, STOCK.x],
      right: (b) => [b!.max.x, STOCK.x + STOCK.width],
      bottom: (b) => [b!.min.y, STOCK.y],
      top: (b) => [b!.max.y, STOCK.y + STOCK.height],
      centerH: (b) => [(b!.min.x + b!.max.x) / 2, STOCK_CX],
      centerV: (b) => [(b!.min.y + b!.max.y) / 2, STOCK_CY],
    };
    for (const [mode, pick] of Object.entries(expected)) {
      document.body.innerHTML = "";
      const { doc } = offsetDoc();
      const { host } = mount(doc);
      const btn = host.querySelector(`button[data-stock-align="${mode}"]`) as HTMLButtonElement;
      expect(btn, mode).not.toBeNull();
      btn.click();
      const [got, want] = pick(selectionBounds(doc.selected));
      expect(got, mode).toBeCloseTo(want, 9);
    }
  });
});

describe("the right-click commands", () => {
  function ctxFor(doc: CADDocument): { ctx: CommandContext; pushes: () => number; flashes: string[] } {
    let pushes = 0;
    const flashes: string[] = [];
    const push = () => {
      pushes++;
    };
    const ctx = {
      doc,
      clipboard: new Clipboard(doc, { pushHistory: push, solve: () => {} }),
      pushHistory: push,
      undo: () => {},
      solve: () => {},
      lastSolveConverged: () => true,
      flash: (m: string) => flashes.push(m),
      staleCount: () => 0,
      regenerateStalePatterns: () => {},
      deleteSelection: () => {},
      fitView: () => {},
      fitSelection: () => {},
      cutPart: () => {},
      previewSink: () => {},
    } as CommandContext;
    return { ctx, pushes: () => pushes, flashes };
  }

  it("Center on Stock centres, and says so instead of pushing when there is nothing to do", () => {
    const { doc, circle } = offsetDoc();
    const { ctx, pushes, flashes } = ctxFor(doc);
    runCommand(command("center-on-stock"), ctx);
    expect(circle.center).toEqual({ x: STOCK_CX, y: STOCK_CY });
    expect(pushes()).toBe(1);

    runCommand(command("center-on-stock"), ctx);
    expect(pushes()).toBe(1);
    expect(flashes).toEqual([t("commandMsgs.alreadyOnStock")]);
  });

  it("Fit to Stock scales and centres on the blank", () => {
    const { doc, circle } = offsetDoc();
    const { ctx } = ctxFor(doc);
    runCommand(command("fit-to-stock"), ctx);
    expect(circle.radius).toBeCloseTo(65, 6);
    expect(circle.center.x).toBeCloseTo(STOCK_CX, 6);
    expect(circle.center.y).toBeCloseTo(STOCK_CY, 6);
  });

  it("moves the whole imported drawing as one, keeping its shape", () => {
    // A DXF arrives as many entities; they must move by one delta, not each
    // to the centre on its own.
    const doc = new CADDocument({ width: 300, height: 250 }, "mm");
    doc.stockRect = { ...STOCK };
    const a = new LineEntity({ x: 500, y: 500 }, { x: 540, y: 500 });
    const b = new LineEntity({ x: 500, y: 520 }, { x: 540, y: 520 });
    for (const e of [a, b]) {
      e.selected = true;
      doc.add(e);
    }
    runCommand(command("center-on-stock"), ctxFor(doc).ctx);
    const bounds = selectionBounds(doc.selected)!;
    expect((bounds.min.x + bounds.max.x) / 2).toBeCloseTo(STOCK_CX, 9);
    expect((bounds.min.y + bounds.max.y) / 2).toBeCloseTo(STOCK_CY, 9);
    expect(b.a.y - a.a.y).toBeCloseTo(20, 9);
    expect(a.b.x - a.a.x).toBeCloseTo(40, 9);
  });

  it("is offered on right-click only with something selected", () => {
    const { doc } = offsetDoc();
    const { ctx } = ctxFor(doc);
    expect(command("center-on-stock").visible!(ctx)).toBe(true);
    doc.clearSelection();
    expect(command("center-on-stock").visible!(ctx)).toBe(false);
    expect(command("fit-to-stock").visible!(ctx)).toBe(false);
  });
});
