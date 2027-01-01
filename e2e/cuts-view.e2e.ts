/**
 * The cuts under the drawing, in the real app: the slider, turning the view with the mouse,
 * picking and drawing while it is turned, and Simulate.
 *
 * What the slider remembers and when the app may move it is test/cutsView.test.ts; how the
 * material is drawn is cuts-layer.e2e.ts. This is that the two are wired to a page: a real
 * mouse, real layout, the real worker. In Firefox too, which the user works in.
 */
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, openDoc, showCuts, test } from "./appFixture";

const PLATE = readFileSync("examples/mounting-plate-cam.rcam", "utf8");
const TWO_SIDED = readFileSync("examples/flip-spacer-block.rcam", "utf8");
const ROUND = readFileSync("examples/rotary-spiral-dowel.rcam", "utf8");

/** One at a time: each works out a whole job, and two at once starve this machine. */
test.describe.configure({ mode: "default" });

interface App {
  doc: { entities: { type: string; selected: boolean }[]; cutsView: unknown };
  tools: { active: { id: string }; activate: (id: string) => void };
  view: { turned: boolean; worldOnScreen: (p: { x: number; y: number }) => Spot };
  renderer: { under: { amount: number; drawing: number } | null };
}
type Spot = { x: number; y: number };

const slider = (page: Page) => page.locator(".cuts-field input");
const state = (page: Page) =>
  page.evaluate(() => {
    const { doc, tools, view, renderer } = (window as unknown as { __app: App }).__app;
    return {
      tool: tools.active.id,
      shapes: doc.entities.length,
      selected: doc.entities.filter((e) => e.selected).map((e) => e.type),
      turned: view.turned,
      drawing: renderer.under?.drawing ?? 1,
      kept: doc.cutsView,
    };
  });

/** Where a point of the drawing is on the page, however the view is turned. */
async function at(page: Page, x: number, y: number): Promise<Spot> {
  return page.evaluate(
    (p) => {
      const s = (window as unknown as { __app: App }).__app.view.worldOnScreen(p);
      const r = document.querySelector("#scene")!.getBoundingClientRect();
      return { x: s.x + r.left, y: s.y + r.top };
    },
    { x, y },
  );
}

async function drag(page: Page, from: Spot, to: Spot, button: "left" | "right"): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down({ button });
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up({ button });
}

/** How bright the page is around a point: the drawing and the material as they are seen. */
async function light(page: Page, p: Spot): Promise<number> {
  const png = await page.screenshot({ clip: { x: p.x - 2, y: p.y - 2, width: 4, height: 4 } });
  return page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, c.width, c.height);
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) sum += data[i] + data[i + 1] + data[i + 2];
    return sum / (data.length / 4) / 3;
  }, `data:image/png;base64,${png.toString("base64")}`);
}

test("the slider brings the cuts in under the drawing", async ({ page }) => {
  await openDoc(page, PLATE);
  await expect(slider(page)).toHaveValue("0");
  await expect(page.locator(".cuts-layer")).toHaveCount(0); // nothing is worked out for nobody
  const wood = await at(page, 163, 118); // no line or label there
  const bare = await light(page, wood);
  await showCuts(page, 70);
  // The material fades in, so one look can catch it half way.
  await expect.poll(async () => (await light(page, wood)) - bare).toBeGreaterThan(30);
  // In the groove round the plate it is darker than the board beside it.
  expect((await light(page, wood)) - (await light(page, await at(page, 150, 75)))).toBeGreaterThan(20);
  expect((await state(page)).kept).toEqual({ show: 0.7 });
});

test("the toolpath picked in the list is shown over the material at 100%", async ({ page }) => {
  await openDoc(page, PLATE);
  await page.locator(".rtab", { hasText: "Toolpaths" }).click();
  await showCuts(page, 100);
  /** How many pixels of the drawing have each toolpath's colour. */
  const painted = () =>
    page.evaluate(() => {
      const c = document.querySelector("#scene") as HTMLCanvasElement;
      const { data } = c.getContext("2d")!.getImageData(0, 0, c.width, c.height);
      return [...document.querySelectorAll<HTMLElement>(".tp-op-item .tp-badge-path")].map((b) => {
        const [r, g, bl] = getComputedStyle(b).backgroundColor.match(/\d+/g)!.map(Number);
        let n = 0;
        for (let i = 0; i < data.length; i += 4)
          if (
            data[i + 3] > 200 &&
            Math.abs(data[i] - r) + Math.abs(data[i + 1] - g) + Math.abs(data[i + 2] - bl) < 12
          )
            n++;
        return n;
      });
    });
  // None picked: the finished part and no lines.
  expect(await painted()).toEqual([0, 0]);
  const rows = page.locator(".tp-op-item");
  for (const i of [0, 1]) {
    await rows.nth(i).locator(".tp-op-name").click();
    await expect(rows.nth(i)).toHaveClass(/tp-op-active/);
    await expect.poll(async () => (await painted())[i]).toBeGreaterThan(100);
    expect((await painted())[1 - i]).toBe(0);
    await page.waitForTimeout(700); // or the next click is a double one
  }
  // Clicked again, it goes.
  await rows.nth(1).locator(".tp-op-name").click();
  await expect.poll(painted).toEqual([0, 0]);
});

test("a shape drawn with the slider at 100% can be seen, and stays", async ({ page }) => {
  await openDoc(page, PLATE);
  await showCuts(page, 100);
  const before = await state(page);
  expect(before.drawing).toBe(0); // the finished part and no lines
  await page.evaluate(() => (window as unknown as { __app: App }).__app.tools.activate("circle"));
  await expect(slider(page)).toHaveValue("25");
  for (const [x, y] of [
    [85, 65],
    [105, 65],
  ]) {
    const p = await at(page, x, y);
    await page.mouse.click(p.x, p.y);
  }
  expect((await state(page)).shapes).toBe(before.shapes + 1);
  await page.evaluate(() => (window as unknown as { __app: App }).__app.tools.activate("select"));
  const off = await at(page, -12, 8);
  await page.mouse.click(off.x, off.y);
  const after = await state(page);
  expect(after).toMatchObject({ selected: [], drawing: 1, kept: { show: 1 } });
});

test("a right-button drag turns the view, and shapes can still be picked", async ({ page }) => {
  await openDoc(page, PLATE);
  const middle = await at(page, 85, 65);
  await drag(page, middle, { x: middle.x + 90, y: middle.y - 130 }, "right");
  expect((await state(page)).turned).toBe(true);
  // The material comes in with the turn, or there would be nothing to see depth by.
  await expect(slider(page)).toHaveValue("60");
  await expect(page.locator(".cuts-layer")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".context-menu, .ctx-menu")).toHaveCount(0);
  // The rim of the hole at (40, 90), 4 mm in radius.
  const rim = await at(page, 44, 90);
  await page.mouse.click(rim.x, rim.y);
  expect((await state(page)).selected).toEqual(["circle"]);

  await page.locator(".cuts-turn").click();
  await expect.poll(async () => (await state(page)).turned).toBe(false);
  await expect(slider(page)).toHaveValue("0");
});

test("picking a drawing tool goes back to the top view, unless that is switched off", async ({
  page,
}) => {
  await openDoc(page, PLATE);
  const turn = async () => {
    await page.locator(".cuts-turn").click();
    await expect.poll(async () => (await state(page)).turned).toBe(true);
    await page.waitForTimeout(500); // the turn is animated
  };
  const pick = (id: string) =>
    page.evaluate((t) => (window as unknown as { __app: App }).__app.tools.activate(t), id);
  await turn();
  await pick("line");
  await expect.poll(async () => (await state(page)).turned).toBe(false);
  await pick("select");

  await page.getByRole("button", { name: "View", exact: true }).click();
  await page.locator(".fmenu-item:visible", { hasText: "Top View When Drawing" }).click();
  await turn();
  await pick("line");
  await page.waitForTimeout(500);
  expect((await state(page)).turned).toBe(true);
});

test("Simulate plays the job at 100% and gives the slider back", async ({ page }) => {
  await openDoc(page, PLATE);
  await showCuts(page, 30);
  await page.locator(".cuts-play").click();
  const row = page.locator(".cuts-player");
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(slider(page)).toHaveValue("100");
  await expect(page.locator(".cuts-cutter")).toContainText("⌀");
  const line = page.locator(".cuts-line");
  await expect.poll(async () => Number(await line.inputValue())).toBeGreaterThan(5);

  // Another toolpath, while it plays: it goes there and plays on.
  const list = page.locator(".cuts-pick");
  const last = await list.locator("option").last().getAttribute("value");
  await list.selectOption(last!);
  await expect(list).toHaveValue(last!);
  const there = Number(await line.inputValue());
  await expect.poll(async () => Number(await line.inputValue())).toBeGreaterThan(there);

  await row.locator(".cuts-close").click();
  await expect(row).toBeHidden();
  await expect(slider(page)).toHaveValue("30");
});

test("a two-sided job is turned over with its buttons", async ({ page }) => {
  await openDoc(page, TWO_SIDED);
  await showCuts(page, 60);
  const [a, b] = [0, 1].map((i) => page.locator(".cuts-sides button").nth(i));
  await expect(b).toBeVisible();
  const corner = await at(page, 5, 5);
  await b.click();
  await expect(b).toHaveAttribute("aria-pressed", "true");
  await page.waitForTimeout(700); // the part goes round
  expect(Math.abs((await at(page, 5, 5)).x - corner.x)).toBeGreaterThan(50); // mirrored
  await a.click();
  await page.waitForTimeout(700);
  const back = await at(page, 5, 5);
  expect(Math.hypot(back.x - corner.x, back.y - corner.y)).toBeLessThan(1);
});

test("round stock rolls up into the bar, and the flat drawing goes out", async ({ page }) => {
  await openDoc(page, ROUND);
  await showCuts(page, 60);
  await expect(page.locator("#scene")).toHaveCSS("opacity", "1");
  await page.locator(".cuts-turn").click();
  await expect(page.locator("#scene")).toHaveCSS("opacity", "0");
  await expect(page.locator(".cuts-layer")).toBeVisible();
  await page.locator(".cuts-turn").click();
  await expect(page.locator("#scene")).toHaveCSS("opacity", "1");
});

test("nothing of the bar covers anything else, or the drawing, at any width", async ({ page }) => {
  await openDoc(page, TWO_SIDED); // the most there is in it: the A and B buttons too
  await showCuts(page, 60);
  await page.locator(".cuts-play").click();
  await expect(page.locator(".cuts-player")).toBeVisible({ timeout: 30_000 });
  for (const width of [1024, 1200, 1500]) {
    await page.setViewportSize({ width, height: 760 });
    const { boxes, bar, drawing } = await page.evaluate(() => {
      const box = (el: Element) => {
        const { left, top, right, bottom } = el.getBoundingClientRect();
        return { name: el.className || el.tagName, left, top, right, bottom };
      };
      const all = ".cuts-turn, .cuts-field, .cuts-sides, .cuts-banana, .cuts-play, .cuts-player > *";
      return {
        boxes: [...document.querySelectorAll(all)].map(box),
        bar: box(document.querySelector(".cuts-control")!),
        drawing: box(document.querySelector("#scene")!),
      };
    });
    expect(boxes.length, "control: it is all there").toBeGreaterThanOrEqual(9);
    expect(bar.top, `under the drawing at ${width}`).toBeGreaterThanOrEqual(drawing.bottom - 1);
    boxes.forEach((a, i) => {
      expect(a.right - a.left, `${a.name} at ${width}`).toBeGreaterThan(10);
      expect(a.left, `${a.name} at ${width}`).toBeGreaterThanOrEqual(bar.left);
      expect(a.right, `${a.name} at ${width}`).toBeLessThanOrEqual(bar.right + 1);
      for (const b of boxes.slice(i + 1)) {
        const wide = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const high = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        expect(wide > 1 && high > 1, `${a.name} over ${b.name} at ${width}`).toBe(false);
      }
    });
  }
});
