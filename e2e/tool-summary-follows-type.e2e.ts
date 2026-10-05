import { serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { expect, openDoc, test } from "./appFixture";

/**
 * The one-line Tool readout in the toolpath dialog, while the section is collapsed.
 *
 * Found by driving V-Carve as a newcomer: the dialog's description says "Needs a
 * V-bit", the section below quietly switches the cutter to a V-bit (60 degrees), and
 * the collapsed line kept reading "End Mill · ⌀6.00 mm" until the section was opened
 * and closed again. The saved toolpath was right (the card says "V-Bit(60°)"); the
 * readout next to it said the opposite, at the exact moment someone is deciding
 * whether to trust the thing with a cutter.
 *
 * The summary used to be rebuilt only on collapse, on the reasoning that a person can
 * only change the tool by expanding first. Choosing the operation TYPE changes it too.
 */

function drawing(): string {
  const doc = new CADDocument({ width: 200, height: 150 }, "mm");
  doc.stockThickness = 10;
  doc.add(new RectEntity({ x: 20, y: 20 }, { x: 80, y: 60 }));
  return JSON.stringify(serializeDoc(doc, "drawing"));
}

test("live: the collapsed Tool line follows the operation type, both ways", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  await openDoc(page, drawing());

  await page.locator(".rtab", { hasText: "Toolpaths" }).click();
  await page
    .getByRole("button", { name: /Add Toolpath/ })
    .first()
    .click();
  const dialog = page.locator(".tp-dialog");
  // The dialog also builds a second summary for a 3-D relief's roughing tool (hidden for
  // every other type); the first one is the cutter this toolpath will use.
  const summary = dialog.getByTestId("tool-summary").first();
  const type = dialog.locator("select").first();

  // The section is collapsed on a new toolpath, and starts on the default cutter.
  await expect(summary).toBeVisible();
  await expect(summary).toContainText("End Mill");

  // V-Carve imposes a V-bit. The readout must say so without being opened.
  await type.selectOption("vcarve");
  await expect(summary).toContainText("V-Bit");
  await expect(summary).toContainText("60°");
  await expect(summary).not.toContainText("End Mill");

  // A type that does not need one hands the person's own cutter back.
  await type.selectOption("profile-outside");
  await expect(summary).toContainText("End Mill");
  await expect(summary).not.toContainText("V-Bit");

  // The older path must keep working: change the cutter INSIDE the section, close it,
  // and the line says so. (Rebuilt on collapse, which is how it worked before.)
  const toolTitle = dialog.locator(".tp-dialog-section-title", { hasText: /^tool/i }).first();
  await toolTitle.click();
  await dialog.locator("select").filter({ hasText: "Ball Nose" }).first().selectOption("ball-nose");
  await toolTitle.click();
  await expect(summary).toContainText("Ball Nose");
  await expect(summary).not.toContainText("End Mill");

  // Opened again, the rows and the line cannot disagree about a V-carve.
  await type.selectOption("vcarve");
  await toolTitle.click();
  await expect(dialog.locator("select").filter({ hasText: "V-Bit" }).first()).toHaveValue("v-bit");
});
