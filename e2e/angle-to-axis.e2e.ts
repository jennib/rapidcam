/**
 * Placing a VISIBLE angle-from-horizontal dimension with the dimension tool.
 *
 * The X axis is not selectable geometry — it is named by the dimension type —
 * so there is no second thing to click for it. Picking a line and clicking open
 * space dimensions that line's LENGTH, the way Fusion and SolidWorks read one
 * selected entity; TAB during placement moves to the other thing a single line
 * can be dimensioned for, its angle from horizontal. That mirrors the Tab this
 * tool already uses to move a circle between radius and diameter.
 *
 * The status-bar hint advertises the Tab, since a gesture nobody can discover
 * is not a feature.
 */
import { expect, openDoc, test } from "./appFixture";
import { CADDocument } from "../src/model/document";
import { makeDimension } from "../src/model/dimensions";
import { LineEntity } from "../src/model/entities";
import { serializeDoc } from "../src/io/fileio";
import type { Page } from "@playwright/test";

function doc(): string {
  const d = new CADDocument({ width: 200, height: 150 }, "mm");
  d.add(new LineEntity({ x: 20, y: 20 }, { x: 80, y: 80 })); // 45°
  // A separate pair, well clear of the first dimension's arc, for the
  // does-the-flag-reset half of the test.
  d.add(new LineEntity({ x: 120, y: 100 }, { x: 190, y: 100 }));
  d.add(new LineEntity({ x: 120, y: 100 }, { x: 120, y: 145 }));
  return JSON.stringify(serializeDoc(d, "angle-axis"));
}

async function toPx(page: Page, mm: [number, number]) {
  return page.evaluate(([x, y]) => {
    const app = (window as any).__app;
    const p = app.view.worldToScreen({ x, y });
    const r = app.canvas.getBoundingClientRect();
    return { x: r.left + p.x, y: r.top + p.y };
  }, mm);
}
const click = async (page: Page, mm: [number, number]) => {
  const p = await toPx(page, mm);
  await page.mouse.click(p.x, p.y);
};
const dims = (page: Page) =>
  page.evaluate(() =>
    (window as any).__app.doc.dimensions.map((d: any) => ({ t: d.type, v: d.value })),
  );

test("live: pick a line then open space to dimension its angle from horizontal", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openDoc(page, doc());
  await page.locator('button.tool-btn[data-tip^="Dimension"]').click();

  await click(page, [50, 50]); // midpoint of the 45° line
  await click(page, [95, 20]); // open space → that line, on its own
  // One selected line defaults to its LENGTH; Tab is the only route to its
  // angle, so the hint has to say so.
  await expect(page.locator("#statusbar")).toContainText(/tab/i);
  await expect(page.locator("#statusbar")).toContainText(/angle from horizontal/i);

  await page.keyboard.press("Tab");
  await click(page, [80, 35]); // place it

  const placed = await dims(page);
  expect(placed).toHaveLength(1);
  expect(placed[0].t).toBe("angle-x");
  expect(placed[0].v).toBeCloseTo(45, 1); // degrees

  // The flag must not stick: a second run of the same gesture, on a different
  // line, must produce that line's angle rather than repeating the first.
  await click(page, [155, 100]); // midpoint of the horizontal line
  await click(page, [170, 135]); // open space → that line, on its own
  await page.keyboard.press("Tab");
  await click(page, [175, 125]); // place

  const after = await dims(page);
  expect(after).toHaveLength(2);
  expect(after[1].t).toBe("angle-x");
  expect(after[1].v, "measures ITS line, not the first one").toBeCloseTo(0, 1);
});

test("live: without Tab, the same gesture places that line's LENGTH", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openDoc(page, doc());
  await page.locator('button.tool-btn[data-tip^="Dimension"]').click();

  await click(page, [155, 100]); // midpoint of the 70mm horizontal line
  await click(page, [170, 135]); // open space
  await click(page, [175, 125]); // place — no Tab

  const placed = await dims(page);
  expect(placed).toHaveLength(1);
  expect(placed[0].t).toBe("horizontal");
  expect(placed[0].v).toBeCloseTo(70, 1); // the line's own length
});

test("live: a number typed into it is degrees in an inch drawing", async ({ page }) => {
  const d = new CADDocument({ width: 200, height: 150 }, "in");
  const line = d.add(new LineEntity({ x: 20, y: 60 }, { x: 80, y: 60 }));
  d.addDimension(makeDimension("angle-x", { entities: [line.id], value: 0, offset: 20 }));
  await openDoc(page, JSON.stringify(serializeDoc(d, "angle-inches")));

  const input = page.locator("input.dim-edit");
  const enter = async (text: string) => {
    await page.evaluate(() => {
      const app = (window as any).__app;
      app.openDimEditor(app.doc.dimensions[0]);
    });
    await input.fill(text);
    await input.press("Enter");
    await expect(input).toHaveCount(0);
  };
  const direction = () =>
    page.evaluate(() => {
      const l = (window as any).__app.doc.entities.find((e: any) => e.type === "line");
      return (Math.atan2(l.b.y - l.a.y, l.b.x - l.a.x) * 180) / Math.PI;
    });

  // It was stored as 762 (30 x 25.4), which points the line at 42.
  await enter("30");
  expect((await dims(page))[0].v).toBe(30);
  expect(await direction()).toBeCloseTo(30, 3);

  await enter("lean = -20");
  expect((await dims(page))[0].v).toBe(-20);
  expect(await direction()).toBeCloseTo(-20, 3);

  await enter("lean * 2");
  expect((await dims(page))[0].v).toBe(-40);
  expect(await direction()).toBeCloseTo(-40, 3);
});
