/**
 * The zero of a new drawing, on the roads only the real app has: the blank it
 * opens with, a drawing dropped on that, and a design dropped after it. The rest
 * is in test/defaultOrigin.test.ts.
 */
import type { Page } from "@playwright/test";
import { serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { APP_URL, expect, test, waitForApp } from "./appFixture";

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100"><rect x="10" y="10" width="20" height="20"/></svg>`;

/** A design with its own zero, or one that does not say. */
function design(says: boolean): string {
  const doc = new CADDocument({ width: 200, height: 150 });
  doc.origin = { x: "right", y: "front", z: "top" };
  doc.add(new RectEntity({ x: 10, y: 10 }, { x: 60, y: 40 }));
  const { origin, ...rest } = serializeDoc(doc, "part");
  return JSON.stringify(says ? { ...rest, origin } : rest);
}

const drop = (page: Page, name: string, type: string, text: string) =>
  page.evaluate(
    ([name, type, text]) => {
      const dt = new DataTransfer();
      dt.items.add(new File([text], name, { type }));
      for (const kind of ["dragenter", "dragover", "drop"])
        document.body.dispatchEvent(
          new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer: dt }),
        );
    },
    [name, type, text],
  );

const seen = (page: Page) =>
  page.evaluate(() => {
    const { doc } = (window as any).__app;
    const { x, y, z } = doc.origin;
    return `${doc.entities.length - 1} drawn, zero ${x} ${y} ${z}`;
  });

test("Machine Settings' zero is on new drawings and on nothing else", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(APP_URL);
  await waitForApp(page);
  expect(await seen(page)).toBe("0 drawn, zero left front top");

  await page.locator(".welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
  await expect(page.locator(".welcome-backdrop")).toHaveCount(0);
  expect(await seen(page)).toBe("0 drawn, zero left front top");
  await page.getByRole("button", { name: /^Machine/ }).click();
  await page.getByLabel("Zero on new drawings", { exact: true }).selectOption("center-back");
  await page.getByLabel("Z0 on new drawings").selectOption("bed");
  await page.locator(".post-settings-buttons .btn-primary").click();
  expect(await seen(page), "the open drawing").toBe("0 drawn, zero left front top");

  // The blank the app opens with next time, and a drawing imported into it.
  await page.reload();
  await waitForApp(page);
  expect(await seen(page)).toBe("0 drawn, zero center back bed");
  await drop(page, "tag.svg", "image/svg+xml", SVG);
  await expect.poll(() => seen(page)).toBe("1 drawn, zero center back bed");
});

test("New Project opens at Machine Settings' zero", async ({ page }) => {
  await page.addInitScript(() => {
    if (window === window.top)
      localStorage.setItem("rcam:machine:default-origin", "center-back-bed");
  });
  await page.goto(APP_URL);
  await waitForApp(page);
  await page.locator(".welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
  await expect.poll(() => seen(page)).toBe("0 drawn, zero center back bed");
  await page.getByRole("button", { name: /^Machine/ }).click();
  await expect(page.getByLabel("Zero on new drawings", { exact: true })).toHaveValue("center-back");
  await page.getByLabel("Zero on new drawings", { exact: true }).scrollIntoViewIfNeeded();
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
});

for (const [says, zero] of [
  [true, "right front top"],
  [false, "left front top"],
] as const)
  test(`a design that ${says ? "says its zero" : "does not"} opens at ${zero}`, async ({ page }) => {
    await page.addInitScript(() => {
      if (window === window.top)
        localStorage.setItem("rcam:machine:default-origin", "center-back-bed");
    });
    await page.goto(APP_URL);
    await waitForApp(page);
    expect(await seen(page)).toBe("0 drawn, zero center back bed");
    await drop(page, "part.rcam", "", design(says));
    await expect.poll(() => seen(page)).toBe(`1 drawn, zero ${zero}`);
  });
