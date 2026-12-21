import { FINISH_FIELD, expect, openDoc, revealAllToolpathFields, test } from "./appFixture";
import { CADDocument } from "../src/model/document";
import { LineEntity } from "../src/model/entities";
import { serializeDoc } from "../src/io/fileio";

function makeInchDoc(): string {
  const doc = new CADDocument({ width: 300, height: 200 }, "in");
  doc.stockThickness = 19.05; // 0.75 in
  doc.add(new LineEntity({ x: 10, y: 10 }, { x: 50, y: 50 }));
  return JSON.stringify(serializeDoc(doc, "inch-cam-test"));
}

test("CAM Add-Toolpath dialog labels and inputs use displayUnit (in)", async ({ page }) => {
  await openDoc(page, makeInchDoc());

  // Select all entities in the document so checkOpSelection passes when saving
  await page.evaluate(() => {
    const app = (window as any).__app;
    for (const e of app.project.doc.entities) e.selected = true;
  });

  // Switch to CAM tab
  const camTab = page.locator(".rtab", { hasText: "Toolpaths" });
  await camTab.click();
  await expect(camTab).toHaveClass(/active/);

  // Click "+ Add Toolpath" button
  const addBtn = page.locator("button.cam-add-btn", { hasText: "+ Add Toolpath" });
  await expect(addBtn).toBeVisible();
  await addBtn.click();

  // Verify dialog backdrop/class is visible
  const dialog = page.locator(".tp-dialog");
  await expect(dialog).toBeVisible();
  // Diameter, Feed and Start depth are all hidden in the dialog's short form.
  await revealAllToolpathFields(dialog);

  // Verify unit labels in the dialog
  await expect(dialog.getByText(/Depth \(in\)/).first()).toBeVisible();
  await expect(dialog.getByText(/Diameter \(in\)/).first()).toBeVisible();
  await expect(dialog.getByText(/Feed \(in\/min\)/).first()).toBeVisible();

  // Values arrive formatted — no long float tail like 0.23622047244094488 — AND
  // as inch-shop numbers rather than the metric defaults converted. This used to
  // pin "0.236", "39.4" and "-0.118", which was pinning the conversion: no shop
  // stocks a 0.236in end mill, and every row read as a measurement of something
  // rather than a choice anyone made. `DEFAULTS` is still metric (it doubles as
  // the fallback for a field a saved file omits); only the dialog's seeding
  // varies. See test/opSeedDefaults.test.ts for the table and its rules.
  const diamInput = dialog.locator(FINISH_FIELD, { hasText: "Diameter (in)" }).locator("input");
  // The library's first end mill, T1 (test/toolsFromLibrary.test.ts): a new
  // toolpath starts on a tool you have, and its feed below is round in inches too.
  await expect(diamInput).toHaveValue("0.125"); // your 1/8in end mill

  const feedInput = dialog.locator(FINISH_FIELD, { hasText: "Feed (in/min)" }).locator("input");
  await expect(feedInput).toHaveValue("40.0");

  // Anchored: `hasText` with a string is a case-insensitive SUBSTRING match, so
  // a bare "Depth" also matches the "Start depth" row above it.
  const depthInput = dialog.locator(FINISH_FIELD, { hasText: /^Depth \(in\)/ }).locator("input");
  await expect(depthInput).toHaveValue("-0.125"); // 1/8in

  // Edit Depth to -0.75 in (which is -19.05 mm)
  await depthInput.fill("-0.75");
  await depthInput.dispatchEvent("change");

  // Save the operation (Apply button)
  await dialog.locator("button.tp-apply-btn").click();
  await expect(dialog).toHaveCount(0);

  // Verify the operation was saved in mm (-19.05 mm)
  const savedOpDepth = await page.evaluate(() => {
    const app = (window as any).__app;
    const ops = app.project.doc.operations;
    return ops[ops.length - 1].depth;
  });

  expect(savedOpDepth).toBeCloseTo(-19.05, 2);
});
