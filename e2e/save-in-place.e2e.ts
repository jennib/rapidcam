/**
 * Saving a second time, in a real browser.
 *
 * The report was "I cannot save": the first Ctrl+S opened a picker and wrote
 * the file, and every save after that appeared to do nothing at all. Nothing
 * had failed — a save-in-place is SUPPOSED to be silent, and Chrome gives no
 * feedback of its own for a File System Access write. The app's one visible
 * confirmation is the `●` beside the project name, and that marker is rendered
 * on `doc.onChange`, which a save does not cause. So it stayed on, and the only
 * thing the user could see said the work was still unsaved.
 *
 * That is a UI-integration bug by construction: each half was right on its own
 * and no unit test could see the seam between them. Hence a browser spec.
 *
 * The picker is stubbed — Playwright cannot drive a native file dialog, and the
 * question here is not whether Chrome can pick a file. Everything after the
 * pick is the app's own code, running for real.
 */
import type { Page } from "@playwright/test";
import { test, expect, waitForApp, APP_URL } from "./appFixture";

interface SaveProbe {
  __pickerCalls: number;
  __writes: string[];
}

/** Replace `showSaveFilePicker` with a recording stand-in, before the app boots. */
async function stubFilePicker(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as SaveProbe & Record<string, unknown>;
    w.__pickerCalls = 0;
    w.__writes = [];
    w.showSaveFilePicker = async () => {
      w.__pickerCalls++;
      return {
        name: "E2E Save.rcam",
        createWritable: async () => {
          let text = "";
          return {
            write: async (chunk: string) => {
              text += chunk;
            },
            close: async () => {
              w.__writes.push(text);
            },
          };
        },
      };
    };
  });
}

const probe = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as SaveProbe;
    return { pickerCalls: w.__pickerCalls, writes: w.__writes.length };
  });

/** The project-name readout in the top bar, `●` and all. */
const nameReadout = (page: Page) => page.locator(".topbar-filename");

async function fileMenu(page: Page, item: string): Promise<void> {
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.locator(".fmenu-item", { hasText: item }).first().click();
}

/** Draw a circle, so the document has real unsaved work in it. */
async function drawCircle(page: Page, x: number, y: number): Promise<void> {
  await page.keyboard.press("c");
  await page.locator("canvas").first().click({ position: { x, y } });
  await page
    .locator("canvas")
    .first()
    .click({ position: { x: x + 40, y } });
}

test("a second save writes the open file and clears the unsaved marker", async ({ page }) => {
  await stubFilePicker(page);
  await page.goto(APP_URL);
  await waitForApp(page);
  await page.locator(".welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();

  await drawCircle(page, 300, 300);
  await expect(nameReadout(page), "unsaved work must be marked").toHaveText(/^●/);

  // First save: no file chosen yet, so this is the one that asks.
  await fileMenu(page, "Save");
  await expect(nameReadout(page)).toHaveText("E2E Save");
  expect(await probe(page)).toEqual({ pickerCalls: 1, writes: 1 });

  // Edit again — the marker comes back, which is the half that always worked.
  await drawCircle(page, 400, 300);
  await expect(nameReadout(page)).toHaveText(/^●/);

  // The reported case. No picker this time, by design: it goes straight back to
  // the file. What must NOT happen is the app still claiming the work is unsaved.
  await fileMenu(page, "Save");
  expect(await probe(page), "the second save re-opened the picker").toEqual({
    pickerCalls: 1,
    writes: 2,
  });
  await expect(nameReadout(page), "the ● never cleared — the save looked like a no-op").toHaveText(
    "E2E Save",
  );

  // Both writes are real .rcam documents, and the second one has the newer work.
  const [first, second] = await page.evaluate(() => (window as unknown as SaveProbe).__writes);
  expect(JSON.parse(first).name).toBe("E2E Save");
  expect(JSON.parse(second).entities.length).toBeGreaterThan(JSON.parse(first).entities.length);
});

test("Save As asks again, and the project follows the new file", async ({ page }) => {
  await stubFilePicker(page);
  await page.goto(APP_URL);
  await waitForApp(page);
  await page.locator(".welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();

  await drawCircle(page, 300, 300);
  await fileMenu(page, "Save");
  expect((await probe(page)).pickerCalls).toBe(1);

  // The escape hatch from the silence above: this one always opens the picker,
  // which is why it is the row that keeps the ellipsis.
  await fileMenu(page, "Save As…");
  expect((await probe(page)).pickerCalls, "Save As did not ask where to write").toBe(2);
  await expect(nameReadout(page)).toHaveText("E2E Save");
});
