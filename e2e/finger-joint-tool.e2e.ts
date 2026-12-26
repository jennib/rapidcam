/* biome-ignore-all lint/suspicious/noExplicitAny: reads untyped app internals */
import { test, expect, openDoc } from "./appFixture";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { defaultJointSettings } from "../src/model/fingerJoint";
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

/**
 * The panel opens under the toolbars, 96px down. Its stylesheet cap was the
 * whole window height, so on a laptop-height window the footer — Done, and the
 * Swap / Reverse / Bake / Remove buttons — sat below the bottom of the screen
 * and the panel had to be dragged up to reach them. Layout only exists in a
 * real browser, so this is an e2e (happy-dom has none).
 */
test("the panel fits a short window: its buttons stay on screen, the settings scroll", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 620 });
  await openDoc(page, twoPanels());
  await page.locator('#toolpalette [data-tip="Finger Joint"]').click();
  const panel = page.locator(".fj-panel");
  await expect(panel).toBeVisible();

  const measure = () =>
    page.evaluate(() => {
      const p = document.querySelector(".fj-panel") as HTMLElement;
      const body = p.querySelector(".tp-dialog-body") as HTMLElement;
      const ids = ["fj-swap", "fj-reverse", "fj-bake", "fj-remove"];
      const done = [...p.querySelectorAll("button")].find((b) => /Done/.test(b.textContent ?? "")) as HTMLElement;
      const buttons = [...ids.map((id) => p.querySelector(`[data-testid="${id}"]`) as HTMLElement), done];
      return {
        win: window.innerHeight,
        panelBottom: p.getBoundingClientRect().bottom,
        buttonBottoms: buttons.map((b) => b.getBoundingClientRect().bottom),
        // CONTROL: the settings really are taller than the room they get, or
        // "everything fits" would pass on a window tall enough not to matter.
        bodyOverflows: body.scrollHeight > body.clientHeight + 1,
      };
    });

  let m = await measure();
  expect(m.bodyOverflows, "the settings don't overflow at this size: the test proves nothing").toBe(true);
  expect(m.panelBottom).toBeLessThanOrEqual(m.win);
  for (const b of m.buttonBottoms) expect(b).toBeLessThanOrEqual(m.win);

  // Dragged lower, it shrinks to fit again instead of running off the bottom.
  const hdr = await panel.locator(".tp-dialog-header").boundingBox();
  await page.mouse.move(hdr!.x + 40, hdr!.y + 10);
  await page.mouse.down();
  await page.mouse.move(hdr!.x + 40, hdr!.y + 130, { steps: 5 });
  await page.mouse.up();
  m = await measure();
  expect(m.panelBottom).toBeLessThanOrEqual(m.win);
  for (const b of m.buttonBottoms) expect(b).toBeLessThanOrEqual(m.win);
});

/**
 * A stock 0.025 in thick, where 0.25 was meant, left both panels with plain edges and
 * not a word. The unit specs hold what is said; this holds that the app draws it.
 */
test("a joint that cannot be drawn is marked on the drawing until it can be", async ({ page }) => {
  const doc = new CADDocument({ width: 300, height: 380 }, "in");
  doc.stockThickness = 0.635;
  const a = doc.add(new RectEntity({ x: 50, y: 50 }, { x: 100.8, y: 334 }));
  const b = doc.add(new RectEntity({ x: 151.6, y: 50 }, { x: 202.4, y: 334 }));
  doc.fingerJoints.push({
    id: "fj",
    fingerW: 12.7,
    gapW: 12.7,
    borderW: 6.35,
    allowance: 0.127,
    depthA: 0.635,
    depthB: 0.635,
    depthFromSheet: true,
    fillet: "dogbone",
    filletR: 1.5875,
    a: { entityId: a.id, edgeKey: "mid_r" },
    b: { entityId: b.id, edgeKey: "mid_l" },
  });
  await openDoc(page, JSON.stringify(serializeDoc(doc, "thin stock")));

  /** The colour halfway between the middle and the end of each jointed edge, clear of the words. */
  const edgeColours = () =>
    page.evaluate(() => {
      const app = (window as any).__app;
      const dpr = window.devicePixelRatio || 1;
      return [100.8, 151.6].map((x) => {
        const s = app.view.worldToScreen({ x, y: 270 });
        const d = app.canvas.getContext("2d").getImageData(Math.round(s.x * dpr), Math.round(s.y * dpr), 1, 1).data;
        return d[0] > 180 && d[1] < 130 && d[2] < 130 ? "warned" : "plain";
      });
    });
  await expect.poll(edgeColours).toEqual(["warned", "warned"]);

  await page.evaluate(() => {
    const app = (window as any).__app;
    app.doc.stockThickness = 6.35;
    app.doc.syncJoints();
    app.doc.emitChange();
  });
  await expect.poll(edgeColours).toEqual(["plain", "plain"]);
});

/**
 * From the joint to its toolpath with one click: the button is in reach on a short window,
 * the toolpath is in the list, and it opens in the toolpath form like any other.
 */
test("Cut out these parts adds a toolpath that opens and edits like any other", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 620 });
  const doc = new CADDocument({ width: 200, height: 200 }, "mm");
  doc.stockThickness = 6;
  const a = doc.add(new RectEntity({ x: 40, y: 80 }, { x: 140, y: 180 }));
  const b = doc.add(new RectEntity({ x: 40, y: 10 }, { x: 140, y: 60 }));
  doc.fingerJoints.push({
    id: "fj",
    ...defaultJointSettings("mm", 6),
    a: { entityId: b.id, edgeKey: "mid_t" },
    b: { entityId: a.id, edgeKey: "mid_b" },
  });
  doc.syncJoints();
  await openDoc(page, JSON.stringify(serializeDoc(doc, "joined")));
  await page.locator('#toolpalette [data-tip="Finger Joint"]').click();
  const cut = page.getByTestId("fj-cutOut");
  await expect(cut).toHaveText("Cut out these 2 parts");
  const box = await cut.boundingBox();
  const panel = await page.locator(".fj-panel").boundingBox();
  expect(box!.y + box!.height).toBeLessThanOrEqual(620);
  // A line of its own, the width of the form.
  expect(box!.width).toBeGreaterThan(panel!.width * 0.8);
  await cut.click();
  await expect(cut).toBeHidden();
  await expect(page.getByTestId("fj-cutOut-note")).toHaveText("Cut out by toolpath: Joined parts (3mm End Mill)");

  await page.keyboard.press("Escape");
  await page.locator(".fj-panel").getByRole("button", { name: "Done" }).click();
  await page.locator(".rtab", { hasText: "Toolpaths" }).click();
  const row = page.locator(".tp-op-item .tp-op-name", { hasText: "Joined parts" });
  await expect(row).toHaveCount(1);
  await row.dblclick({ position: { x: 6, y: 8 } });
  await expect(page.locator(".tp-toolpath-dialog")).toBeVisible();
});
