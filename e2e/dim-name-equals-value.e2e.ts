import type { Page } from "@playwright/test";
import { expect, openDoc, test } from "./appFixture";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { LineEntity } from "../src/model/entities";
import { serializeDoc } from "../src/io/fileio";
import type { Unit } from "../src/core/units";

/**
 * Typing `length=70` into a dimension creates the variable and binds the
 * dimension to it. A unit test cannot reach App.commitDimValue, which is where
 * the variable and the dimension must land, undo and roll back as ONE edit.
 *
 * The pinned-base triangle from dim-retry: |CA| = 50 can reach about 40..120.
 */
function triangle(unit: Unit = "mm"): string {
  const doc = new CADDocument({ width: 300, height: 200 }, unit);
  const ca = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 40, y: 40 })) as LineEntity;
  const cb = doc.add(new LineEntity({ x: 80, y: 0 }, { x: 40, y: 40 })) as LineEntity;
  doc.addConstraint(
    makeConstraint("fixedPoint", { points: [{ entityId: ca.id, key: "a" }], params: [0, 0] }),
  );
  doc.addConstraint(
    makeConstraint("fixedPoint", { points: [{ entityId: cb.id, key: "a" }], params: [80, 0] }),
  );
  doc.addConstraint(
    makeConstraint("coincident", {
      points: [
        { entityId: ca.id, key: "b" },
        { entityId: cb.id, key: "b" },
      ],
    }),
  );
  doc.addDimension(
    makeDimension("distance", {
      points: [
        { entityId: ca.id, key: "a" },
        { entityId: ca.id, key: "b" },
      ],
      value: 50,
      offset: 12,
    }),
  );
  doc.addDimension(
    makeDimension("distance", {
      points: [
        { entityId: cb.id, key: "a" },
        { entityId: cb.id, key: "b" },
      ],
      value: 40,
      offset: 12,
    }),
  );
  return JSON.stringify(serializeDoc(doc, "dim-name-equals-value"));
}

function openCaEditor(page: Page): Promise<string> {
  return page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const app = (window as any).__app;
    const dim = app.project.doc.dimensions.find(
      (d: { value: number }) => Math.round(d.value) === 50,
    );
    app.openDimEditor(dim);
    return dim.id as string;
  });
}

/** The live document state the feature is about. */
function state(page: Page, id: string) {
  return page.evaluate((dimId) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const doc = (window as any).__app.project.doc;
    const d = doc.dimensions.find((x: { id: string }) => x.id === dimId);
    return {
      value: Math.round(d.value * 1000) / 1000,
      expr: d.expr as string | undefined,
      vars: doc.variables.map((v: { name: string; expr: string; value: number }) => ({
        name: v.name,
        expr: v.expr,
        value: Math.round(v.value * 1000) / 1000,
      })),
    };
  }, id);
}

test("creates the variable, binds the dimension, and the variable then drives it", async ({
  page,
}) => {
  await openDoc(page, triangle());
  const id = await openCaEditor(page);
  const input = page.locator("input.dim-edit");
  await input.fill("length=70");
  await input.press("Enter");
  await expect(input).toHaveCount(0);

  expect(await state(page, id)).toEqual({
    value: 70,
    expr: "length",
    vars: [{ name: "length", expr: "70", value: 70 }],
  });

  // The binding is real: change the variable and the dimension follows.
  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const app = (window as any).__app;
    const v = app.project.doc.variables[0];
    app.project.doc.updateVariable(v.id, { expr: "60" });
    app.runSolve();
  });
  await expect.poll(async () => (await state(page, id)).value).toBe(60);
});

test("one undo removes both the variable and the binding", async ({ page }) => {
  await openDoc(page, triangle());
  const id = await openCaEditor(page);
  const input = page.locator("input.dim-edit");
  await input.fill("length=70");
  await input.press("Enter");
  await expect(input).toHaveCount(0);

  await page.locator("#scene").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Control+z");
  await expect.poll(() => state(page, id)).toEqual({ value: 50, vars: [] });
});

test("a value the solver refuses leaves no variable behind, and the retry lands", async ({
  page,
}) => {
  await openDoc(page, triangle());
  const id = await openCaEditor(page);
  const input = page.locator("input.dim-edit");

  await input.fill("length=200"); // unreachable: the rollback path
  await input.press("Enter");
  await expect(input).toBeVisible();
  expect(await state(page, id)).toEqual({ value: 50, vars: [] });

  // The same name must still be free for the corrected attempt.
  await input.fill("length=70");
  await input.press("Enter");
  await expect(input).toHaveCount(0);
  expect(await state(page, id)).toEqual({
    value: 70,
    expr: "length",
    vars: [{ name: "length", expr: "70", value: 70 }],
  });
});

test("in an inch document the number means inches", async ({ page }) => {
  await openDoc(page, triangle("in"));
  const id = await openCaEditor(page);
  const input = page.locator("input.dim-edit");
  await input.fill("length=3"); // 76.2 mm: inside the reachable band. 3 mm is not.
  await input.press("Enter");
  await expect(input).toHaveCount(0);
  expect(await state(page, id)).toEqual({
    value: 76.2,
    expr: "length",
    vars: [{ name: "length", expr: "3", value: 76.2 }],
  });
});

test("in an inch document a sum is inches, and opens again as it was stored", async ({ page }) => {
  await openDoc(page, triangle("in"));
  const id = await openCaEditor(page);
  const input = page.locator("input.dim-edit");
  await input.fill("1-5/8 + 1/2"); // 53.975 mm. Read as millimetres it is under 1.
  await input.press("Enter");
  await expect(input).toHaveCount(0);
  const stored = { value: 53.975, expr: "1 5/8in + 1/2in", vars: [] };
  expect(await state(page, id)).toEqual(stored);

  await page.evaluate((dimId) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const app = (window as any).__app;
    app.openDimEditor(app.project.doc.dimensions.find((d: { id: string }) => d.id === dimId));
  }, id);
  await expect(input).toHaveValue("1 5/8in + 1/2in");
  await input.press("Enter");
  await expect(input).toHaveCount(0);
  expect(await state(page, id)).toEqual(stored);
});

test("an existing name is refused and the variable keeps its value", async ({ page }) => {
  await openDoc(page, triangle());
  const id = await openCaEditor(page);
  const input = page.locator("input.dim-edit");
  await input.fill("length=70");
  await input.press("Enter");
  await expect(input).toHaveCount(0);

  await openBDimEditor(page);
  await input.fill("length=45");
  await input.press("Enter");
  await expect(page.locator(".dim-error")).toContainText("length");
  expect((await state(page, id)).vars).toEqual([{ name: "length", expr: "70", value: 70 }]);
});

function openBDimEditor(page: Page): Promise<void> {
  return page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const app = (window as any).__app;
    const dim = app.project.doc.dimensions.find((d: { expr?: string }) => !d.expr);
    app.openDimEditor(dim);
  });
}

test("the properties panel accepts it too", async ({ page }) => {
  await openDoc(page, triangle());
  const id = await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const doc = (window as any).__app.project.doc;
    const dim = doc.dimensions.find((d: { value: number }) => Math.round(d.value) === 50);
    doc.selectDimension(dim.id);
    return dim.id as string;
  });
  const field = page.locator("[data-dim-value]");
  await field.fill("length=70");
  await field.press("Enter");
  await expect
    .poll(() => state(page, id))
    .toEqual({
      value: 70,
      expr: "length",
      vars: [{ name: "length", expr: "70", value: 70 }],
    });

  // Refused in the panel: the reason is shown, not just a flash.
  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const doc = (window as any).__app.project.doc;
    doc.selectDimension(doc.dimensions.find((d: { expr?: string }) => !d.expr).id);
  });
  await field.fill("length=45");
  await field.press("Enter");
  await expect(page.locator("[data-dim-value-error]")).toContainText("length");
});
