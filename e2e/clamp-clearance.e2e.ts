import { expect, openDoc, test } from "./appFixture";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import { serializeDoc } from "../src/io/fileio";
import { StorageKeys } from "../src/core/storageKeys";

/**
 * The clamp-clearance setting's WIRING, which unit tests structurally cannot reach:
 * that the dialog persists what you type, that the export screen hands it to the
 * generator AND to the linter, and that the finding actually changes on screen.
 * test/clampLift.test.ts proves the lift and its limits on generated programs; all
 * of that can pass while the dialog and the export screen are not connected.
 */

/** Two holes either side of a 10mm clamp bar; the rapid between them flies over it. */
function clampedPart(): string {
  const doc = new CADDocument({ width: 200, height: 150 }, "mm");
  doc.stockThickness = 10;
  const h1 = doc.add(new CircleEntity({ x: 30, y: 75 }, 2));
  const h2 = doc.add(new CircleEntity({ x: 170, y: 75 }, 2));
  doc.layers.push({
    id: "clamps",
    name: "Clamps",
    color: "#e05a5a",
    visible: true,
    locked: false,
    fixture: true,
    fixtureHeight: 10,
  });
  const bar = doc.add(new RectEntity({ x: 90, y: 60 }, { x: 110, y: 90 }));
  bar.layerId = "clamps";
  doc.operations.push({
    id: "op1",
    name: "holes",
    type: "drill",
    side: "inside",
    entityIds: [h1.id, h2.id],
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -5,
    stepdown: 5,
    stepover: 0.4,
  } as never);
  return JSON.stringify(serializeDoc(doc, "clamped-part"));
}

test("live: a clamp ceiling saved in Machine Settings lifts the retract over the clamp", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  await openDoc(page, clampedPart());
  const preview = async (): Promise<string> => {
    await page.locator(".cam-gen-btn").click();
    const backdrop = page.locator(".tp-backdrop").first();
    await expect(backdrop).toBeVisible();
    const body = (await backdrop.innerText()).replace(/\s+/g, " ");
    await backdrop.locator("button", { hasText: /Cancel/i }).first().click();
    await expect(page.locator(".tp-backdrop")).toHaveCount(0);
    return body;
  };

  // 1. Nothing saved: the lift is OFF, so the rapid over the clamp is only reported —
  // and the message points at the setting that would fix it.
  await page.locator(".rtab", { hasText: "Toolpaths" }).click();
  const before = await preview();
  expect(before).toMatch(/crosses the workholding/);
  expect(before).toMatch(/highest safe retract in Machine Settings/);

  // 2. Give it a ceiling through the real dialog.
  await page.locator("#topbar").getByRole("button", { name: "Settings" }).click();
  const dlg = page.locator(".post-settings-dialog");
  await expect(dlg).toBeVisible();
  const ceiling = dlg
    .locator(".post-settings-field", { hasText: "Highest safe retract" })
    .locator("input");
  // Off by default — a field must not arrive pre-filled with a guess.
  await expect(ceiling).toHaveValue("");
  await ceiling.fill("30");
  await dlg.getByRole("button", { name: "Save" }).click();
  await expect(dlg).toHaveCount(0);
  expect(
    await page.evaluate((key) => localStorage.getItem(key), StorageKeys.machineClampCeiling),
  ).toBe("30");

  // 3. The same job no longer collides: the generator raised the retract over the
  // clamp and the linter, reading the finished program, agrees.
  const lifted = await preview();
  expect(lifted).not.toMatch(/crosses the workholding/);

  // 4. A ceiling BELOW what the clamp needs: not lifted, and the error names both
  // numbers so the owner can see what stopped it. 10mm clamp + 2mm margin = 12mm.
  await page.locator("#topbar").getByRole("button", { name: "Settings" }).click();
  await ceiling.fill("10");
  await dlg.getByRole("button", { name: "Save" }).click();
  await expect(dlg).toHaveCount(0);
  const tooLow = await preview();
  expect(tooLow).toMatch(/retract of 12mm above the stock/);
  expect(tooLow).toMatch(/highest safe retract is 10mm/);

  // 5. Clearing it puts it back to off — blank is "not told", never a zero.
  await page.locator("#topbar").getByRole("button", { name: "Settings" }).click();
  await ceiling.fill("");
  await dlg.getByRole("button", { name: "Save" }).click();
  await expect(dlg).toHaveCount(0);
  expect(
    await page.evaluate((key) => localStorage.getItem(key), StorageKeys.machineClampCeiling),
  ).toBeNull();
  expect(await preview()).toMatch(/crosses the workholding/);
});
