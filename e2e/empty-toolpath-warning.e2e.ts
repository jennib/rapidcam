/**
 * "Why is my pocket not in the 3-D preview?" — in a browser that has layout.
 *
 * The reported design: a ⌀6mm keyring hole pocketed with a ⌀6mm end mill. The
 * region ref names the face inside BOTH loops, which is the hole itself, and the
 * cutter cannot enter it — so the program is two comment lines and the preview,
 * faithfully, draws nothing. Nothing is also what a broken preview draws, and
 * until now the only surface that said which was an export dialog.
 *
 * `test/emptyToolpathDialog.test.ts` covers the dialog readouts under happy-dom
 * and CANNOT catch what this spec exists for: happy-dom has no layout engine and
 * reports a zero-height element as visible. Both warnings here are new elements
 * appended into containers they were never sized for, which is exactly the class
 * of bug that has shipped from this repo before — hence the boundingBox checks.
 */
import { readFileSync } from "node:fs";
import { expect, FINISH_FIELD, openDoc, test } from "./appFixture";

const rcam = readFileSync("e2e/fixtures/empty-pocket.rcam", "utf8");

test("the 3-D preview says which toolpath removed nothing", async ({ page }) => {
  await openDoc(page, rcam);

  await page.locator("#floating-3d-btn").click();
  await expect(page.locator("#webgl-host")).not.toHaveClass(/hidden/);

  const notice = page.locator(".webgl-silent-notice");
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("1 toolpath removes no material");
  // The actionable half — the op by name, and the reason.
  await expect(notice).toContainText("Pocket 1");
  await expect(notice).toContainText("⌀6 mm tool");

  // Really on screen, with a real box — the check happy-dom cannot make.
  const box = await notice.boundingBox();
  expect(box?.width ?? 0).toBeGreaterThan(60);
  expect(box?.height ?? 0).toBeGreaterThan(10);

  // It must not cover the preview's own controls.
  const focus = await page.locator(".webgl-focus-select").boundingBox();
  expect(focus).not.toBeNull();
  if (box && focus) expect(box.y).toBeGreaterThanOrEqual(focus.y + focus.height - 1);
});

test("the area row warns while you pick, and clears when the bit shrinks", async ({ page }) => {
  await openDoc(page, rcam);

  const camTab = page.locator(".rtab", { hasText: "Toolpaths" });
  await camTab.click();
  await expect(camTab).toHaveClass(/active/);

  // Edit the offending pocket rather than rebuilding it — this is the op the
  // user already has, and editing is how they would meet the warning.
  await page
    .locator(".tp-op-item", { hasText: "Pocket 1" })
    .locator("button.tp-icon-btn[title='Edit']")
    .click();
  const dlg = page.locator(".tp-dialog");
  await expect(dlg).toBeVisible();

  const warn = dlg.locator(".tp-area-warn");
  await expect(warn).toBeVisible();
  await expect(warn).toContainText("too small");
  await expect(warn).toContainText("cuts nothing");

  const box = await warn.boundingBox();
  expect(box?.width ?? 0).toBeGreaterThan(60);
  expect(box?.height ?? 0).toBeGreaterThan(8);

  // The fix, driven through the real field: a smaller bit clears the warning.
  // The Tool section starts COLLAPSED when editing an existing op (it is open
  // only for a new one), so the diameter field has no box until this click.
  await dlg.locator(".tp-dialog-section-title", { hasText: /^Tool/ }).first().click();

  // FINISH_FIELD, not `.tp-field`: the roughing tool section carries its own
  // Diameter row and stays in the DOM, so a bare match is two elements.
  const diameter = dlg
    .locator(FINISH_FIELD)
    .filter({ hasText: /^Diameter \(mm\)/ })
    .locator("input");
  await diameter.fill("2");
  await diameter.blur();
  await expect(warn).toHaveCount(0);
});
