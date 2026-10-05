/**
 * Dropping a file on the window, in a real browser.
 *
 * The unit tests (`test/fileDrop.test.ts`) drive the listeners with synthetic
 * events. This is the half they cannot reach: that the wiring in `main.ts` sends
 * each kind to the importer the menu uses, that a design dropped on the start
 * screen opens and takes the start screen down, and that a file the app can't
 * use leaves the editor where it was instead of being navigated to.
 */
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { APP_URL, expect, test, waitForApp } from "./appFixture";

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">
  <rect x="10" y="10" width="20" height="20"/>
  <circle cx="50" cy="50" r="10"/>
</svg>`;

/** Fire the drag sequence a browser fires for a file dragged in and released. */
async function dropFile(
  page: Page,
  file: { name: string; type: string; text: string },
  { release = true }: { release?: boolean } = {},
): Promise<{ prevented: boolean }> {
  return page.evaluate(
    ({ file, release }) => {
      const dt = new DataTransfer();
      dt.items.add(new File([file.text], file.name, { type: file.type }));
      const fire = (type: string) => {
        const ev = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt });
        document.body.dispatchEvent(ev);
        return ev;
      };
      fire("dragenter");
      fire("dragover");
      if (!release) return { prevented: false };
      return { prevented: fire("drop").defaultPrevented };
    },
    { file, release },
  );
}

const drawn = (page: Page) =>
  page.evaluate(
    () => (window as any).__app.doc.entities.filter((e: any) => e.id !== "__origin__").length,
  );

async function newProject(page: Page): Promise<void> {
  await page.goto(APP_URL);
  await page
    .locator(".welcome-card")
    .filter({ hasText: /New Project/i })
    .click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
  await waitForApp(page);
  await expect(page.locator(".welcome-backdrop")).toHaveCount(0);
}

test("an SVG dropped on the editor is imported, and the editor stays", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await newProject(page);
  expect(await drawn(page)).toBe(0);

  const { prevented } = await dropFile(page, {
    name: "logo.svg",
    type: "image/svg+xml",
    text: SVG,
  });

  // Cancelled, or Chrome would have opened the picture in this tab.
  expect(prevented).toBe(true);
  await expect.poll(() => drawn(page), { timeout: 5000 }).toBe(2);
  expect(page.url()).toBe(APP_URL);
  await expect(page.locator(".file-drop-overlay")).toHaveCount(0);
});

test("the overlay shows while a file is held over the window", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await newProject(page);

  await dropFile(page, { name: "logo.svg", type: "image/svg+xml", text: SVG }, { release: false });
  await expect(page.locator(".file-drop-overlay")).toHaveCount(1);
  await expect(page.locator(".file-drop-overlay")).toContainText(/open or import/i);
});

test("a design dropped on the start screen opens and closes the start screen", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(APP_URL);
  await waitForApp(page);
  await expect(page.locator(".welcome-backdrop")).toHaveCount(1);

  await dropFile(page, {
    name: "keychain-tag.rcam",
    type: "",
    text: readFileSync("examples/keychain-tag.rcam", "utf8"),
  });

  await expect(page.locator(".welcome-backdrop")).toHaveCount(0);
  await expect.poll(() => drawn(page), { timeout: 5000 }).toBeGreaterThan(0);
  await expect(page).toHaveTitle(/keychain-tag/);
});

test("a file RapidCAM can't read is cancelled, explained, and changes nothing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await newProject(page);

  const { prevented } = await dropFile(page, { name: "job.nc", type: "", text: "G0 X0 Y0\n" });

  expect(prevented).toBe(true);
  await expect(page.getByRole("status").filter({ hasText: /job\.nc/ })).toBeVisible();
  expect(await drawn(page)).toBe(0);
  expect(page.url()).toBe(APP_URL);
});

test("a drop is refused while a dialog is open", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(APP_URL);
  await waitForApp(page);
  await page
    .locator(".welcome-card")
    .filter({ hasText: /New Project/i })
    .click();
  await expect(page.locator("#npd-backdrop")).toBeVisible();

  const { prevented } = await dropFile(page, {
    name: "logo.svg",
    type: "image/svg+xml",
    text: SVG,
  });

  expect(prevented).toBe(true);
  await expect(page.locator(".file-drop-overlay")).toHaveCount(0);
  expect(await drawn(page)).toBe(0);
  await expect(page.locator("#npd-backdrop")).toBeVisible();
});
