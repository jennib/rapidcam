/**
 * Typing into the toolpath list, where it is laid out: the box under the list never hides
 * the row it is about, and in a wide column the boxes stand under their headings. What the
 * typing does to the job is in test/quickEdit.test.ts and test/quickEditList.test.ts.
 */
import type { Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { expect, openDoc, test } from "./appFixture";

const PLATE = readFileSync(
  new URL("../examples/mounting-plate-cam.rcam", import.meta.url),
  "utf8",
);

interface Op {
  id: string;
  name: string;
  depth: number;
  stepdown: number;
  feedrate: number;
}
interface App {
  doc: { operations: Op[]; emitChange(): void };
}

/**
 * The example, a drill and a profile, with `n` more toolpaths on the Toolpaths tab: copies of
 * the two by turns, or of the profile only.
 */
async function longJob(page: Page, n: number, copy: "both" | "profile" = "both"): Promise<void> {
  await openDoc(page, PLATE);
  await page.locator(".rtab", { hasText: "Toolpaths" }).click();
  await page.evaluate(
    ([count, both]) => {
      const { doc } = (window as unknown as { __app: App }).__app;
      for (let i = 0; i < count; i++) {
        const from = doc.operations[both ? i % 2 : 1];
        doc.operations.push({ ...structuredClone(from), id: `x${i}`, name: `Extra ${i}` });
      }
      doc.emitChange();
    },
    [n, copy === "both"] as const,
  );
  await expect(page.locator(".tp-op-item")).toHaveCount(n + 2);
}

const ops = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __app: App }).__app.doc.operations.map((o) => ({
      name: o.name,
      depth: o.depth,
      stepdown: o.stepdown,
      feedrate: o.feedrate,
    })),
  );

const name = (page: Page, row: number) => page.locator(".tp-op-item .tp-op-name").nth(row);
const boxed = (page: Page, field: string) =>
  page.locator(`.tp-quick-box [data-field="${field}"] :is(input, select)`);
const onRow = (page: Page, row: number, field: string) =>
  page.locator(".tp-op-row").nth(row).locator(`[data-field="${field}"] :is(input, select)`);

async function toTop(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const el of document.querySelectorAll("#cambar, #cambar *, #left-dock, #left-dock *"))
      el.scrollTop = 0;
  });
}

/** The last row that can be seen whole with the list at its top. */
const lastInView = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".tp-op-item")]
      .map((row) => {
        const r = row.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + 90, r.bottom - 5);
        return !!hit && row.contains(hit);
      })
      .lastIndexOf(true),
  );

/** Would a pointer at the top and at the bottom of it land on it? */
const whole = (page: Page, sel: string) =>
  page.evaluate((s) => {
    const el = document.querySelector(s) as HTMLElement;
    const r = el.getBoundingClientRect();
    return [r.top + 4, r.bottom - 4].every((y) => {
      const hit = document.elementFromPoint(r.left + 40, y);
      return !!hit && el.contains(hit);
    });
  }, sel);

async function widen(page: Page, by: number): Promise<void> {
  const grip = await page.locator("#right-panel > .dock-width-handle").boundingBox();
  if (!grip) throw new Error("no handle on the column");
  await page.mouse.move(grip.x + grip.width / 2, 300);
  await page.mouse.down();
  await page.mouse.move(grip.x - by, 300, { steps: 6 });
  await page.mouse.up();
  // The rows move when the headings come.
  await expect(page.locator(".tp-quick-columns")).toBeVisible();
}

test("a depth typed for several goes to all of them, and one undo takes it back", async ({
  page,
}) => {
  await longJob(page, 4);
  const before = await ops(page);
  await name(page, 1).click();
  await name(page, 3).click({ modifiers: ["Control"] });
  await name(page, 5).click({ modifiers: ["Control"] });
  await boxed(page, "depth").click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("4");
  await page.keyboard.press("Enter");
  expect((await ops(page)).map((o) => o.depth)).toEqual(
    before.map((o, i) => (i % 2 ? -4 : o.depth)),
  );
  await page.keyboard.press("Control+z");
  expect(await ops(page)).toEqual(before);
  await expect(page.locator(".tp-op-active")).toHaveCount(3);
});

test("the box under the list does not hide the row it is about, wherever the panel is", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 760 });
  await longJob(page, 14);
  for (const place of ["On the right", "On the left", "Floating"]) {
    if (place !== "On the right") {
      await page.locator("#cambar .dock-move").click();
      await page.locator(".ctxmenu .fmenu-item", { hasText: place }).click();
    }
    await toTop(page);
    const at = await lastInView(page);
    // Control: there are more below it, so the box has to come up over the list.
    expect(at, place).toBeLessThan(14);
    const edge = await name(page, at).boundingBox();
    await name(page, at).click();
    await expect(page.locator(".tp-quick-box"), place).toBeVisible();
    // The list is drawn again once the press is over.
    await expect(page.locator(".tp-op-active"), place).toHaveCount(1);
    await expect.poll(() => whole(page, ".tp-op-active"), { message: place }).toBe(true);
    // Control: it was under the box, and was brought out.
    expect((await name(page, at).boundingBox())?.y ?? 0, place).toBeLessThan(edge?.y ?? 0);
    // And no rows show between the box and the buttons.
    const gap = await page.evaluate(() => {
      const top = document.querySelector(".cam-footer")?.getBoundingClientRect().top ?? 0;
      return Math.abs(top - (document.querySelector(".tp-quick-box")?.getBoundingClientRect().bottom ?? 0));
    });
    expect(gap, place).toBeLessThan(2);
    await name(page, at).click();
    await expect(page.locator(".tp-op-active"), place).toHaveCount(0);
  }
});

test("a double-click opens the toolpath though the box comes up under the second click", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 760 });
  await longJob(page, 14, "profile");
  // Where the box will have its list of tools: Chrome sends no "click" to one of those.
  const low = await lastInView(page);
  await name(page, low).click();
  const tool = await boxed(page, "tool").boundingBox();
  await page.keyboard.press("Escape");
  await name(page, low).click();
  await expect(page.locator(".tp-quick-box")).toBeHidden();
  await toTop(page);
  if (!tool) throw new Error("the box did not come up");
  const spot = { x: tool.x + 10, y: tool.y + tool.height / 2 };
  const want = await page.evaluate(
    ({ x, y }) =>
      document.elementFromPoint(x, y)?.closest(".tp-op-item")?.querySelector(".tp-op-name")
        ?.textContent ?? "no row there",
    spot,
  );
  await page.evaluate(() => {
    const w = window as unknown as { __pressed: string[] };
    w.__pressed = [];
    window.addEventListener(
      "mousedown",
      (e) => {
        const on = e.target as Element;
        w.__pressed.push(on.closest(".tp-op-item") ? "row" : on.tagName);
      },
      true,
    );
  });
  await page.mouse.dblclick(spot.x, spot.y);
  await expect(page.locator(".tp-toolpath-dialog .tp-name-input")).toHaveValue(want);
  // Control: the second press was on the list of tools and not on the row.
  expect(
    await page.evaluate(() => (window as unknown as { __pressed: string[] }).__pressed),
  ).toEqual(["row", "SELECT"]);
});

test("in a wide column the boxes stand under their headings and clear of the names", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 760 });
  await longJob(page, 2);
  await expect(page.locator(".tp-quick-columns")).toBeHidden();
  await widen(page, 360);
  for (const lang of ["English", "Deutsch", "Français", "日本語"]) {
    await page.locator(".language-menu-btn").click();
    // The last of them: the language the system is set to is named in the first row too.
    await page.locator(".lang-menu-item", { hasText: lang }).last().click();
    const at = await page.evaluate(() => {
      const box = (e: Element) => e.getBoundingClientRect();
      const row = document.querySelectorAll(".tp-op-row")[1];
      const controls = [...row.querySelectorAll(".tp-quick-cell > :is(input, select)")].map(box);
      const label = row.querySelector(".tp-op-name") as HTMLElement;
      const time = row.querySelector(".tp-op-line") as HTMLElement;
      return {
        heads: [...document.querySelectorAll(".tp-quick-columns-fields > *")].map((e) => Math.round(box(e).left)),
        boxes: controls.map((r) => Math.round(r.left)),
        nameWhole: label.scrollWidth <= label.clientWidth,
        nameClear: box(label).right <= controls[0].left,
        timeClear: box(time).left >= controls[3].right,
      };
    });
    expect(at.heads, lang).toHaveLength(4);
    expect(at.boxes, lang).toEqual(at.heads);
    expect([at.nameWhole, at.nameClear, at.timeClear], lang).toEqual([true, true, true]);
  }
});

test("in a wide column Tab goes along a row and on to the next", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 760 });
  await longJob(page, 2);
  await widen(page, 360);
  await onRow(page, 1, "stepdown").click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("1.25");
  await page.keyboard.press("Tab");
  await page.keyboard.type("650");
  await page.keyboard.press("Tab"); // the next row's tool
  await page.keyboard.press("Tab");
  await page.keyboard.type("4.5");
  await page.keyboard.press("Tab");
  const after = await ops(page);
  expect(after[1]).toMatchObject({ stepdown: 1.25, feedrate: 650 });
  expect(after[2]).toMatchObject({ depth: -4.5 });
});

test("a toolpath can be dragged while times arrive, and let go of over another's boxes", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 760 });
  await longJob(page, 2);
  await widen(page, 360);
  const names = async () => (await ops(page)).map((o) => o.name);
  const [a, b, c, d] = await names();
  const from = await name(page, 0).boundingBox();
  const to = await onRow(page, 2, "depth").boundingBox();
  if (!from || !to) throw new Error("not laid out");
  await page.mouse.move(from.x + 10, from.y + 5);
  await page.mouse.down();
  await page.mouse.move(from.x + 24, from.y + 24, { steps: 4 });
  await expect(page.locator(".tp-dragging")).toHaveCount(1);
  // What a time does when it arrives: the list is asked to draw itself again. It did, and
  // the toolpath in hand was dropped.
  await page.evaluate(() => (window as unknown as { __app: App }).__app.doc.emitChange());
  await page.waitForTimeout(100);
  await page.mouse.move(to.x + 5, to.y + to.height - 2, { steps: 8 });
  await page.waitForTimeout(100);
  await page.mouse.up();
  await expect.poll(names).toEqual([b, c, a, d]);
});
