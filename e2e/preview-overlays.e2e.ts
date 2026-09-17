/**
 * The 3-D preview's top-right overlays must not bury one another.
 *
 * The close button, the "preview up to toolpath" scope select and the
 * removed-nothing notice were each `position: absolute; top: 10px; right: 10px`
 * with the same z-index, so they stacked in DOM order. The ✕ is static markup
 * and therefore first, so the select — appended by JS when the preview opens —
 * covered it completely: the control for getting OUT of the preview was the one
 * you could not press.
 *
 * `toBeVisible()` does not catch this; an occluded element is still visible.
 * `click()` does, because Playwright checks the click actually lands on the
 * element and fails with "intercepts pointer events" when something is on top.
 * So these tests press the controls rather than measuring them.
 */
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { APP_URL, expect, openDoc, openPreview3D, test, waitForApp } from "./appFixture";

const rcam = readFileSync("e2e/fixtures/empty-pocket.rcam", "utf8");

/**
 * One at a time. Every test in this file builds a WebGL preview and waits for
 * a rasterisation pass, and the project runs `fullyParallel` on two workers —
 * so a fourth scene here put two GPU rasterisations on one box at once and the
 * preview stopped completing within the timeout. `mode: "default"` runs the
 * group in order on a single worker without making them depend on each other,
 * the way `serial` would. Raising the timeout instead would only move the
 * threshold, and a timeout that no longer means "this hung" is worth nothing.
 */
test.describe.configure({ mode: "default" });

test("every top-right preview overlay can actually be pressed", async ({ page }) => {
  await openDoc(page, rcam);
  await openPreview3D(page);
  const host = page.locator("#webgl-host");

  // The worst case for crowding: this fixture's pocket cuts nothing, so the
  // notice is up too and all three overlays share the corner.
  await expect(page.locator(".webgl-silent-notice")).toBeVisible();

  const closeBtn = page.locator("#floating-3d-close-btn");
  const scope = page.locator(".webgl-focus-select");
  await expect(closeBtn).toBeVisible();
  await expect(scope).toBeVisible();

  // Neither may sit on top of the other.
  const closeBox = await closeBtn.boundingBox();
  const scopeBox = await scope.boundingBox();
  expect(closeBox).not.toBeNull();
  expect(scopeBox).not.toBeNull();
  if (closeBox && scopeBox) {
    const overlaps =
      closeBox.x < scopeBox.x + scopeBox.width &&
      scopeBox.x < closeBox.x + closeBox.width &&
      closeBox.y < scopeBox.y + scopeBox.height &&
      scopeBox.y < closeBox.y + closeBox.height;
    expect(overlaps).toBe(false);
  }

  // The scope select still works — the fix must not have won the corner for the
  // close button by pushing the select out of reach instead.
  await scope.selectOption({ index: 0 });

  // THE regression: the close button takes a real click and closes the preview.
  // This is the assertion that failed before the overlays were given one frame.
  await closeBtn.click({ timeout: 5000 });
  await expect(host).toHaveClass(/hidden/);
});

test("the close button stays pressable on a narrow preview pane", async ({ page }) => {
  // The cluster wraps its notice rather than growing, so a narrow split must not
  // push the ✕ off the edge or under the select. 1024 is the app's own floor —
  // below it main.ts replaces the whole UI with a small-screen notice, so a
  // narrower viewport would test nothing but that overlay.
  await page.setViewportSize({ width: 1024, height: 700 });
  await openDoc(page, rcam);
  await openPreview3D(page);
  const host = page.locator("#webgl-host");

  const closeBtn = page.locator("#floating-3d-close-btn");
  const box = await closeBtn.boundingBox();
  const hostBox = await host.boundingBox();
  expect(box).not.toBeNull();
  expect(hostBox).not.toBeNull();
  if (box && hostBox) {
    expect(box.x).toBeGreaterThanOrEqual(hostBox.x);
    expect(box.x + box.width).toBeLessThanOrEqual(hostBox.x + hostBox.width + 1);
  }

  await closeBtn.click({ timeout: 5000 });
  await expect(host).toHaveClass(/hidden/);
});

/**
 * The same rule, applied to the whole pane rather than its top-right corner.
 *
 * The tests above were written for one cluster because that is where the
 * close button was buried. But every control in this pane is
 * `position: absolute` pinned to a corner, and several are `display: none`
 * most of the time — which makes "I looked at it and it was fine" worth
 * nothing here, because you looked at one combination of the visible set.
 *
 * Two more defects found that way and not by looking:
 *
 *  - The orientation triad shipped at top-LEFT, which is where the Side A /
 *    Side B toggle lives. The toggle only appears for a two-sided job, so the
 *    triad measured clean on every single-sided example and was underneath the
 *    toggle the moment a flip document was opened.
 *  - The simulation's tool label was ALSO at top-left, and had been since the
 *    side toggle landed. It covered the toggle completely while simulating a
 *    two-sided job — exactly when knowing which side you are looking at
 *    matters most.
 *
 * So these two drive the scenes that turn the optional chrome on, and measure
 * everything against everything.
 */

/** Every absolutely-positioned overlay the preview pane can show. */
const OVERLAYS = [
  ".webgl-axes",
  ".webgl-side-toggle",
  ".webgl-tool-label",
  ".webgl-play-btn",
  ".webgl-stop-btn",
  ".webgl-reset-btn",
  ".webgl-scrub",
  // The toolpath scope select and the pane's close button, as one group.
  ".webgl-topright",
];

interface OverlayBox {
  sel: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

async function visibleOverlays(page: Page): Promise<OverlayBox[]> {
  return page.evaluate((sels) => {
    const out: OverlayBox[] = [];
    for (const sel of sels) {
      for (const el of document.querySelectorAll(sel)) {
        const r = el.getBoundingClientRect();
        if (getComputedStyle(el).display === "none" || r.width === 0 || r.height === 0) continue;
        out.push({ sel, x: r.left, y: r.top, w: r.width, h: r.height });
      }
    }
    return out;
  }, OVERLAYS);
}

function overlapsIn(boxes: OverlayBox[]): string[] {
  const hits: string[] = [];
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (ox > 0.5 && oy > 0.5) {
        hits.push(`${a.sel} overlaps ${b.sel} by ${Math.round(ox)}x${Math.round(oy)}px`);
      }
    }
  }
  return hits;
}

/** Open a bundled example by name and switch to the Toolpaths tab. */
async function openExample(page: Page, name: string): Promise<void> {
  await page.goto(APP_URL);
  await waitForApp(page);
  const card = page.locator(".welcome-example-card", { hasText: name });
  await card.scrollIntoViewIfNeeded();
  await card.click();
  await expect(page.locator(".welcome-backdrop")).toHaveCount(0);
  await page
    .getByRole("button", { name: "No thanks" })
    .click({ timeout: 2000 })
    .catch(() => {});
  await page.locator(".rtab", { hasText: "Toolpaths" }).click();
}

test("no preview overlay covers another on a two-sided job", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openExample(page, "Flip Spacer Block");
  await openPreview3D(page);

  const boxes = await visibleOverlays(page);
  // Control: the two-sided job must actually be showing the optional chrome, or
  // this is a clean run over an empty set. The side toggle is the whole reason
  // this scene was chosen.
  expect(
    boxes.map((b) => b.sel),
    "the Side A / Side B toggle is not showing — this is not a two-sided scene",
  ).toContain(".webgl-side-toggle");
  expect(boxes.map((b) => b.sel)).toContain(".webgl-axes");

  expect(overlapsIn(boxes), overlapsIn(boxes).join("\n")).toEqual([]);
});

test("no preview overlay covers another while simulating", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openExample(page, "Flip Spacer Block");
  await openPreview3D(page);

  await page.locator(".webgl-play-btn").click();
  // The scrubber and the tool label appear once the timeline has been built.
  await expect(page.locator(".webgl-scrub")).toBeVisible({ timeout: 30_000 });

  const boxes = await visibleOverlays(page);
  expect(
    boxes.map((b) => b.sel),
    "the simulation never reached the state this test is about",
  ).toEqual(expect.arrayContaining([".webgl-scrub", ".webgl-side-toggle"]));

  expect(overlapsIn(boxes), overlapsIn(boxes).join("\n")).toEqual([]);
});
