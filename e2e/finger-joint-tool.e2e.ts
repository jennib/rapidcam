/* biome-ignore-all lint/suspicious/noExplicitAny: reads untyped app internals */
import { test, expect, openDoc } from "./appFixture";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { serializeDoc } from "../src/io/fileio";

function twoPanels(): string {
  const doc = new CADDocument({ width: 200, height: 200 }, "mm");
  doc.stockThickness = 6;
  doc.add(new RectEntity({ x: 40, y: 80 }, { x: 140, y: 180 })); // base
  doc.add(new RectEntity({ x: 40, y: 10 }, { x: 140, y: 60 })); // wall
  return JSON.stringify(serializeDoc(doc, "panels"));
}

/**
 * The real gesture, end to end: palette button → click the wall's edge →
 * click the base's edge → both outlines take the comb; the form edits it; the
 * tool's own right-click menu appears; Delete removes the joint and undo
 * brings it back. The unit specs drive the same edits without a canvas, so
 * they cannot see a click that never reaches the tool, a menu the app's own
 * menu shadows, or a Delete the Select tool's command eats first.
 */
test("click two edges to join them, edit, right-click, delete, undo", async ({ page }) => {
  await openDoc(page, twoPanels());
  const toPx = (w: { x: number; y: number }) =>
    page.evaluate((p) => {
      const app = (window as any).__app;
      const s = app.view.worldToScreen(p);
      const r = app.canvas.getBoundingClientRect();
      return { x: s.x + r.left, y: s.y + r.top };
    }, w);
  const state = () =>
    page.evaluate(() => {
      const doc = (window as any).__app.doc;
      return {
        joints: doc.fingerJoints.map((j: any) => [j.a.edgeKey, j.b.edgeKey, j.fingerW]),
        problems: doc.fingerJointProblems.size,
        outline: doc.entities.filter((e: any) => e.type === "rectangle").map((e: any) => e.outlinePoints().length),
      };
    });

  await page.locator('#toolpalette [data-tip="Finger Joint"]').click();
  await expect(page.getByTestId("fj-status")).toHaveText(/Click an edge/);

  const wallTop = await toPx({ x: 90, y: 60 });
  const baseBottom = await toPx({ x: 90, y: 80 });
  await page.mouse.move(wallTop.x, wallTop.y);
  await page.mouse.click(wallTop.x, wallTop.y);
  await expect(page.getByTestId("fj-status")).toHaveText(/Now click the edge it joins/);
  await page.mouse.move(baseBottom.x, baseBottom.y);
  await page.mouse.click(baseBottom.x, baseBottom.y);

  let s = await state();
  expect(s.joints).toEqual([["mid_t", "mid_b", 6]]);
  expect(s.problems).toBe(0);
  for (const n of s.outline) expect(n).toBeGreaterThan(4);

  // The form edits the selected joint.
  const fw = page.getByTestId("fj-fingerW");
  await fw.fill("10");
  await fw.press("Enter");
  s = await state();
  expect(s.joints[0][2]).toBe(10);

  // Right-click on the joint: the tool's menu, not the app's.
  await page.mouse.click(baseBottom.x, baseBottom.y, { button: "right" });
  const menu = page.locator(".ctxmenu:visible");
  await expect(menu).toHaveCount(1);
  await expect(menu).toContainText("Swap Sides");
  await expect(menu).toContainText("Bake");
  await page.keyboard.press("Escape");

  // Delete removes the JOINT, not the panels; undo brings it back.
  await page.mouse.click(baseBottom.x, baseBottom.y);
  await page.keyboard.press("Delete");
  s = await state();
  expect(s.joints).toEqual([]);
  expect(s.outline).toEqual([4, 4]);
  await page.keyboard.press("Control+z");
  await expect.poll(async () => (await state()).joints.length).toBe(1);
});
