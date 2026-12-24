import type { Page } from "@playwright/test";
import { expect, openDoc, test } from "./appFixture";
import { serializeDoc } from "../src/io/fileio";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";

/** A 200 x 120 part with a hole at its middle, 100 from the left by a dimension. */
function partAndHole(tied: boolean): string {
  const doc = new CADDocument({ width: 600, height: 400 }, "mm");
  const part = doc.add(new RectEntity({ x: 100, y: 100 }, { x: 300, y: 220 }));
  const hole = doc.add(new CircleEntity({ x: 200, y: 160 }, 10));
  if (tied)
    doc.addConstraint(
      makeConstraint("coincident", {
        points: [
          { entityId: hole.id, key: "c" },
          { entityId: part.id, key: "center" },
        ],
      }),
    );
  doc.addDimension(
    makeDimension("horizontal", {
      points: [
        { entityId: part.id, key: "mid_l" },
        { entityId: hole.id, key: "c" },
      ],
      value: 100,
      offset: 20,
    }),
  );
  return JSON.stringify(serializeDoc(doc, "place-in-part"));
}

/** Left edge of the part, its width, and the hole's centre and diameter. */
const drawing = (page: Page) =>
  page.evaluate(() => {
    // biome-ignore lint/suspicious/noExplicitAny: the app's own test handle
    const ents = (window as any).__app.doc.entities as any[];
    const part = ents.find((e) => e.type === "rectangle").bounds();
    const hole = ents.find((e) => e.type === "circle");
    return [part.min.x, part.max.x - part.min.x, hole.center.x, hole.radius * 2].map(
      (v) => Math.round(v * 100) / 100,
    );
  });

const editDimension = async (page: Page, value: string) => {
  await page.evaluate(() => {
    // biome-ignore lint/suspicious/noExplicitAny: the app's own test handle
    const app = (window as any).__app;
    app.openDimEditor(app.doc.dimensions[0]);
  });
  const editor = page.locator("input.dim-edit");
  await editor.fill(value);
  await editor.press("Enter");
  await expect(editor).toHaveCount(0);
};

test("typing a distance from the part's edge moves the hole, and Undo puts it back", async ({
  page,
}) => {
  await openDoc(page, partAndHole(false));
  await page.evaluate(() => {
    // biome-ignore lint/suspicious/noExplicitAny: the app's own test handle
    const doc = (window as any).__app.doc;
    for (const e of doc.entities) e.selected = e.type === "circle";
    doc.emitChange();
  });
  const section = page.locator(".props-section", { hasText: "Centre to part's edges" });
  const right = section.locator(".props-row", { hasText: "Right" }).locator("input");
  await expect(right).toHaveValue("100.00");
  await right.fill("37");
  await right.press("Enter");
  await expect(right).toHaveValue("37.00");
  expect(await drawing(page)).toEqual([100, 200, 263, 20]);
  await right.blur();
  await page.keyboard.press("Control+z");
  await expect.poll(() => drawing(page)).toEqual([100, 200, 200, 20]);
});

const SAID = "That also changed a size";

test("a dimension that only moves the hole says nothing about sizes", async ({ page }) => {
  await openDoc(page, partAndHole(false));
  await editDimension(page, "37");
  await expect.poll(() => drawing(page)).toEqual([100, 200, 137, 20]);
  await expect(page.getByText(SAID)).toHaveCount(0);
});

test("a dimension that has to change the part's size says so", async ({ page }) => {
  await openDoc(page, partAndHole(true));
  await editDimension(page, "37");
  await expect(
    page.getByText(`${SAID}: 200.00 × 120.00 mm is now 74.00 × 120.00 mm`),
  ).toBeVisible();
  expect((await drawing(page))[1]).toBe(74);
});
