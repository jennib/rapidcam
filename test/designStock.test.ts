// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { t } from "../src/i18n";
import { CADDocument } from "../src/model/document";
import { DesignStock, stockLine } from "../src/ui/designStock";

/**
 * The stock on the Design tab reads the document; it holds no copy of the
 * numbers. So the test changes the document and reads the line back.
 */
describe("stockLine", () => {
  it("states the box as width × height × thickness in mm", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    doc.stockThickness = 12.5;
    const line = stockLine(doc) ?? "";
    expect(line).toContain("12.5");
    expect(line).toContain("mm");
    expect(line).toMatch(/\d+(\.\d+)? × \d+(\.\d+)? × 12\.5 mm/);
  });

  it("rounds to two decimals and drops trailing zeros", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    doc.stockThickness = 10.0004;
    expect(stockLine(doc)).toMatch(/× 10 mm$/);
  });

  it("gives no size for rotary stock, which Project Settings describes instead", () => {
    // The same rotary setup the laser rotary tests use: a rotary machine kind
    // with a diameter makes the stock a cylinder.
    const doc = new CADDocument({ width: 200, height: 251 });
    doc.machineKind = "mill-rotary";
    doc.rotary = { axisWord: "A", diameter: 80, wrapAxis: "y" };
    expect(doc.stock.kind).toBe("cylinder");
    expect(stockLine(doc)).toBeNull();
  });
});

describe("DesignStock", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("sits directly before the Properties panel, and its link is labelled", () => {
    const column = document.createElement("div");
    const anchor = document.createElement("aside");
    column.appendChild(anchor);
    document.body.appendChild(column);

    new DesignStock(anchor, new CADDocument({ width: 200, height: 150 }));

    const block = column.querySelector<HTMLElement>(".design-stock");
    expect(block?.nextElementSibling).toBe(anchor);
    expect(block?.querySelector<HTMLElement>(".design-stock-link")?.title).toBe(
      t("panels.stockChange"),
    );
  });
});
