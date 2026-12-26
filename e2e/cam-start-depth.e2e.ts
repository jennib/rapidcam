/**
 * Start depth, in a browser that has layout.
 *
 * `test/startDepthDialog.test.ts` covers the same controls under happy-dom, and
 * it CANNOT catch the bug this spec exists for: happy-dom has no layout engine,
 * so it reported the "↓ pocket floor" button visible while a real browser
 * computed `display: none` on it. The cause was an ordering one — the dialog
 * forces a V-bit for a v-carve at the END of its update, after the hint had
 * already measured the floor through the outgoing end mill, and `rasVcarve`
 * declines to rasterize a v-carve with no V-bit. So the affordance disappeared
 * at exactly the moment a user selected V-Carve.
 */
import { readFileSync } from "node:fs";
import { expect, FINISH_FIELD, openDoc, revealAllToolpathFields, test } from "./appFixture";

const rcam = readFileSync("e2e/fixtures/start-depth.rcam", "utf8");
/** ids as serializeDoc wrote them — see the fixture. */
const OUTER = "ent1";
const INNER = "ent2";

const fieldIn = (dlg: ReturnType<typeof pageDialog>, label: RegExp) =>
  dlg.locator(FINISH_FIELD).filter({ hasText: label }).locator("input");
function pageDialog(page: Parameters<typeof openDoc>[0]) {
  return page.locator(".tp-dialog");
}

test("a v-carve started on a pocket floor cuts into it", async ({ page }) => {
  await openDoc(page, rcam);
  const camTab = page.locator(".rtab", { hasText: "Toolpaths" });
  await camTab.click();
  await expect(camTab).toHaveClass(/active/);

  const select = async (id: string) => {
    await page.evaluate((wanted) => {
      const doc = (
        window as unknown as {
          __app: { project: { doc: { entities: { id: string; selected: boolean }[] } } };
        }
      ).__app.project.doc;
      for (const e of doc.entities) e.selected = e.id === wanted;
    }, id);
  };

  // --- a pocket to −3 --------------------------------------------------------
  await select(OUTER);
  await page.locator("button.cam-add-btn", { hasText: "Add Toolpath" }).click();
  let dlg = pageDialog(page);
  await dlg.locator('[data-testid="op-type-select"]').selectOption("pocket");
  await fieldIn(dlg, /^Depth \(mm\)/).fill("-3");
  await dlg.locator("button", { hasText: "Apply" }).click();
  await expect(dlg).toHaveCount(0);

  // --- a v-carve inside it ---------------------------------------------------
  await select(INNER);
  await page.locator("button.cam-add-btn", { hasText: "Add Toolpath" }).click();
  dlg = pageDialog(page);
  // Start depth is an advanced row; the Tool fields sit in the collapsed
  // Tool section. Both are hidden in the dialog's short form.
  await revealAllToolpathFields(dlg);
  await dlg.locator('[data-testid="op-type-select"]').selectOption("vcarve");
  // A v-carve relabels this row: the field is the carve's FLOOR, not its depth.
  await fieldIn(dlg, /^Flat depth \(mm/).fill("-6");

  const startRow = dlg.locator(FINISH_FIELD).filter({ hasText: /^Start depth \(mm\)/ });
  await expect(startRow).toBeVisible();

  // THE regression: really visible, with a real box, in a browser with layout.
  const floorBtn = dlg.locator("button.cbtn", { hasText: "pocket floor" });
  await expect(floorBtn).toBeVisible();
  expect((await floorBtn.boundingBox())?.width ?? 0).toBeGreaterThan(10);

  // The hint is the affordance: it has to name the op and state the depth.
  const hint = startRow.locator("xpath=following-sibling::div[1]");
  await expect(hint).toBeVisible();
  await expect(hint).toContainText('"Pocket 1"');
  await expect(hint).toContainText("3.00mm");

  await floorBtn.click();
  await expect(startRow.locator("input")).toHaveValue("-3.00");
  // ...and it confirms rather than keeps nagging.
  await expect(hint).toContainText("starts on the floor");

  await dlg.locator("button", { hasText: "Apply" }).click();
  await expect(dlg).toHaveCount(0);

  // --- what got saved, and what the list says about it -----------------------
  const saved = await page.evaluate(() =>
    (
      window as unknown as {
        __app: {
          project: { doc: { operations: { type: string; depth: number; startDepth?: number }[] } };
        };
      }
    ).__app.project.doc.operations.map((o) => ({
      type: o.type,
      depth: o.depth,
      startDepth: o.startDepth,
    })),
  );
  expect(saved).toEqual([
    { type: "pocket", depth: -3, startDepth: undefined },
    { type: "vcarve", depth: -6, startDepth: -3 },
  ]);

  // The op row has to show the RANGE, or it reads the same as a 6mm-deep carve.
  await expect(page.locator(".tp-op-item", { hasText: "V-Carve 1" })).toContainText(
    "max 6 mm deep (from 3)",
  );
});
