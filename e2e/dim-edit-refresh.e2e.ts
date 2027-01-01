import { expect, openDoc, test } from "./appFixture";
import { CADDocument } from "../src/model/document";
import { LineEntity } from "../src/model/entities";
import { makeDimension } from "../src/model/dimensions";
import { makeConstraint } from "../src/model/constraints";
import { serializeDoc } from "../src/io/fileio";

/**
 * The properties panel must show the value the document actually holds.
 *
 * `commitDimValue` moved the geometry and re-rendered the canvas but never
 * announced the change, so every `doc.onChange` subscriber slept through it —
 * twelve of them, the properties bar included. Editing a dimension on the canvas
 * left the panel's Value box showing the OLD number beside a canvas label
 * showing the new one: two readouts of one value, disagreeing, with no way for
 * the user to tell which had lied.
 *
 * Found by driving the app. Unit tests cannot reach it (App needs a real
 * canvas/DOM, the same reason dim-retry.e2e.ts exists), and the thirteen
 * propertiesBar unit tests all build the bar directly and then fire the change
 * themselves — so they assert the panel renders correctly given an event, which
 * is exactly the half that was never broken.
 *
 * The canvas label is asserted alongside deliberately: "both readouts agree" is
 * the property, and a guard that only checked the panel would pass just as well
 * if the fix had frozen both of them.
 */

/** One horizontal line with a driving 100mm dimension on it. */
function lineWithDimension(driving = true): string {
  const doc = new CADDocument({ width: 300, height: 200 }, "mm");
  const line = doc.add(new LineEntity({ x: 50, y: 60 }, { x: 150, y: 60 })) as LineEntity;
  doc.addDimension(
    makeDimension("horizontal", {
      points: [
        { entityId: line.id, key: "a" },
        { entityId: line.id, key: "b" },
      ],
      driving,
      value: driving ? 100 : 75,
      offset: -20,
    }),
  );
  return JSON.stringify(serializeDoc(doc, "dim-edit-refresh"));
}

test("Delete follows the last annotation clicked, and hidden labels cannot reopen", async ({
  page,
}) => {
  const doc = new CADDocument({ width: 300, height: 200 }, "mm");
  const line = doc.add(new LineEntity({ x: 50, y: 60 }, { x: 150, y: 60 }));
  doc.addConstraint(makeConstraint("horizontal", { entities: [line.id] }));
  doc.addDimension(
    makeDimension("horizontal", {
      points: [
        { entityId: line.id, key: "a" },
        { entityId: line.id, key: "b" },
      ],
      value: 100,
      offset: -20,
    }),
  );
  await openDoc(page, JSON.stringify(serializeDoc(doc, "annotation selection")));
  const label = await page.evaluate(() => {
    const app = (
      window as unknown as {
        __app: {
          doc: CADDocument;
          view: { worldToScreen(p: { x: number; y: number }): { x: number; y: number } };
          canvas: HTMLElement;
        };
      }
    ).__app;
    app.doc.selectConstraint(app.doc.constraints[0].id);
    const pos = app.view.worldToScreen({ x: 100, y: 40 });
    const box = app.canvas.getBoundingClientRect();
    return { x: box.left + pos.x, y: box.top + pos.y };
  });
  await page.mouse.click(label.x, label.y);
  await expect(page.locator("[data-dim-value]")).toBeVisible();
  await page.keyboard.press("Delete");
  const counts = () =>
    page.evaluate(() => {
      const { doc } = (window as unknown as { __app: { doc: CADDocument } }).__app;
      return [doc.constraints.length, doc.dimensions.length];
    });
  expect(await counts()).toEqual([1, 0]);
  await page.keyboard.press("Control+z");
  expect(await counts()).toEqual([1, 1]);
  const toggle = async () => {
    await page.getByRole("button", { name: "View", exact: true }).click();
    await page.locator(".fmenu-item:visible", { hasText: "Dimensions" }).click();
  };
  await toggle();
  await page.mouse.dblclick(label.x, label.y);
  await expect(page.locator("input.dim-edit")).toHaveCount(0);
  await expect(page.locator("[data-dim-value]")).toHaveCount(0);
  await toggle();
  await page.mouse.dblclick(label.x, label.y);
  await expect(page.locator("input.dim-edit")).toBeVisible();
});

test("a second dimension on the same line stays a reference", async ({ page }) => {
  await openDoc(page, lineWithDimension());
  await page.evaluate(() => {
    const { doc } = (window as unknown as { __app: { doc: CADDocument } }).__app;
    const ref = { ...doc.dimensions[0], id: "second", driving: false, offset: 20 };
    doc.addDimension(ref);
    doc.selectDimension(ref.id);
  });
  await page.getByRole("button", { name: "Reference", exact: true }).click();
  expect(
    await page.evaluate(() =>
      (window as unknown as { __app: { doc: CADDocument } }).__app.doc.dimensions.map(
        (d) => d.driving,
      ),
    ),
  ).toEqual([true, false]);
});

test("a reopened reference measures live geometry until explicitly promoted", async ({ page }) => {
  await openDoc(page, lineWithDimension(false));
  await page.evaluate(() => {
    const app = (
      window as unknown as {
        __app: { doc: CADDocument; openDimEditor(dim: CADDocument["dimensions"][number]): void };
      }
    ).__app;
    const dim = app.doc.dimensions[0];
    app.doc.selectDimension(dim.id);
    app.openDimEditor(dim);
  });
  const editor = page.locator("input.dim-edit");
  await expect(editor).toHaveValue("100.00");
  const valueBox = page.locator("[data-dim-value]");
  await expect(valueBox).toHaveValue("100.00");
  await valueBox.click();
  await expect(editor).toHaveCount(0);
  const reference = page.getByRole("button", { name: "Reference", exact: true });
  await expect(reference).toBeVisible();
  await reference.click();
  await expect(page.getByRole("button", { name: "Driving", exact: true })).toBeVisible();
  await expect(valueBox).toHaveValue("100.00");
});

test("editing a dimension on the canvas updates the properties panel too", async ({ page }) => {
  await openDoc(page, lineWithDimension());

  // Select the dimension, which is what puts its section in the properties panel.
  const dimId = await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const app = (window as any).__app;
    const doc = app.project.doc;
    const dim = doc.dimensions[0];
    doc.selectedDimensionId = dim.id;
    doc.emitChange();
    return dim.id as string;
  });

  const valueBox = page
    .locator(".props-content .props-row")
    .filter({ hasText: "Value" })
    .locator("input");

  // CONTROL: the panel agrees with the document BEFORE the edit. Without this,
  // "the box reads 130" could pass on a panel that never showed 100 either.
  await expect(valueBox).toHaveValue("100.00");

  // Edit it the way a user does — the on-canvas editor, not the panel's own box.
  await page.evaluate((id) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const app = (window as any).__app;
    const dim = app.project.doc.dimensions.find((d: { id: string }) => d.id === id);
    app.openDimEditor(dim);
  }, dimId);

  const editor = page.locator("input.dim-edit");
  await expect(editor).toBeVisible();
  await editor.fill("130");
  await editor.press("Enter");
  await expect(editor).toHaveCount(0);

  // The document moved...
  await expect
    .poll(() =>
      page.evaluate(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (id) =>
          (window as any).__app.project.doc.dimensions.find((d: { id: string }) => d.id === id)
            .value,
        dimId,
      ),
    )
    .toBe(130);

  // ...and so did the panel. This is the assertion that failed.
  await expect(valueBox).toHaveValue("130.00");
});
