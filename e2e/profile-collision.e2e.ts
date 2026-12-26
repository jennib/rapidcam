import { readFileSync } from "node:fs";
import { expect, FINISH_FIELD, libraryWithoutEndMills, openDoc, revealAllToolpathFields, test } from "./appFixture";

/**
 * The `profile-collision` lint (#162), driven through the real app.
 *
 * `test/profileCollision.test.ts` covers the geometry with 7 mutation-checked
 * unit tests and a false-positive sweep over the bundled examples. What none of
 * them touch is the wiring: the finding has to reach the export pre-flight
 * dialog, with its message, on a document a user actually built. That gap was
 * recorded as unverified when #162 shipped — the check ran, but nobody opened
 * the app.
 *
 * The fixture is two 40x50 parts with a **2mm gap**. An outside profile with a
 * ⌀6 cutter needs 6mm of clearance, so it machines the neighbour away while the
 * program posts clean — which is the whole point of the check.
 */
const rcam = readFileSync("e2e/fixtures/profile-collision.rcam", "utf8");
const LEFT_PART = "ent1";

test("an outside profile too close to its neighbour is refused at pre-flight", async ({ page }) => {
  await openDoc(page, rcam);
  // The ⌀6 typed below is millimetres, into the default cutter's row; the
  // library's first end mill is a 1/8" one, whose row reads in inches.
  await libraryWithoutEndMills(page);
  const camTab = page.locator(".rtab", { hasText: "Toolpaths" });
  await camTab.click();
  await expect(camTab).toHaveClass(/active/);

  await page.evaluate((wanted) => {
    const doc = (
      window as unknown as {
        __app: { project: { doc: { entities: { id: string; selected: boolean }[] } } };
      }
    ).__app.project.doc;
    for (const e of doc.entities) e.selected = e.id === wanted;
  }, LEFT_PART);

  await page.locator("button.cam-add-btn", { hasText: "Add Toolpath" }).click();
  const dlg = page.locator(".tp-dialog");
  // Diameter lives in the Tool section, which now starts collapsed.
  await revealAllToolpathFields(dlg);
  await dlg.locator('[data-testid="op-type-select"]').selectOption("profile-outside");
  await dlg
    .locator(FINISH_FIELD)
    .filter({ hasText: /^Diameter \(mm\)/ })
    .locator("input")
    .fill("6");
  await dlg.locator("button", { hasText: "Apply" }).click();
  await expect(dlg).toHaveCount(0);

  // Export this one toolpath: the export preview gates the download.
  await page.locator(".tp-op-item").first().hover(); // its buttons show then
  await page.locator("button[title='Export this toolpath']").first().click();

  const preflight = page.locator(".tp-dialog", { hasText: "Export preview" });
  await expect(preflight).toBeVisible();
  // The message has to be actionable: which cut, which tool, and by how much it
  // misses. A bare "collision" would not tell anyone what to change.
  await expect(preflight).toContainText("sweeps through");
  await expect(preflight).toContainText("6mm of clearance");
  await expect(preflight).toContainText("has 2mm");
  // An error, not a warning — it colours the confirm red and cuts a real part away.
  await expect(preflight).toContainText("Error");

  await expect(preflight.locator("button", { hasText: "Export anyway" })).toBeVisible();
  await preflight.locator("button", { hasText: "Cancel" }).click();
  await expect(preflight).toHaveCount(0);
});
