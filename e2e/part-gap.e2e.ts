/* biome-ignore-all lint/suspicious/noExplicitAny: reads untyped app internals */
import { DEFAULTS } from "../src/cam/types";
import { serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { expect, openDoc, test } from "./appFixture";

/**
 * Two parts, moved together with the mouse. test/partGap.test.ts proves the rule;
 * this is the wiring it cannot see: the pointer reaching it, the hint line, and the
 * marks being made, drawn and taken away again as the drawing changes.
 */

function twoParts(): string {
  const doc = new CADDocument({ width: 300, height: 200 }, "mm");
  doc.stockThickness = 12;
  const a = doc.add(new RectEntity({ x: 40, y: 60 }, { x: 100, y: 110 }));
  const b = doc.add(new RectEntity({ x: 150, y: 75 }, { x: 200, y: 125 }));
  doc.operations.push({
    ...DEFAULTS,
    id: "op1",
    name: "Cut out",
    type: "profile",
    side: "outside",
    entityIds: [a.id, b.id],
    diameter: 6.35,
    depth: -6,
    finishPass: false,
  } as never);
  return JSON.stringify(serializeDoc(doc, "two-parts"));
}

test("a part dragged to its neighbour stops one cut away, and is marked when it doesn't", async ({
  page,
}) => {
  await openDoc(page, twoParts());

  const right = () =>
    page.evaluate(() => {
      const rects = (window as any).__app.doc.entities.filter((e: any) => e.type === "rectangle");
      const b = rects[1].bounds();
      return { x: b.min.x, y: b.min.y };
    });
  const marks = () =>
    page.evaluate(() => (window as any).__app.renderer.cutMarks.map((m: any) => m.label));
  const px = (x: number, y: number) =>
    page.evaluate(
      ([wx, wy]) => {
        const app = (window as any).__app;
        const s = app.view.worldToScreen({ x: wx, y: wy });
        const r = document.querySelector("canvas")!.getBoundingClientRect();
        return { x: s.x + r.left, y: s.y + r.top };
      },
      [x, y],
    );
  /** By the bottom edge, clear of its corners and middle. */
  const drag = async (dx: number, dy: number, drop = true) => {
    const at = await right();
    const from = await px(at.x + 14, at.y);
    const to = await px(at.x + 14 + dx, at.y + dy);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 4 });
    if (drop) await page.mouse.up();
  };

  // Asked for edge to edge.
  await drag(-50, -15, false);
  await expect(page.getByText("One cut apart (6.35 mm)")).toBeVisible();
  await page.mouse.up();
  const held = await right();
  expect(held.x).toBeCloseTo(106.35, 3);
  expect(held.y).toBeCloseTo(60, 3);
  expect(await marks()).toEqual([]);

  // Ctrl, once the drag is under way, puts it where the pointer is.
  await drag(-4, 0, false);
  await page.keyboard.down("Control");
  const p = await px(held.x + 14 - 4, held.y + 1);
  await page.mouse.move(p.x, p.y);
  await page.mouse.up();
  await page.keyboard.up("Control");
  expect((await right()).x).toBeLessThan(104);
  await expect.poll(async () => (await marks())[0] ?? "").toMatch(/^Too close to cut: .*needs 6\.35 mm$/);

  await page.keyboard.press("Control+z");
  await expect.poll(marks).toEqual([]);
  expect((await right()).x).toBeCloseTo(106.35, 3);
});
