/**
 * The version-control help is worth nothing if nobody can reach it, and reach
 * is exactly what a DOM test cannot judge: happy-dom has no layout engine, so a
 * topic pushed past the end of a fixed-height sidebar reports as perfectly
 * visible. This topic also introduced a new CATEGORY, which is another control
 * in the filter row above that list.
 *
 * So this drives the real browser: open Help, find the topic the way a person
 * would (search), click it, and check that what appears is actually on screen
 * and carries the command they came for.
 */
import { expect, test, waitForApp, APP_URL } from "./appFixture";
import type { Page } from "@playwright/test";

async function newProject(page: Page): Promise<void> {
  const welcome = page.locator(".welcome-backdrop");
  await welcome.locator(".welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
  await expect(welcome).toHaveCount(0);
}

test("Help reaches the version-control topic and shows how to install the merge driver", async ({
  page,
}) => {
  await page.goto(APP_URL);
  await waitForApp(page);
  await newProject(page);

  await page.keyboard.press("F1");
  const dialog = page.locator(".help-dialog");
  await expect(dialog).toBeVisible();

  // Search rather than scroll: it is how anyone would actually find this, and
  // it proves the topic's keywords earn their place.
  await dialog.locator(".help-search-input").fill("git");
  const item = dialog.locator(".help-nav-item", { hasText: "Version Control" });
  await expect(item).toHaveCount(1);

  // Reachable, not merely present. A row laid out beyond a container that
  // cannot scroll has a zero-sized box while every DOM assertion still passes.
  const box = await item.boundingBox();
  expect(box, "the topic row has no box — it is laid out somewhere unreachable").not.toBeNull();
  expect(box?.width ?? 0).toBeGreaterThan(0);
  expect(box?.height ?? 0).toBeGreaterThan(0);

  await item.click();

  // The thing people open this for: the command that installs the driver, and
  // the URL it downloads. If either stops rendering the topic is decoration.
  const body = dialog.locator(".help-dialog-body");
  await expect(body).toContainText("rapidcam-merge.mjs");
  await expect(body).toContainText("merge.rcam.driver");

  const snippet = body.locator("pre, code").filter({ hasText: "rapidcam-merge.mjs" }).first();
  const snippetBox = await snippet.boundingBox();
  expect(snippetBox, "the install snippet is not laid out on screen").not.toBeNull();
  expect(snippetBox?.width ?? 0).toBeGreaterThan(0);
});
