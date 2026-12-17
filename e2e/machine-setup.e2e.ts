import { StorageKeys } from "../src/core/storageKeys";
import { serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { expect, openDoc, test } from "./appFixture";

/**
 * The controller used to be a silent default that nothing named. This is the wiring
 * the unit tests (test/machineSetup.test.ts) cannot reach: in the real app, a profile
 * that never chose one is asked at its first export, the top bar and the export
 * preview name the answer, a change in the preview re-opens it written for the new
 * controller, and the question is not asked a second time.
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

test("live: the first export asks for the controller once; the top bar and the export preview name it", async ({
  page,
}) => {
  // The shared fixture answers the question for every other spec. This one is about
  // the question, so it takes the answers back (init scripts run in order).
  await page.addInitScript(
    (keys) => {
      for (const k of keys) localStorage.removeItem(k);
    },
    [StorageKeys.postMill, StorageKeys.postLaser, StorageKeys.hasToolChanger],
  );
  await page.setViewportSize({ width: 1400, height: 1000 });
  await openDoc(page, part());

  const machineBtn = page.locator("#topbar").getByRole("button", { name: /^Machine\b/ });
  const question = page.locator(".machine-setup-dialog");
  const controller = page.locator("#export-controller");
  const generate = page.locator(".cam-gen-btn");

  // Nothing chosen yet: the top bar already names what a program would be written for.
  await expect(machineBtn).toHaveText("Machine · GRBL");

  // 1. The first export asks, GRBL preselected, Continue held until the tool-changer
  //    question is answered.
  await page.locator(".rtab", { hasText: "Toolpaths" }).click();
  await generate.click();
  await expect(question).toBeVisible();
  await expect(controller).toHaveCount(0);
  await expect(question.getByRole("radio", { name: /^GRBL/ })).toBeChecked();
  const cont = question.getByRole("button", { name: "Continue" });
  await expect(cont).toBeDisabled();
  await question.getByRole("radio", { name: /^No, I change cutters by hand/ }).check();
  await expect(cont).toBeEnabled();
  await cont.click();
  await expect(question).toHaveCount(0);

  // 2. The export preview names the controller.
  await expect(controller).toHaveValue("grbl");

  // 3. Picking another writes the program again: one preview, now LinuxCNC, and the
  //    top bar follows.
  await controller.selectOption("linuxcnc");
  await expect(controller).toHaveValue("linuxcnc");
  await expect(controller).toHaveCount(1);
  await expect(machineBtn).toHaveText("Machine · LinuxCNC");
  await page.locator(".tp-dialog-footer button", { hasText: "Cancel" }).click();
  await expect(page.locator(".tp-backdrop")).toHaveCount(0);

  // 4. Asked once: the next export goes straight to the preview, still on LinuxCNC.
  await generate.click();
  await expect(controller).toHaveValue("linuxcnc");
  await expect(question).toHaveCount(0);
});

test("live: Cancel on the question stops the export and leaves the controller unchosen", async ({
  page,
}) => {
  await page.addInitScript(
    (keys) => {
      for (const k of keys) localStorage.removeItem(k);
    },
    [StorageKeys.postMill, StorageKeys.postLaser, StorageKeys.hasToolChanger],
  );
  await page.setViewportSize({ width: 1400, height: 1000 });
  await openDoc(page, part());

  await page.locator(".rtab", { hasText: "Toolpaths" }).click();
  await page.locator(".cam-gen-btn").click();
  const question = page.locator(".machine-setup-dialog");
  await expect(question).toBeVisible();
  await question.getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator(".tp-backdrop")).toHaveCount(0);
  await expect(page.locator("#export-controller")).toHaveCount(0);
  expect(
    await page.evaluate((k) => localStorage.getItem(k), StorageKeys.postMill),
  ).toBeNull();

  // Asked again next time, since backing out is not an answer.
  await page.locator(".cam-gen-btn").click();
  await expect(question).toBeVisible();
});
