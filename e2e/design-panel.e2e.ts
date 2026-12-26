/**
 * The Design tab: fields line up, groups fold, and the layers are part of the Design Tree.
 *
 * Measured on the page, because happy-dom lays nothing out. Also in Firefox
 * (playwright.config.ts), which lines up a grid and draws form controls its own way.
 */
/* biome-ignore-all lint/suspicious/noExplicitAny: reads untyped app internals */
import type { Page } from "@playwright/test";
import { StorageKeys } from "../src/core/storageKeys";
import { serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity, TextEntity } from "../src/model/entities";
import { expect, openDoc, test } from "./appFixture";

const TREE = "#layersbar";

/** A laser job: three layers, one of them locked with a long name, and one for clamps. */
function design(): string {
  const doc = new CADDocument({ width: 200, height: 150 }, "mm");
  doc.machineKind = "laser";
  doc.layers[0].name = "Outline";
  doc.layers[0].laser = { kind: "cut", feedrate: 300, laserPower: 90, laserPasses: 2 };
  doc.layers.push(
    {
      id: "eng",
      name: "Engraving of the front panel",
      color: "#3b82f6",
      visible: true,
      locked: true,
    },
    {
      id: "clamps",
      name: "Clamps",
      color: "#f5c542",
      visible: true,
      locked: false,
      fixture: true,
      fixtureHeight: 20,
    },
  );
  doc.add(new RectEntity({ x: 10, y: 10 }, { x: 90, y: 60 }));
  doc.add(new TextEntity("SHOP", "roboto-regular", 20, { x: 20, y: 100 }));
  for (let i = 0; i < 30; i++)
    doc.add(new CircleEntity({ x: 5 + i * 6, y: 140 }, 2)).layerId = "eng";
  return JSON.stringify(serializeDoc(doc, "design-panel"));
}

const select = (page: Page, type: string) =>
  page.evaluate((t) => {
    const doc = (window as any).__app.doc;
    for (const e of doc.entities) e.selected = false;
    doc.entities.find((e: any) => e.type === t).selected = true;
    doc.emitChange();
  }, type);

const layers = (page: Page) =>
  page.evaluate(() => JSON.parse(JSON.stringify((window as any).__app.doc.layers)));

for (const locale of ["en", "de", "fr", "ja"]) {
  test(`every field of a shape starts and ends at the same place (${locale})`, async ({ page }) => {
    await page.addInitScript(
      ([key, value]) => localStorage.setItem(key, value),
      [StorageKeys.locale, locale],
    );
    await page.setViewportSize({ width: 1400, height: 900 });
    await openDoc(page, design());
    for (const type of ["rectangle", "text"]) {
      await select(page, type);
      const at = await page.evaluate(() => {
        const edges = (selector: string, side: "left" | "right") => [
          ...new Set(
            [...document.querySelectorAll<HTMLElement>(`#propertiesbar ${selector}`)]
              .filter((el) => el.offsetWidth > 0)
              .map((el) => Math.round(el.getBoundingClientRect()[side])),
          ),
        ];
        const cut = [
          ...document.querySelectorAll<HTMLInputElement>("#propertiesbar .props-field input"),
        ]
          .filter((el) => el.offsetWidth > 0 && el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.value);
        const panel = document.querySelector("#propertiesbar")!.getBoundingClientRect();
        return {
          rows: document.querySelectorAll("#propertiesbar .props-field").length,
          fields: edges(".props-field > :is(input, select, textarea)", "left"),
          wide: edges(".props-field > :is(select, textarea)", "right"),
          units: edges(".props-field > .props-unit", "left"),
          labels: edges(".props-field > span:first-of-type", "right"),
          panel: panel.right,
          cut,
        };
      });
      expect(at.rows).toBeGreaterThan(5);
      expect(at.fields).toHaveLength(1);
      expect(at.wide).toHaveLength(1);
      expect(at.units).toHaveLength(1);
      expect(Math.max(...at.labels)).toBeLessThanOrEqual(at.fields[0]);
      expect(at.wide[0]).toBeLessThanOrEqual(at.panel);
      expect(at.cut).toEqual([]);
    }
  });
}

test("a group folds with a click, and is still folded after a restart", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openDoc(page, design());
  await select(page, "rectangle");
  const group = page.locator("#propertiesbar .props-section", { hasText: "Rectangle" }).first();
  const title = group.locator("> .props-section-title");
  await expect(group.locator(".props-field").first()).toBeVisible();
  await expect(page.getByText("Bounding box")).toBeHidden();

  await title.click();
  await expect(group.locator(".props-field").first()).toBeHidden();
  await page.locator("#propertiesbar button", { hasText: "Transform" }).click();
  await expect(page.getByText("Bounding box")).toBeVisible();

  await page.goto("about:blank"); // or the same address would not load again
  await openDoc(page, design());
  await select(page, "rectangle");
  await expect(title).toBeVisible();
  await expect(group.locator(".props-field").first()).toBeHidden();
  await expect(page.getByText("Bounding box")).toBeVisible();
});

test("a layer is one row, with its whole name, and unfolds to its objects", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openDoc(page, design());
  const rows = page.locator(`${TREE} .layer-row`);
  await expect(rows).toHaveCount(3);
  await expect(page.locator(`${TREE} .tree-item`)).toHaveCount(0);

  const cut = await page
    .locator(`${TREE} .layer-row .tree-label`)
    .evaluateAll(
      (els) =>
        els.filter((e) => e.scrollWidth > e.clientWidth || e.scrollHeight > e.clientHeight + 1)
          .length,
    );
  expect(cut).toBe(0);

  // Picking a shape does not scroll the column away from Properties.
  const column = page.locator('.rtab-content[data-panel="draw"]');
  await rows.nth(1).locator(".tree-arrow").click();
  await expect(page.locator(`${TREE} .tree-item`)).toHaveCount(30);
  await column.evaluate((el) => {
    el.scrollTop = 0;
  });
  await page.evaluate(() => {
    const doc = (window as any).__app.doc;
    for (const e of doc.entities) e.selected = false;
    doc.entities.at(-1).selected = true;
    doc.emitChange();
  });
  await expect(page.locator(`${TREE} .tree-item.selected`)).toHaveCount(1);
  expect(await column.evaluate((el) => el.scrollTop)).toBe(0);
});

test("a layer's button works straight after a number was typed beside it", async ({ page }) => {
  // The press takes the focus off the field, which commits it, which redraws the list. The
  // button that was pressed must still be there when it is let go.
  await page.setViewportSize({ width: 1400, height: 900 });
  await openDoc(page, design());
  const power = page.locator(`${TREE} .layer-beam-row input`).first();
  await power.click();
  await power.fill("55");
  const eye = (await page
    .locator(`${TREE} .layer-row`)
    .nth(1)
    .locator(".tree-action-btn[title*='ide']")
    .first()
    .boundingBox())!;
  await page.mouse.move(eye.x + eye.width / 2, eye.y + eye.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(80); // as long as a finger rests on the button
  await page.mouse.up();
  await expect
    .poll(async () => (await layers(page)).map((l: any) => l.visible))
    .toEqual([true, false, true]);
  expect((await layers(page))[0].laser.laserPower).toBe(55);
  await expect(
    page.locator(`${TREE} .layer-row`).nth(1).locator(".tree-action-btn.off"),
  ).toHaveCount(1);
});

test("Tab goes from one laser setting to the next", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openDoc(page, design());
  const fields = page.locator(`${TREE} .layer-beam-row input`);
  await fields.first().click();
  await fields.first().fill("70");
  await page.keyboard.press("Tab");
  await expect.poll(async () => (await layers(page))[0].laser.laserPower).toBe(70);
  await expect(fields.nth(1)).toBeFocused();
});

test("Ctrl+B takes the tree to the left, open, and leaves the Toolpaths tab in front", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openDoc(page, design());
  await page.locator('.rtab[data-tab="cam"]').click();
  await page.keyboard.press("Control+b");
  await expect(page.locator(`#left-dock ${TREE}`)).toBeVisible();
  await expect(page.locator(`${TREE} .tree-item`)).toHaveCount(32);
  await expect(page.locator("#cambar")).toBeVisible();

  // Closed there and called up again, it opens.
  await page.keyboard.press("Control+b");
  await expect(page.locator("#left-dock")).toBeHidden();
  await expect(page.locator("#cambar")).toBeVisible();
  await page.locator('.rtab[data-tab="draw"]').click();
  await page.locator(`${TREE} .layers-toggle`).click();
  await expect(page.locator(`${TREE} .layer-row`).first()).toBeHidden();
  await page.locator("#design-tree-toggle").click();
  await expect(page.locator(`#left-dock ${TREE} .layer-row`).first()).toBeVisible();
});

test("a shape dragged onto another layer goes there, and the list shows it", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openDoc(page, design());
  const row = (i: number) => page.locator(`${TREE} .layer-row`).nth(i);
  await row(0).locator(".tree-arrow").click();
  const shape = page.locator(`${TREE} .tree-item`, { hasText: "Rectangle" });
  await shape.dragTo(row(2));
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as any).__app.doc.entities.find((e: any) => e.type === "rectangle").layerId,
      ),
    )
    .toBe("clamps");
  // Its row left the open folder, without another click to wake the list.
  await expect(shape).toHaveCount(0);
});
