/**
 * Add/Edit Toolpath where it is laid out: in the Toolpaths panel, beside the drawing it asks
 * for shapes from, with Apply in the window wherever that panel is, and nothing cut off.
 */
import type { Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { StorageKeys } from "../src/core/storageKeys";
import { expect, openDoc, test } from "./appFixture";

const example = (name: string) =>
  readFileSync(new URL(`../examples/${name}.rcam`, import.meta.url), "utf8");
const PLATE = example("mounting-plate-cam");

type Spot = { x: number; y: number };
interface App {
  doc: {
    entities: { selected: boolean }[];
    bounds(): { min: Spot; max: Spot };
  };
  view: {
    scale: number;
    tx: number;
    width: number;
    worldOnScreen: (p: Spot) => Spot;
  };
  tools: { active: { id: string } };
}

const form = (page: Page) => page.locator("#cambar > .tp-toolpath-dialog");
const tab = (page: Page, name: string) => page.locator(".rtab", { hasText: name }).click();

async function open(page: Page, rcam = PLATE): Promise<void> {
  await openDoc(page, rcam);
  await tab(page, "Toolpaths");
}

async function edit(page: Page, i: number): Promise<void> {
  await page.locator(".tp-op-item").nth(i).locator(".tp-op-name").dblclick({ position: { x: 6, y: 8 } });
  await expect(form(page)).toBeVisible();
}

/** Where a point of the drawing is on the page. */
const at = (page: Page, x: number, y: number) =>
  page.evaluate(
    (p) => {
      const s = (window as unknown as { __app: App }).__app.view.worldOnScreen(p);
      const r = document.querySelector("#scene")!.getBoundingClientRect();
      return { x: s.x + r.left, y: s.y + r.top };
    },
    { x, y },
  );

const applyInView = (page: Page) =>
  page.evaluate(() => {
    const b = document.querySelector("#cambar .tp-apply-btn") as HTMLElement;
    const r = b.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return r.height > 0 && r.bottom <= window.innerHeight && b.contains(hit);
  });

test("the form takes the list's place and leaves the drawing free", async ({ page }) => {
  await open(page);
  await edit(page, 1);
  await expect(page.locator(".cam-gen-btn")).toBeHidden();
  await expect(page.locator(".tp-op-item").first()).toBeHidden();
  const [f, canvas] = await Promise.all([
    form(page).boundingBox(),
    page.locator("#scene").boundingBox(),
  ]);
  expect(f!.x).toBeGreaterThanOrEqual(canvas!.x + canvas!.width - 1);
  await page.keyboard.press("Escape");
  await expect(form(page)).toHaveCount(0);
  await expect(page.locator(".cam-gen-btn")).toBeVisible();
});

test("shapes are picked from the drawing, but not from behind the Design tab", async ({ page }) => {
  await open(page);
  await page.locator(".cam-add-strip button").click();
  const rows = page.locator(".tp-picked-row");
  await expect(rows).toHaveCount(0);

  await tab(page, "Design");
  await expect(form(page)).toBeHidden();
  const hole = await at(page, 44, 40); // the edge of a hole
  await page.mouse.click(hole.x, hole.y);
  // Control: that click does pick the hole, for the Design tab.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __app: App }).__app.doc.entities.filter((e) => e.selected).length,
      ),
    )
    .toBe(1);
  // The keyboard is the drawing's there.
  await page.keyboard.press("Escape");
  await page.keyboard.press("l");
  expect(
    await page.evaluate(() => (window as unknown as { __app: App }).__app.tools.active.id),
  ).toBe("line");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  await tab(page, "Toolpaths");
  await expect(form(page)).toBeVisible();
  await expect(rows).toHaveCount(0);
  const again = await at(page, 44, 40);
  await page.mouse.click(again.x, again.y);
  await expect(rows).toHaveCount(1);
  await page.locator("#cambar .tp-apply-btn").click();
  await expect(page.locator(".tp-op-item")).toHaveCount(3);
});

test("Apply is in the window wherever the panel is", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 680 });
  await open(page);
  await edit(page, 1);
  expect(await applyInView(page)).toBe(true);
  for (const place of ["Floating", "On the left"]) {
    await page.locator("#cambar .dock-move").click();
    await page.locator(".ctxmenu .fmenu-item", { hasText: place }).click();
    expect(await applyInView(page), place).toBe(true);
  }
});

test("a floating panel near the bottom ends at the window's edge", async ({ page }) => {
  await page.addInitScript(
    (key) =>
      localStorage.setItem(
        key,
        JSON.stringify({ panels: { cambar: { place: "float", left: 300, top: 300 } } }),
      ),
    StorageKeys.panelLayout,
  );
  await openDoc(page, PLATE);
  await expect(page.locator("#float-dock > #cambar")).toBeVisible();
  await edit(page, 1);
  // Control: the form is longer than what is left of the window.
  const long = await page.evaluate(
    () => document.querySelector("#cambar .tp-dialog-body")!.scrollHeight > window.innerHeight - 300,
  );
  expect(long).toBe(true);
  expect(await applyInView(page)).toBe(true);
});

test("a drawing the wider column would cut off is fitted while the form is up", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 760 });
  await open(page, example("nested-sheet"));
  // As far to the right as it can be and still be seen whole.
  const look = () =>
    page.evaluate(() => {
      const { view, doc } = (window as unknown as { __app: App }).__app;
      const right = view.worldOnScreen(doc.bounds().max).x;
      return { scale: view.scale, tx: view.tx, seen: right <= view.width, spare: view.width - right };
    });
  const spare = (await look()).spare;
  await page.evaluate((dx) => {
    (window as unknown as { __app: App }).__app.view.tx += dx;
  }, spare - 4);
  const before = await look();
  expect(before.seen).toBe(true);

  await edit(page, 0);
  const during = await look();
  expect(during.seen).toBe(true);
  expect(during.tx).not.toBe(before.tx);
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await look()).tx).toBe(before.tx);
  expect((await look()).scale).toBe(before.scale);
});

for (const language of ["English", "Deutsch"])
  for (const name of ["mounting-plate-cam", "laser-coaster", "relief-medallion"])
    test(`nothing in the form is cut off, for any type of toolpath (${name}, ${language})`, async ({
      page,
    }) => {
      await open(page, example(name));
      if (language !== "English") {
        await page.locator(".language-menu-btn").click();
        await page.locator(".lang-menu-item", { hasText: language }).click();
      }
      await edit(page, 0);
      const { types, bad } = await page.evaluate(() => {
        const f = document.querySelector("#cambar .tp-toolpath-dialog") as HTMLElement;
        const body = f.querySelector(".tp-dialog-body") as HTMLElement;
        const type = f.querySelector('[data-testid="op-type-select"]') as HTMLSelectElement;
        const pen = document.createElement("canvas").getContext("2d")!;
        const out: string[] = [];
        const kinds = [...type.options].map((o) => o.value);
        for (const kind of kinds) {
          type.value = kind;
          type.dispatchEvent(new Event("change", { bubbles: true }));
          for (const more of f.querySelectorAll<HTMLElement>(
            ".tp-dialog-section:not(.tp-section-open) > .tp-disclosure",
          ))
            if (more.style.display !== "none") more.click();
          if (body.scrollWidth > body.clientWidth) out.push(`${kind}: scrolls sideways`);
          for (const b of f.querySelectorAll<HTMLElement>("button"))
            if (b.offsetWidth && b.scrollWidth > b.clientWidth + 1)
              out.push(`${kind}: button ${b.textContent}`);
          for (const s of f.querySelectorAll<HTMLSelectElement>(".tp-field > select")) {
            if (!s.offsetWidth) continue;
            pen.font = getComputedStyle(s).font;
            for (const o of s.options)
              if (pen.measureText(o.text).width > s.clientWidth - 18) out.push(`${kind}: ${o.text}`);
          }
        }
        return { types: kinds.length, bad: [...new Set(out)] };
      });
      expect(types).toBeGreaterThanOrEqual(4);
      expect(bad).toEqual([]);
    });
