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

test("an SVG lands in the middle of the stock, not in the corner of the sheet beside it", async ({
  page,
}) => {
  // Found by doing exactly this as a newcomer: the plate arrived entirely outside the
  // blank, and a toolpath on it would have cut nothing.
  await page.setViewportSize({ width: 1400, height: 900 });
  await newProject(page);

  await dropFile(page, {
    name: "plate.svg",
    type: "image/svg+xml",
    text: `<svg xmlns="http://www.w3.org/2000/svg" width="80mm" height="50mm" viewBox="0 0 80 50">
      <rect x="0" y="0" width="80" height="50"/>
      <circle cx="15" cy="25" r="5"/>
    </svg>`,
  });
  await expect.poll(() => drawn(page), { timeout: 5000 }).toBe(2);

  const { min, max, stock } = await page.evaluate(() => {
    const doc = (window as any).__app.doc;
    const b = doc.entities.filter((e: any) => e.id !== "__origin__").map((e: any) => e.bounds());
    return {
      min: {
        x: Math.min(...b.map((x: any) => x.min.x)),
        y: Math.min(...b.map((x: any) => x.min.y)),
      },
      max: {
        x: Math.max(...b.map((x: any) => x.max.x)),
        y: Math.max(...b.map((x: any) => x.max.y)),
      },
      stock: doc.stockRect as { x: number; y: number; width: number; height: number },
    };
  });
  // Centred on the stock, with room all round for an outside profile (a 6 mm cutter
  // runs a diameter past the line), and the stock is NOT at the sheet corner, which is
  // why an import used to miss it entirely.
  expect((min.x + max.x) / 2).toBeCloseTo(stock.x + stock.width / 2, 3);
  expect((min.y + max.y) / 2).toBeCloseTo(stock.y + stock.height / 2, 3);
  expect(min.x - stock.x).toBeGreaterThanOrEqual(6);
  expect(min.y - stock.y).toBeGreaterThanOrEqual(6);
  expect(stock.x + stock.width - max.x).toBeGreaterThanOrEqual(6);
  expect(stock.y + stock.height - max.y).toBeGreaterThanOrEqual(6);
  expect(stock.x).toBeGreaterThan(0);
});

test("it centres on the STOCK, even when the stock is not centred on the sheet", async ({
  page,
}) => {
  // In a new project the stock is centred on the sheet, so centring on either gives the
  // same answer. A design opened from a file need not be set up that way, and the
  // blank is what the cutter works on.
  await page.setViewportSize({ width: 1400, height: 900 });
  await newProject(page);
  await page.evaluate(() => {
    const doc = (window as any).__app.doc;
    doc.stockRect = { x: 20, y: 30, width: 120, height: 90 };
    doc.emitChange();
  });

  await dropFile(page, {
    name: "plate.svg",
    type: "image/svg+xml",
    text: `<svg xmlns="http://www.w3.org/2000/svg" width="80mm" height="50mm" viewBox="0 0 80 50">
      <rect x="0" y="0" width="80" height="50"/>
    </svg>`,
  });
  await expect.poll(() => drawn(page), { timeout: 5000 }).toBe(1);

  const c = await page.evaluate(() => {
    const doc = (window as any).__app.doc;
    const b = doc.entities.find((e: any) => e.id !== "__origin__").bounds();
    return { x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2 };
  });
  // The middle of the stock is (80, 75); the middle of the sheet is elsewhere.
  expect(c.x).toBeCloseTo(80, 3);
  expect(c.y).toBeCloseTo(75, 3);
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
