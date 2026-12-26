/**
 * Can a user actually PICK the flat end mill the emitter now accepts?
 *
 * The emitter and the 3-D preview were taught that a flat tool is admissible
 * once the steep contours are on, and both read one predicate for it. The dialog
 * held a THIRD copy of the same tool list and snapped the selection straight back
 * to a ball-nose, so the feature was unreachable however the emitter was
 * changed — a state no unit test could see, because every one of them builds the
 * op literal by hand rather than choosing it.
 *
 * Found by driving the app and reading the screenshot. This is that drive, kept.
 */
import type { Page } from "@playwright/test";
import {
  APP_URL,
  expect,
  hoverFileSubmenu,
  revealAllToolpathFields,
  test,
  waitForApp,
} from "./appFixture";
import { binarySTL, overhangBlock } from "../test/stlFixtures";

async function reliefDialog(page: Page) {
  await page.setViewportSize({ width: 1400, height: 950 });
  await page.goto(APP_URL);
  await waitForApp(page);
  await page.locator(".welcome-backdrop .welcome-card", { hasText: "New Project" }).click();
  const npd = page.locator("#npd-backdrop");
  await npd.getByRole("button", { name: "Create Project" }).click();
  await expect(npd).toHaveCount(0);

  const chooser = page.waitForEvent("filechooser");
  await page.locator("#topbar").getByText("File", { exact: true }).click();
  await hoverFileSubmenu(page, "Import");
  await page.getByText("Import 3D Model (STL)…").click();
  await (await chooser).setFiles({
    name: "overhang.stl",
    mimeType: "model/stl",
    buffer: Buffer.from(binarySTL(overhangBlock(6))),
  });
  const stl = page.locator("#stl-backdrop");
  await expect(stl).toBeVisible();
  await stl.getByRole("button", { name: "Place" }).click();
  await expect(stl).toHaveCount(0);

  // Add Toolpath with the image selected is the path that defaults to relief.
  await page.evaluate(() => {
    const doc = (window as unknown as { __app: { doc: any } }).__app.doc;
    for (const e of doc.entities) e.selected = e.type === "image";
    doc.emitChange();
    (document.querySelector('.rtab[data-tab="cam"]') as HTMLElement).click();
    (document.querySelector(".cam-add-btn") as HTMLElement | null)?.click();
  });
  const dialog = page.locator(".tp-dialog");
  await expect(dialog).toBeVisible();
  // Tool Type is in the Tool section, which now starts collapsed.
  await revealAllToolpathFields(dialog);
  return dialog;
}

test("the steep pass admits a flat end mill, and withdrawing it takes the tool back", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const dialog = await reliefDialog(page);

  const tool = dialog.locator('[data-testid="tool-type-select"]');
  const steep = dialog
    .locator(".tp-field")
    .filter({ hasText: "Contour the steep areas" })
    .locator("input[type=checkbox]");
  await expect(steep).toHaveCount(1);
  await expect(tool).toHaveValue("ball-nose");

  // Without the contours a flat tool is refused, and the dialog says so by
  // refusing to hold the selection rather than by letting the emitter skip the
  // op later with an empty preview.
  await steep.uncheck();
  await tool.selectOption("end-mill");
  await expect(tool).toHaveValue("ball-nose");

  // With them on it sticks — this is the assertion the feature did not survive
  // before, with the emitter already accepting it.
  await steep.check();
  await tool.selectOption("end-mill");
  await expect(tool).toHaveValue("end-mill");

  // The cusp readout has to stop claiming a surface finish it is not describing:
  // a flat bit leaves no cusp, and printing 0.000 beside a 3D-finish band reads
  // as a perfect surface rather than as "this model does not apply".
  // The note is its own row beneath the field, not a child of it.
  const cuspNote = dialog.locator(".props-row").filter({ hasText: "flat bit leaves no cusp" });
  await expect(cuspNote).toHaveCount(1);
  await expect(
    dialog.locator(".tp-field").filter({ hasText: "Cusp height" }).locator("input.dim"),
  ).toHaveValue("");

  // And turning the contours off takes the tool with them, so the op is never
  // left in a state the emitter would skip.
  await steep.uncheck();
  await expect(tool).toHaveValue("ball-nose");
  await expect(
    dialog.locator(".props-row").filter({ hasText: "flat bit leaves no cusp" }),
  ).toHaveCount(0);
});
