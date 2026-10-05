import { StorageKeys } from "../src/core/storageKeys";
import { serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { expect, openDoc, test } from "./appFixture";

/**
 * "Automatic tool changer" is on until the owner says otherwise, so a newcomer's first
 * program starts `T1 M6`, which a plain GRBL controller refuses with "error:20".
 *
 * This is the wiring the unit tests cannot reach: that a profile which has never
 * saved Machine Settings is told so on the export screen, and that saving the dialog
 * once (answering the question, either way) makes the note go away.
 */

function part(): string {
  const doc = new CADDocument({ width: 200, height: 150 }, "mm");
  doc.stockThickness = 10;
  const r = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 80, y: 60 }));
  doc.operations.push({
    id: "op1",
    name: "cut",
    type: "profile",
    side: "outside",
    entityIds: [r.id],
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -3,
    stepdown: 1.5,
    stepover: 0.4,
  } as never);
  return JSON.stringify(serializeDoc(doc, "part"));
}

test("live: a fresh profile is told the tool change is an assumption; saving Machine Settings ends it", async ({
  page,
}) => {
  // The shared fixture answers the setting for every other spec. This one is about
  // the question being unanswered, so it takes that back (init scripts run in order).
  await page.addInitScript((key) => localStorage.removeItem(key), StorageKeys.hasToolChanger);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await openDoc(page, part());

  const note = page.locator(".tp-dialog").getByText(/change tool by itself/i);

  // 1. Never answered: the export screen says the program's tool change is a guess.
  await page.locator(".rtab", { hasText: "Toolpaths" }).click();
  await page.locator(".cam-gen-btn").click();
  await expect(note).toBeVisible();
  await expect(page.locator(".tp-dialog")).toContainText(/error:20/);
  // It is a warning, not a gate: the button is still a plain Export.
  await expect(page.locator(".tp-dialog-footer button", { hasText: /^Export$/ })).toBeVisible();
  await page.locator(".tp-dialog-footer button", { hasText: "Cancel" }).click();
  await expect(page.locator(".tp-backdrop")).toHaveCount(0);

  // 2. Answer it through the real dialog. The box is ticked on arrival (the default);
  //    saving without touching it IS an answer.
  await page.locator("#topbar").getByRole("button", { name: "Settings" }).click();
  const dlg = page.locator(".post-settings-dialog");
  await expect(dlg).toBeVisible();
  await expect(
    dlg
      .locator(".post-settings-field, label", { hasText: "Automatic tool changer" })
      .locator("input"),
  ).toBeChecked();
  await dlg.getByRole("button", { name: "Save" }).click();
  await expect(dlg).toHaveCount(0);

  // 3. Same program, same setting, no note.
  await page.locator(".cam-gen-btn").click();
  await expect(page.locator(".tp-dialog")).toBeVisible();
  await expect(note).toHaveCount(0);
});
