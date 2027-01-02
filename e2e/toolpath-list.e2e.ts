/**
 * The toolpath list where it is laid out: Generate and Add stay in the window however long
 * the job, a row is two short lines, and its depth is never the part that gets cut off.
 */
import type { Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { expect, openDoc, test } from "./appFixture";

const PLATE = readFileSync(
  new URL("../examples/mounting-plate-cam.rcam", import.meta.url),
  "utf8",
);

interface App {
  doc: {
    displayUnit: string;
    operations: Record<string, unknown>[];
    emitChange(): void;
  };
}

/** The example with `n` more toolpaths, on the Toolpaths tab. */
async function longJob(page: Page, n: number): Promise<void> {
  await openDoc(page, PLATE);
  await page.locator(".rtab", { hasText: "Toolpaths" }).click();
  await page.evaluate((count) => {
    const { doc } = (window as unknown as { __app: App }).__app;
    for (let i = 0; i < count; i++)
      doc.operations.push({ ...structuredClone(doc.operations[1]), id: `x${i}`, name: `Extra ${i}` });
    doc.emitChange();
  }, n);
}

const rows = (page: Page) => page.locator(".tp-op-item");

/** Is all of it in the window, and is it what the pointer would hit? */
const inView = (page: Page, sel: string) =>
  page.evaluate((s) => {
    const el = document.querySelector(s) as HTMLElement;
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight && el.contains(hit);
  }, sel);

test("Generate and Add stay in view in a small window, with a long list and settings open", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 680 });
  await longJob(page, 12);
  await expect(rows(page)).toHaveCount(14);
  // Control: the list is longer than its place, so something had to give.
  const spare = await page.evaluate(() => {
    const c = document.querySelector(".cam-content") as HTMLElement;
    return c.scrollHeight - c.clientHeight;
  });
  expect(spare).toBeGreaterThan(200);
  for (const s of [".cam-gen-btn", ".cam-add-strip button"]) expect(await inView(page, s), s).toBe(true);

  // Scrolled to the end, and then with Project Settings open above it.
  await page.evaluate(() => {
    const c = document.querySelector(".cam-content") as HTMLElement;
    c.scrollTop = c.scrollHeight;
  });
  for (const s of [".cam-gen-btn", ".cam-add-strip button"]) expect(await inView(page, s), s).toBe(true);
  await page.locator("#settingsbar .settings-toggle").click();
  await expect(page.locator("#settingsbar .settings-content")).toBeVisible();
  for (const s of [".cam-gen-btn", ".cam-add-strip button"]) expect(await inView(page, s), s).toBe(true);
});

test("floating or on the left, Generate is still in the window", async ({ page }) => {
  await longJob(page, 12);
  for (const place of ["Floating", "On the left"]) {
    await page.locator("#cambar .dock-move").click();
    await page.locator(".ctxmenu .fmenu-item", { hasText: place }).click();
    expect(await inView(page, ".cam-gen-btn"), place).toBe(true);
  }
});

test("a row is two lines and shows its whole depth, in inches and in German too", async ({
  page,
}) => {
  await longJob(page, 1);
  const measure = () =>
    page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>(".tp-op-item")].map((r) => {
        const d = r.querySelector(".tp-op-depth") as HTMLElement;
        const box = d.getBoundingClientRect();
        const row = r.getBoundingClientRect();
        const time = r.querySelector(".tp-op-time")?.getBoundingClientRect();
        return {
          height: r.offsetHeight,
          text: d.textContent,
          clipped: d.scrollWidth > d.clientWidth + 1 || box.right > row.right,
          overTime: !!time && box.right > time.left,
        };
      }),
    );
  const good = async (text: RegExp) => {
    const m = await measure();
    expect(m).toHaveLength(3);
    for (const r of m) {
      expect(r.text).toMatch(text);
      expect(r.height).toBeLessThan(56);
      expect(r).toMatchObject({ clipped: false, overTime: false });
    }
  };
  await good(/^1[01] mm deep$/);
  await page.evaluate(() => {
    const { doc } = (window as unknown as { __app: App }).__app;
    doc.displayUnit = "in";
    doc.emitChange();
  });
  await good(/ in deep$/);
  await page.locator(".language-menu-btn").click();
  await page.locator(".lang-menu-item", { hasText: "Deutsch" }).click();
  await good(/ in tief$/);
});

test("a click brings a path forward, a double-click opens the toolpath", async ({ page }) => {
  await longJob(page, 0);
  const name = rows(page).nth(1).locator(".tp-op-name");
  await name.click();
  await expect(rows(page).nth(1)).toHaveClass(/tp-op-active/);
  await expect(page.locator(".tp-dialog")).toHaveCount(0);
  // Longer than a double-click takes, or two single clicks are one.
  await page.waitForTimeout(700);
  await name.click(); // and back
  await expect(rows(page).nth(1)).not.toHaveClass(/tp-op-active/);
  await page.waitForTimeout(700);

  await name.dblclick();
  await expect(page.locator(".tp-dialog")).toBeVisible();
  await expect(page.locator(".tp-dialog input").first()).toHaveValue(/./);
});

test("a row's buttons show when it is pointed at, and cannot be hit before", async ({ page }) => {
  await longJob(page, 0);
  await page.mouse.move(400, 300);
  const state = () =>
    page.evaluate(() => {
      const b = document.querySelector(".tp-op-item .tp-icon-del") as HTMLElement;
      const r = b.getBoundingClientRect();
      const svgs = [...(b.closest(".tp-op-item")?.querySelectorAll(".tp-icon-btn svg") ?? [])];
      return {
        opacity: getComputedStyle(b).opacity,
        hit: b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)),
        // The eye had no size and was drawn at none.
        icons: svgs.map((s) => Math.round(s.getBoundingClientRect().width)),
      };
    });
  expect(await state()).toMatchObject({ opacity: "0", hit: false });
  await rows(page).first().hover();
  // Waited for: Firefox can answer before it has drawn the row as pointed at.
  await expect.poll(state).toEqual({ opacity: "1", hit: true, icons: [13, 13, 13, 13] });
});
