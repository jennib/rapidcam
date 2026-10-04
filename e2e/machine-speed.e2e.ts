import { expect, openDoc, test } from "./appFixture";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { serializeDoc } from "../src/io/fileio";
import { StorageKeys } from "../src/core/storageKeys";

/**
 * The machine-speed settings' WIRING, which unit tests structurally cannot reach:
 * that the dialog persists what you type, that the export screen hands it to the
 * estimator, and that the tooltip changes to say which kind of number it is.
 * test/timeEstimateMotion.test.ts proves the maths and test/estimateCallers.test.ts
 * that every caller passes something; all of that can pass while the dialog and
 * the export screen are not connected to each other.
 */

/** A 60x40 part with a real profile op: small, but four corners and two passes. */
function smallPart(): string {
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
  return JSON.stringify(serializeDoc(doc, "small-part"));
}

/** "~45 s", "~12 min", "~1 h 23 min" -> seconds. */
function toSeconds(label: string): number {
  const h = /(\d+)\s*h/.exec(label);
  const m = /(\d+)\s*min/.exec(label);
  const s = /(\d+)\s*s\b/.exec(label);
  return (h ? +h[1] * 3600 : 0) + (m ? +m[1] * 60 : 0) + (s ? +s[1] : 0);
}

test("live: speeds saved in Machine Settings reach the export screen's estimate", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  await openDoc(page, smallPart());
  const runTime = page.locator(".tp-dialog div[title^='Cut ']");

  // 1. Nothing saved: the estimate assumes full speed throughout, and says so.
  await page.locator(".rtab", { hasText: "Toolpaths" }).click();
  await page.locator(".cam-gen-btn").click();
  await expect(runTime).toBeVisible();
  const plainLabel = await runTime.innerText();
  const plainSeconds = toSeconds(plainLabel);
  expect(plainSeconds, `label was "${plainLabel}"`).toBeGreaterThan(0);
  await expect(runTime).toHaveAttribute("title", /always moves at full speed/);
  await page.locator(".tp-dialog-footer button", { hasText: "Cancel" }).click();
  await expect(page.locator(".tp-backdrop")).toHaveCount(0);

  // 2. Tell it about a deliberately weak machine through the real dialog.
  await page.locator("#topbar").getByRole("button", { name: "Settings" }).click();
  const dlg = page.locator(".post-settings-dialog");
  await expect(dlg).toBeVisible();
  const field = (label: string) =>
    dlg.locator(".post-settings-field", { hasText: label }).locator("input");
  // Unset by default — a field must not arrive pre-filled with a guess.
  await expect(field("Rapid speed X/Y")).toHaveValue("");
  await expect(field("Rapid speed Z")).toHaveValue("");
  await expect(field("Acceleration")).toHaveValue("");
  await field("Rapid speed X/Y").fill("6000");
  await field("Rapid speed Z").fill("1500");
  await field("Acceleration").fill("1");
  await dlg.getByRole("button", { name: "Save" }).click();
  await expect(dlg).toHaveCount(0);
  expect(
    await page.evaluate((key) => localStorage.getItem(key), StorageKeys.machineMotion),
  ).toBe(JSON.stringify({ rapidXY: 6000, rapidZ: 1500, accel: 1 }));

  // 3. The same program now costs what a weak machine would take, and the tooltip
  // names the model the number came from.
  await page.locator(".cam-gen-btn").click();
  await expect(runTime).toBeVisible();
  const plannedSeconds = toSeconds(await runTime.innerText());
  await expect(runTime).toHaveAttribute("title", /speeds in Machine Settings/);
  // At 1 mm/s² a 60 mm side can never reach a 17 mm/s feed, so each side is a
  // slow triangle. It is several times the full-speed figure, not a rounding wobble.
  expect(plannedSeconds).toBeGreaterThan(plainSeconds * 2);
  await page.locator(".tp-dialog-footer button", { hasText: "Cancel" }).click();

  // 4. Clearing the fields puts it back — blank is "not told", never a zero.
  await page.locator("#topbar").getByRole("button", { name: "Settings" }).click();
  await field("Rapid speed X/Y").fill("");
  await field("Rapid speed Z").fill("");
  await field("Acceleration").fill("");
  await dlg.getByRole("button", { name: "Save" }).click();
  await expect(dlg).toHaveCount(0);
  expect(
    await page.evaluate((key) => localStorage.getItem(key), StorageKeys.machineMotion),
  ).toBeNull();
  await page.locator(".cam-gen-btn").click();
  await expect(runTime).toHaveAttribute("title", /always moves at full speed/);
  expect(toSeconds(await runTime.innerText())).toBe(plainSeconds);
});
