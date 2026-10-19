/**
 * Importing an SVG that loses something must SAY so, in the app.
 *
 * #238 was that `importSvg` had no warnings channel at all, so `<ellipse>` was
 * dropped on a `console.warn` nobody sees and the drawing arrived missing a
 * feature. The fix added the channel and a toast — and `test/svgImportWarnings.
 * test.ts` drives the parser thoroughly while never touching the one line that
 * puts anything in front of a person.
 *
 * That is the wrong half to leave untested. A parser returning a perfect
 * `warnings` array that nothing renders is exactly as silent as the bug was.
 * This drives File → Import SVG and reads the toast.
 */

import type { Page } from "@playwright/test";
import { APP_URL, expect, hoverFileSubmenu, test, waitForApp } from "./appFixture";

/**
 * Start on an EMPTY document.
 *
 * `openDoc` goes through the share URL, which both skips the welcome screen and
 * requires geometry to have landed — neither of which suits a test whose whole
 * subject is what the import puts into an empty drawing. So this takes the
 * route a person takes, which also clears the welcome dialog that otherwise
 * swallows the File menu click.
 */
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

/**
 * A rect that imports exactly, and a ROUNDED rect whose corner radii cannot be
 * held — so something is genuinely lost and the toast has something to say.
 *
 * This was `<ellipse>` until #243 gave the model a real ellipse entity, at
 * which point the ellipse imported exactly and this test was asserting a toast
 * for a loss that no longer happened. A test for "the app reports what it lost"
 * needs a case where it still loses something; picking one that got FIXED is
 * how such a test quietly starts proving nothing.
 */
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">
  <rect x="10" y="10" width="20" height="20"/>
  <rect x="50" y="50" width="30" height="20" rx="4"/>
</svg>`;

async function importSvg(page: Page, svg: string): Promise<void> {
  // The importer builds a transient <input type="file"> and clicks it, so the
  // file arrives through the chooser rather than through a locator.
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "File", exact: true }).click();
  await hoverFileSubmenu(page, "Import");
  await page.getByText("Import SVG", { exact: true }).click();
  await (await chooser).setFiles({
    name: "logo.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from(svg),
  });
}

test("live: an SVG that loses geometry says so, and keeps the shape", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await newProject(page);

  await importSvg(page, SVG);

  // The geometry arrives whole: the rect exactly, the ellipse approximated.
  // Before the fix this was ONE entity and the ellipse was simply gone.
  await expect
    .poll(
      async () =>
        page.evaluate(() =>
          (window as any).__app.doc.entities
            .filter((e: any) => e.id !== "__origin__")
            .map((e: any) => e.type)
            .sort(),
        ),
      { timeout: 5000 },
    )
    .toEqual(["rectangle", "rectangle"]);

  // And the app SAYS what it had to approximate. role=status is the toast.
  const toast = page.getByRole("status").filter({ hasText: /SVG:/ });
  await expect(toast).toBeVisible();
  await expect(toast).toContainText(/corner radii/i);

  // The geometry still ARRIVES, at the right size — reporting a loss is not a
  // licence to drop the shape, which is what #238 was about.
  const box = await page.evaluate(() => {
    const rects = (window as any).__app.doc.entities.filter((e: any) => e.type === "rectangle");
    const b = rects[1].bounds();
    return { w: b.max.x - b.min.x, h: b.max.y - b.min.y };
  });
  expect(box.w).toBeCloseTo(30, 0);
  expect(box.h).toBeCloseTo(20, 0);
});

test("live: an SVG it read exactly says nothing", async ({ page }) => {
  // The control, and the reason this matters: a toast that fires on every
  // import is one people stop reading. It must mean "something was lost".
  await page.setViewportSize({ width: 1400, height: 900 });
  await newProject(page);

  await importSvg(
    page,
    `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">
       <rect x="10" y="10" width="20" height="20"/>
       <circle cx="50" cy="50" r="10"/>
     </svg>`,
  );

  await expect
    .poll(
      async () =>
        page.evaluate(
          () => (window as any).__app.doc.entities.filter((e: any) => e.id !== "__origin__").length,
        ),
      { timeout: 5000 },
    )
    .toBe(2);

  await expect(page.getByRole("status").filter({ hasText: /SVG:/ })).toHaveCount(0);
});

test("live: a path of several cubics arrives as ONE curve (#257)", async ({ page }) => {
  // Through the real File > Import SVG chooser, because that is the path an
  // actual import takes. The unit tests call `parsePath`; this proves the file
  // someone drops on the app ends up as one object they can select, offset and
  // cut as a unit — which is the whole of #257.
  await page.setViewportSize({ width: 1400, height: 900 });
  await newProject(page);

  await importSvg(
    page,
    `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">
       <path d="M10,50 C20,30 30,30 40,50 C50,70 60,70 70,50" fill="none" stroke="black"/>
     </svg>`,
  );

  // Wait for the import to land, then read the shape once.
  await expect
    .poll(
      async () =>
        page.evaluate(
          () => (window as any).__app.doc.entities.filter((e: any) => e.id !== "__origin__").length,
        ),
      { timeout: 10000 },
    )
    .toBeGreaterThan(0);

  const shape = await page.evaluate(() => {
    const drawn = (window as any).__app.doc.entities.filter((e: any) => e.id !== "__origin__");
    const e = drawn[0];
    return {
      count: drawn.length,
      type: e.type,
      nodes: e.nodes?.length ?? 0,
      segments: e.segmentCount?.() ?? 0,
    };
  });

  // Two C commands, sharing the knot between them: one entity, three nodes.
  expect(shape.count, "the path came in as more than one object").toBe(1);
  expect(shape.type).toBe("polybezier");
  expect(shape.nodes).toBe(3);
  expect(shape.segments).toBe(2);

  // And it is ONE thing to select — a single click takes the whole curve.
  await page.keyboard.press("Control+a");
  const selected = await page.evaluate(
    () => (window as any).__app.doc.entities.filter((e: any) => e.selected).length,
  );
  expect(selected).toBe(1);
});
