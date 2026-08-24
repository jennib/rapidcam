/**
 * Filleting two lines that do not already meet, at a real viewport scale.
 *
 * The corner is offered only when both near ends fall within the pick radius of
 * the cursor — and that radius is `HIT_PX / scale`, so how much of a gap
 * qualifies depends entirely on the zoom. A unit ToolContext uses `scale: 1`,
 * where the radius is 16 MILLIMETRES and almost any gap passes. Only the
 * running app says whether the guard is the right size in practice.
 */
import type { Page } from "@playwright/test";
import { expect, openDoc, test } from "./appFixture";

const doc = (entities: unknown[]) =>
  JSON.stringify({
    version: 3,
    canvas: { width: 220, height: 160 },
    displayUnit: "mm",
    layers: [{ id: "layer-0", name: "Default", color: "#cdd2da", visible: true, locked: false }],
    activeLayerId: "layer-0",
    entities,
    constraints: [],
    dimensions: [],
    variables: [],
    bindings: [],
    patterns: [],
    operations: [],
  });
const L = (id: string, ax: number, ay: number, bx: number, by: number) => ({
  type: "line",
  id,
  a: { x: ax, y: ay },
  b: { x: bx, y: by },
  isConstruction: false,
  layerId: "layer-0",
});

/** Two lines stopping 6mm short of the corner they would make at (120,60). */
const GAP = doc([L("h", 30, 60, 114, 60), L("v", 120, 66, 120, 140)]);

async function toPx(page: Page, mm: [number, number]) {
  return page.evaluate(([x, y]) => {
    const app = (
      window as unknown as {
        __app: {
          view: { worldToScreen(p: { x: number; y: number }): { x: number; y: number } };
          canvas: HTMLElement;
        };
      }
    ).__app;
    const p = app.view.worldToScreen({ x, y });
    const r = app.canvas.getBoundingClientRect();
    return { x: r.left + p.x, y: r.top + p.y };
  }, mm);
}
const lines = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as {
        __app: {
          doc: {
            entities: {
              id: string;
              type: string;
              a?: { x: number; y: number };
              b?: { x: number; y: number };
            }[];
          };
        };
      }
    ).__app.doc.entities
      .filter((e) => e.type === "line")
      .map((e) => ({ id: e.id, a: [e.a!.x, e.a!.y], b: [e.b!.x, e.b!.y] })),
  );
const arcs = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { __app: { doc: { entities: { type: string; radius?: number }[] } } }
    ).__app.doc.entities
      .filter((e) => e.type === "arc")
      .map((e) => e.radius),
  );

/** Click the corner and type a value into the prompt it opens. */
async function filletAt(page: Page, mm: [number, number], value: string) {
  await page.locator('button.tool-btn[data-tip^="Fillet"]').click();
  const p = await toPx(page, mm);
  await page.mouse.move(p.x, p.y);
  await page.mouse.click(p.x, p.y);
  const field = page.locator("input:focus");
  await expect(field).toBeVisible({ timeout: 3000 });
  await field.fill(value);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(250);
}

test("a corner is offered where two lines would meet, and the fillet lands there", async ({
  page,
}) => {
  await openDoc(page, GAP);
  await filletAt(page, [120, 60], "8");

  expect(await arcs(page)).toEqual([8]);
  const ls = await lines(page);
  const h = ls.find((l) => l.id === "h")!;
  const v = ls.find((l) => l.id === "v")!;
  // Tangent points sit 8mm back from the corner along each leg.
  expect(h.b[0]).toBeCloseTo(112, 1);
  expect(v.a[1]).toBeCloseTo(68, 1);
});

test("radius 0 closes the corner — the two lines meet and stay joined", async ({ page }) => {
  await openDoc(page, GAP);
  await filletAt(page, [120, 60], "0");

  expect(await arcs(page)).toEqual([]);
  const ls = await lines(page);
  expect(ls.find((l) => l.id === "h")!.b).toEqual([120, 60]);
  expect(ls.find((l) => l.id === "v")!.a).toEqual([120, 60]);

  // The join is a constraint, not a coincidence of coordinates: without it the
  // two come apart the moment either line is moved.
  const joined = await page.evaluate(() =>
    (
      window as unknown as {
        __app: { doc: { constraints: { type: string; points: { entityId: string }[] }[] } };
      }
    ).__app.doc.constraints.some(
      (c) =>
        c.type === "coincident" &&
        c.points.some((p) => p.entityId === "h") &&
        c.points.some((p) => p.entityId === "v"),
    ),
  );
  expect(joined).toBe(true);
});

test("hovering well away from the crossing offers no corner", async ({ page }) => {
  // The guard, at a real scale: hovering the middle of a line must not conjure
  // the corner its extension makes with something else.
  await openDoc(page, GAP);
  await page.locator('button.tool-btn[data-tip^="Fillet"]').click();
  const p = await toPx(page, [60, 60]);
  await page.mouse.move(p.x, p.y);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  await expect(page.locator("input:focus")).toHaveCount(0);
  expect(await arcs(page)).toEqual([]);
});
