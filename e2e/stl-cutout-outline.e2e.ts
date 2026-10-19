/**
 * The cutout outline offered at STL import, through the real dialog.
 *
 * The bug this guards shipped green: the outline was traced from the height
 * BYTES at `>= 1`, which is "above the base plane" and not "part of the model",
 * so a mesh spanning its own bounding box produced a rectangle around the whole
 * heightfield and called it the perimeter. No unit test could see it, because
 * every fixture had an unmodelled margin — the one case where the two questions
 * happen to have the same answer.
 *
 * So both shapes are driven here: one with a silhouette and one without.
 */

import type { Page } from "@playwright/test";
import { binarySTL, hemisphere, steppedBlock } from "../test/stlFixtures";
import { APP_URL, expect, hoverFileSubmenu, test, waitForApp } from "./appFixture";

async function freshProject(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(APP_URL);
  await waitForApp(page);
  const welcome = page.locator(".welcome-backdrop");
  await welcome.locator(".welcome-card", { hasText: "New Project" }).click();
  const npd = page.locator("#npd-backdrop");
  await npd.getByRole("button", { name: "Create Project" }).click();
  await expect(npd).toHaveCount(0);
}

async function importSTL(page: Page, buffer: Buffer, name: string): Promise<void> {
  const chooser = page.waitForEvent("filechooser");
  await page.locator("#topbar").getByText("File", { exact: true }).click();
  await hoverFileSubmenu(page, "Import");
  await page.getByText("Import 3D Model (STL)…").click();
  await (await chooser).setFiles({ name, mimeType: "model/stl", buffer });
}

/** Every closed polyline in the document, with its shoelace area in mm². */
async function polylines(page: Page): Promise<{ area: number; closed: boolean; n: number }[]> {
  return page.evaluate(() => {
    const doc = (window as { __app?: any }).__app.project.doc;
    return doc.entities
      .filter((e: any) => e.type === "polyline")
      .map((e: any) => {
        let a = 0;
        for (let i = 0; i < e.points.length; i++) {
          const j = (i + 1) % e.points.length;
          a += e.points[i].x * e.points[j].y - e.points[j].x * e.points[i].y;
        }
        return { area: Math.abs(a / 2), closed: e.closed, n: e.points.length };
      });
  });
}

test("a model with a silhouette gets its true footprint, not its bounding box", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await freshProject(page);

  // A 40mm dome. Its footprint is a circle of area pi*20^2 = 1257mm², inscribed
  // in a 40x40 = 1600mm² bounding box — the two are far enough apart that a
  // trace returning the box cannot be mistaken for a trace returning the disc.
  await importSTL(page, Buffer.from(binarySTL(hemisphere(20, 48, 96))), "dome.stl");
  const dialog = page.locator("#stl-backdrop");
  await expect(dialog).toBeVisible();

  const checkbox = dialog.locator('input[type="checkbox"]');
  await expect(checkbox).toBeVisible();
  await expect(checkbox).toBeEnabled();
  await expect(checkbox).toBeChecked();
  // happy-dom has no layout engine and calls a display:none control visible, so
  // the only honest check that this control REACHED the user is a real box.
  const box = await checkbox.boundingBox();
  expect(box?.width ?? 0).toBeGreaterThan(0);

  await dialog.getByRole("button", { name: "Place" }).click();
  await expect(dialog).toHaveCount(0);

  const loops = await polylines(page);
  expect(loops).toHaveLength(1);
  expect(loops[0].closed).toBe(true);
  expect(loops[0].area).toBeGreaterThan(Math.PI * 400 * 0.95);
  expect(loops[0].area).toBeLessThan(Math.PI * 400 * 1.05);
  // The failure mode, stated as its own assertion: not the 40x40 bounding box.
  expect(loops[0].area).toBeLessThan(1600 * 0.9);

  // Smoothed against the sampling pitch AND the conservative mask's own cell of
  // outward error (see coverageSmoothingTolMM), so it is a workable vector rather
  // than one vertex per pixel of staircase — a 40mm disc at 0.1mm/cell is ~139.
  expect(loops[0].n).toBeGreaterThan(8);
  expect(loops[0].n).toBeLessThan(250);
});

test("a model that fills its footprint has the option withdrawn, and gets no rectangle", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await freshProject(page);

  // A stepped block covers every cell of its own bounding box. There is no
  // covered/uncovered boundary anywhere inside the grid, so no trace of any kind
  // can find a perimeter — the only loop available is the frame itself.
  await importSTL(page, Buffer.from(binarySTL(steppedBlock(40, 40, 5, 5))), "steps.stl");
  const dialog = page.locator("#stl-backdrop");
  await expect(dialog).toBeVisible();

  const checkbox = dialog.locator('input[type="checkbox"]');
  await expect(checkbox).toBeDisabled();
  await expect(checkbox).not.toBeChecked();
  await expect(dialog).toContainText("fills its whole footprint");

  await dialog.getByRole("button", { name: "Place" }).click();
  await expect(dialog).toHaveCount(0);

  // The image landed; the rectangle did not.
  expect(
    await page.evaluate(
      () =>
        (window as { __app?: any }).__app.project.doc.entities.filter(
          (e: any) => e.type === "image",
        ).length,
    ),
  ).toBe(1);
  expect(await polylines(page)).toHaveLength(0);
});

test("the option follows the up axis, because the silhouette does", async ({ page }) => {
  test.setTimeout(120_000);
  await freshProject(page);

  // A staircase spans its bounding box solidly from +Z — 0 of 160000 cells
  // uncovered — and from +X it is the step profile, 40% empty. Same mesh, same
  // file, one control, opposite answers, and the checkbox has to keep up the way
  // the plinth warning does. (Measured, not reasoned: a dome was the obvious
  // choice here and is wrong — from +Y it is a half-disc, which still leaves its
  // box corners empty.)
  await importSTL(page, Buffer.from(binarySTL(steppedBlock(40, 40, 5, 5))), "steps.stl");
  const dialog = page.locator("#stl-backdrop");
  const checkbox = dialog.locator('input[type="checkbox"]');
  const upAxis = dialog.locator("select").nth(1);

  await expect(checkbox).toBeDisabled();
  await expect(dialog).toContainText("fills its whole footprint");

  // Turn the model and the perimeter exists — the option returns, and returns
  // CHECKED, because the user never said they did not want it.
  await upAxis.selectOption("+X");
  await expect(checkbox).toBeEnabled();
  await expect(checkbox).toBeChecked();
  await expect(dialog).not.toContainText("fills its whole footprint");

  // Unticking is a decision, and it has to survive the model turning again.
  await checkbox.uncheck();
  await upAxis.selectOption("+Z");
  await upAxis.selectOption("+X");
  await expect(checkbox).toBeEnabled();
  await expect(checkbox).not.toBeChecked();
});

test("the Trace Outline dialog reaches the user, and every control has a box", async ({ page }) => {
  test.setTimeout(120_000);
  await freshProject(page);

  // Import WITHOUT the automatic outline, so anything traced below came from
  // this dialog and not from the import that preceded it.
  await importSTL(page, Buffer.from(binarySTL(hemisphere(20, 48, 96))), "dome.stl");
  const importDialog = page.locator("#stl-backdrop");
  await importDialog.locator('input[type="checkbox"]').uncheck();
  await importDialog.getByRole("button", { name: "Place" }).click();
  await expect(importDialog).toHaveCount(0);
  expect(await polylines(page)).toHaveLength(0);

  // The image is selected after placement, so the Properties button is live.
  await page.getByRole("button", { name: /Trace Outline/ }).click();
  const trace = page.locator("#trace-dialog-backdrop");
  await expect(trace).toBeVisible();

  // happy-dom calls a display:none control visible. Only a real layout engine
  // can say these four reached the user, and an unreachable slider is this
  // project's recurring way of shipping a dead control.
  for (const label of ["Threshold", "Mode", "Smoothing", "Ignore specks under"]) {
    const control = trace.locator(".tp-field", { hasText: label }).locator("input, select").first();
    const box = await control.boundingBox();
    expect(box?.width ?? 0, `${label} has no width`).toBeGreaterThan(0);
  }

  // The cutout checkbox is the newest control here, so it gets the same test:
  // an imported model in outer mode arrives with it ticked, and it has a box.
  const cutout = trace.locator("label", { hasText: "Also cut it out" }).locator("input");
  await expect(cutout).toBeChecked();
  expect((await cutout.boundingBox())?.width ?? 0, "cutout checkbox has no width").toBeGreaterThan(
    0,
  );

  // Withdrawn where it would mean something else — "all contours" would cut every
  // hole to the outside as well — and the tick survives the round trip, rather
  // than the toolpath vanishing because the user looked at the other mode.
  const modeSel = trace.locator("select").first();
  await modeSel.selectOption("all");
  await expect(cutout).toBeDisabled();
  await expect(cutout).not.toBeChecked();
  await modeSel.selectOption("outer");
  await expect(cutout).toBeEnabled();
  await expect(cutout).toBeChecked();

  // The stats line states what will be placed, in mm, before it is placed.
  await expect(trace.locator("div", { hasText: /closed loop/ }).first()).toContainText("mm");

  await trace.getByRole("button", { name: "Trace & Place" }).click();
  await expect(trace).toHaveCount(0);

  const loops = await polylines(page);
  expect(loops).toHaveLength(1);
  expect(loops[0].closed).toBe(true);
  expect(loops[0].area).toBeGreaterThan(Math.PI * 400 * 0.9);
  expect(loops[0].area).toBeLessThan(1600 * 0.95);
});

/** Every CAM operation on the document, flattened to what a cutout must be. */
async function operations(
  page: Page,
): Promise<{ type: string; side: string; depth: number; entityIds: string[]; tabs: boolean }[]> {
  return page.evaluate(() => {
    const doc = (window as { __app?: any }).__app.project.doc;
    return doc.operations.map((o: any) => ({
      type: o.type,
      side: o.side,
      depth: o.depth,
      entityIds: o.entityIds,
      tabs: !!o.tabs?.enabled,
    }));
  });
}

test("the traced perimeter arrives with the toolpath that cuts the part free", async ({ page }) => {
  test.setTimeout(120_000);
  await freshProject(page);

  // The whole point of tracing a perimeter is parting the model off, and the
  // import used to hand back an outline and a sentence telling the user to go
  // and add the operation themselves.
  await importSTL(page, Buffer.from(binarySTL(hemisphere(20, 48, 96))), "dome.stl");
  const dialog = page.locator("#stl-backdrop");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("tabbed Profile cutout");
  await dialog.getByRole("button", { name: "Place" }).click();
  await expect(dialog).toHaveCount(0);

  const loops = await polylines(page);
  expect(loops).toHaveLength(1);

  const ops = await operations(page);
  expect(ops).toHaveLength(1);
  expect(ops[0].type).toBe("profile");
  expect(ops[0].side).toBe("outside");
  expect(ops[0].tabs).toBe(true);
  // Through the stock, and cutting the traced outline — not the image entity,
  // which is the other thing on the canvas and would carve the whole relief.
  const stock = await page.evaluate(
    () => (window as { __app?: any }).__app.project.doc.stockThickness,
  );
  expect(ops[0].depth).toBe(-stock);
  const polyIds = await page.evaluate(() =>
    (window as { __app?: any }).__app.project.doc.entities
      .filter((e: any) => e.type === "polyline")
      .map((e: any) => e.id),
  );
  expect(ops[0].entityIds).toEqual(polyIds);
});

test("a model with no perimeter gets no outline AND no cutout toolpath", async ({ page }) => {
  test.setTimeout(120_000);
  await freshProject(page);

  // The positive control for the test above: with the option withdrawn, neither
  // the geometry nor the operation may appear. Asserting only "no operations"
  // would pass just as well if the feature had never been wired up at all.
  await importSTL(page, Buffer.from(binarySTL(steppedBlock(40, 40, 5, 5))), "steps.stl");
  const dialog = page.locator("#stl-backdrop");
  await expect(dialog.locator('input[type="checkbox"]')).toBeDisabled();
  await dialog.getByRole("button", { name: "Place" }).click();
  await expect(dialog).toHaveCount(0);

  expect(await polylines(page)).toHaveLength(0);
  expect(await operations(page)).toHaveLength(0);
});
