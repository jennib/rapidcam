/**
 * Reopening a recent must not call its settings damaged.
 *
 * The recents copy is in IndexedDB, which keeps a key whose value is `undefined`
 * where a .rcam on disk drops it. An operation holds two dozen settings nobody
 * filled in that way, and reopening it from the start screen said "49 settings in
 * this file were not numbers and have been set to their defaults". The unit test
 * (test/damagedNumbers.test.ts) builds that copy by hand; this one is the real one.
 */
import { readFileSync } from "node:fs";
import { test, expect, waitForApp, APP_URL } from "./appFixture";
import { buildOpenUrl } from "../cli/open";

const DESIGN = readFileSync("examples/flip-spacer-block.rcam", "utf8");

test("a recent with settings nobody filled in reopens without a warning", async ({ page }) => {
  // The download branch of Save, as in Firefox (see recentsImageLoss.e2e.ts).
  await page.addInitScript(() => {
    delete (window as any).showSaveFilePicker;
  });
  await page.goto(await buildOpenUrl(DESIGN, APP_URL));
  await waitForApp(page);
  await expect
    .poll(() => page.evaluate(() => (window as any).__app.doc.operations.length))
    .toBeGreaterThan(0);
  const before = await page.evaluate(() => {
    const ops = (window as any).__app.doc.operations;
    for (const op of ops) for (const k of ["vAngle", "laserPower", "glueGap"]) op[k] ??= undefined;
    return JSON.stringify(ops);
  });

  const saving = page.evaluate(() => (window as any).__app.project.fileSave());
  const prompt = page.locator(".tp-prompt");
  await expect(prompt).toBeVisible();
  await prompt.locator("input").fill("Unset Settings");
  await Promise.all([page.waitForEvent("download"), prompt.locator(".tp-apply-btn").click()]);
  await saving;

  // Control: the stored copy really has a key that is there and undefined.
  const undefinedKeys = () =>
    page.evaluate(async () => {
      const path = "/src/io/recentsStore.ts";
      const { loadRecentPayload } = await import(/* @vite-ignore */ path);
      const file = await loadRecentPayload("Unset Settings");
      const ops: Record<string, unknown>[] = file?.operations ?? [];
      return ops.flatMap((op) => Object.keys(op).filter((k) => op[k] === undefined)).length;
    });
  await expect.poll(undefinedKeys).toBeGreaterThan(0);

  await page.reload({ waitUntil: "domcontentloaded" });
  await waitForApp(page);
  await page.locator(".welcome-recent-item").first().click();
  await expect(page.locator(".welcome-backdrop")).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => JSON.stringify((window as any).__app.doc.operations)))
    .toBe(before);
  await expect(page.getByRole("status").filter({ hasText: "not number" })).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "not a number" })).toHaveCount(0);
});
