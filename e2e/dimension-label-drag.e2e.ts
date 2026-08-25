/**
 * What a drag on a dimension's LABEL moves, in the real app.
 *
 * The reported bug was that dragging the label also moved the dimension line.
 * Both placement mechanisms ran on the one drag — `dragDimensionTo` (the shaft's
 * perpendicular standoff) and an accumulated `textOffset` — so a 10mm drag moved
 * the line 10mm and the label 20mm.
 *
 * The unit tests fabricate their own ToolPointerEvent, so they prove the tool's
 * logic and nothing about whether the modifier survives the trip from a real
 * browser event through `App.toolEvent`. That wiring is exactly what this spec
 * exists to pin: an Alt-drag that arrives at the tool with `altKey` lost is
 * indistinguishable, at the unit level, from a correct implementation.
 */
import { test, expect, waitForApp } from "./appFixture";
import type { Page } from "@playwright/test";

const LINE_ID = "e2e-line";
const DIM_ID = "e2e-dim";

/** A 100mm line along y=0 with a horizontal dimension standing 20mm above it. */
async function seed(page: Page): Promise<void> {
  await page.evaluate(
    ([lineId, dimId]) => {
      const app = (window as any).__app;
      const doc = app.doc.snapshot();
      doc.entities.push({
        type: "line",
        a: { x: 0, y: 0 },
        b: { x: 100, y: 0 },
        id: lineId,
        selected: false,
        isConstruction: false,
        layerId: app.doc.activeLayerId,
      });
      doc.dimensions.push({
        id: dimId,
        type: "horizontal",
        points: [
          { entityId: lineId, key: "a" },
          { entityId: lineId, key: "b" },
        ],
        entities: [],
        value: 100,
        driving: true,
        offset: 20,
      });
      app.doc.restore(doc);
      app.doc.emitChange();
    },
    [LINE_ID, DIM_ID],
  );
}

/** Client coords of a world point. */
async function toPx(page: Page, mm: [number, number]) {
  return page.evaluate(([x, y]) => {
    const app = (window as any).__app;
    const p = app.view.worldToScreen({ x, y });
    const r = app.canvas.getBoundingClientRect();
    return { x: r.left + p.x, y: r.top + p.y };
  }, mm);
}

const readDim = (page: Page) =>
  page.evaluate(
    (id) => {
      const d = (window as any).__app.doc.dimensions.find((x: any) => x.id === id);
      return { offset: d.offset, textOffset: d.textOffset ?? null };
    },
    DIM_ID,
  );

/** Press at a world point and drag to another, in several moves. */
async function dragWorld(page: Page, from: [number, number], to: [number, number]) {
  const a = await toPx(page, from);
  const b = await toPx(page, to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  // Several moves: the first crosses the drag threshold, the rest do the work.
  for (let i = 1; i <= 4; i++) {
    await page.mouse.move(a.x + ((b.x - a.x) * i) / 4, a.y + ((b.y - a.y) * i) / 4);
  }
  await page.mouse.up();
}

/** The label sits mid-span, on the shaft, until it is dragged off. */
const LABEL: [number, number] = [50, 20];
/** A point on the dimension line well clear of the label. */
const SHAFT: [number, number] = [20, 20];

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/");
  await waitForApp(page);
  await page.locator(".welcome-backdrop .welcome-card", { hasText: "New Project" }).click();
  const npd = page.locator("#npd-backdrop");
  await expect(npd).toBeVisible();
  await npd.getByRole("button", { name: "Create Project" }).click();
  await expect(npd).toHaveCount(0);
  await seed(page);
});

test("grabbing the label names both grips in the status bar", async ({ page }) => {
  const hint = page.locator(".status-item", { hasText: "Drag to move the label" });
  await expect(hint).toHaveCount(0);

  const label = await toPx(page, LABEL);
  await page.mouse.move(label.x, label.y);
  await page.mouse.down();
  await expect(hint).toBeVisible();

  await page.mouse.up();
  await expect(hint).toHaveCount(0); // and it goes away again
});

test("dragging the label moves it alone, leaving the dimension line put", async ({ page }) => {
  const before = await readDim(page);
  await dragWorld(page, LABEL, [50, 40]);
  const after = await readDim(page);

  expect(after.offset).toBeCloseTo(before.offset, 3); // the shaft did NOT move
  expect(after.textOffset).not.toBeNull(); // the label did
  expect(after.textOffset!.y).toBeGreaterThan(15);
});

test("dragging the dimension line moves the whole dimension", async ({ page }) => {
  await dragWorld(page, SHAFT, [20, 40]);
  const dim = await readDim(page);

  expect(dim.offset).toBeGreaterThan(35); // the shaft followed the cursor
  expect(dim.textOffset).toBeNull(); // and the text did not move on its own
});
