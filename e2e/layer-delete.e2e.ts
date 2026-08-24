/**
 * Deleting a layer, through the real button and the real confirmation.
 *
 * An e2e because the fault was UI code doing model work: `layersBar` filtered
 * `doc.entities` and `doc.layers` directly rather than going through the
 * document, so it skipped every invariant the document keeps. Unit tests cover
 * `removeLayer`; only this covers whether the button calls it.
 */
import { expect, openDoc, test } from "./appFixture";

const DOC = JSON.stringify({
  version: 3,
  canvas: { width: 200, height: 160 },
  displayUnit: "mm",
  layers: [
    { id: "layer-0", name: "A", color: "#8ab4f8", visible: true, locked: false },
    { id: "layer-b", name: "B", color: "#ff8888", visible: true, locked: false },
  ],
  activeLayerId: "layer-0",
  entities: [
    {
      type: "line",
      id: "b1",
      a: { x: 20, y: 20 },
      b: { x: 80, y: 20 },
      isConstruction: false,
      layerId: "layer-b",
    },
    {
      type: "line",
      id: "b2",
      a: { x: 20, y: 60 },
      b: { x: 80, y: 60 },
      isConstruction: false,
      layerId: "layer-b",
    },
    {
      type: "circle",
      id: "a1",
      center: { x: 140, y: 40 },
      radius: 15,
      isConstruction: false,
      layerId: "layer-0",
    },
  ],
  constraints: [{ id: "cx", type: "parallel", entities: ["b1", "b2"], points: [], params: [] }],
  dimensions: [
    {
      id: "d1",
      type: "distance",
      entities: [],
      value: 40,
      offset: 10,
      points: [
        { entityId: "b1", key: "a" },
        { entityId: "b2", key: "a" },
      ],
    },
  ],
  variables: [],
  bindings: [],
  patterns: [],
  operations: [
    {
      id: "op1",
      name: "Cut B",
      type: "profile",
      entityIds: ["b1", "b2"],
      side: "outside",
      toolType: "end-mill",
      toolNumber: 1,
      diameter: 3,
      feedrate: 600,
      plungeRate: 200,
      spindleSpeed: 12000,
      safeZ: 5,
      depth: -3,
      stepdown: 1.5,
      stepover: 0.4,
    },
  ],
});

type P = import("@playwright/test").Page;

const state = (page: P) =>
  page.evaluate(() => {
    const d = (window as any).__app.doc;
    return {
      layers: d.layers.map((l: any) => l.name),
      hasOrigin: d.entities.some((e: any) => e.id === "__origin__"),
      entities: d.entities
        .filter((e: any) => e.id !== "__origin__")
        .map((e: any) => e.id)
        .sort(),
      constraints: d.constraints.length,
      dimensions: d.dimensions.length,
      opEntityIds: d.operations[0]?.entityIds ?? [],
    };
  });

/** Click the delete button on row `i` of the layers panel. */
const clickDelete = (page: P, i: number) =>
  page.evaluate((n) => {
    const rows = [...document.querySelectorAll(".layer-row")];
    (rows[n].querySelector("button.danger") as HTMLButtonElement)?.click();
  }, i);

test("deleting a layer prunes everything that pointed at its geometry", async ({ page }) => {
  await openDoc(page, DOC);
  await clickDelete(page, 1); // layer B, which holds b1 and b2
  await page.waitForTimeout(300);
  await page
    .getByRole("button", { name: /^Delete$/ })
    .first()
    .click();
  await page.waitForTimeout(400);

  const s = await state(page);
  expect(s.layers).toEqual(["A"]);
  expect(s.entities).toEqual(["a1"]);
  // The three that used to be left dangling.
  expect(s.constraints).toBe(0);
  expect(s.dimensions).toBe(0);
  expect(s.opEntityIds).toEqual([]);
});

test("deleting the default layer does not take the origin with it", async ({ page }) => {
  // Every document carries a hidden PointEntity on layer-0.
  await openDoc(page, DOC);
  expect((await state(page)).hasOrigin).toBe(true);

  await clickDelete(page, 0); // layer A === layer-0
  await page.waitForTimeout(300);
  await page
    .getByRole("button", { name: /^Delete$/ })
    .first()
    .click();
  await page.waitForTimeout(400);

  const s = await state(page);
  expect(s.layers).toEqual(["B"]);
  expect(s.hasOrigin).toBe(true);
  expect(s.entities).toEqual(["b1", "b2"]); // only layer A's circle went
});

test("the confirmation counts the user's objects, not the hidden origin", async ({ page }) => {
  await openDoc(page, DOC);
  await clickDelete(page, 0); // layer-0 holds one circle, plus the origin
  await page.waitForTimeout(300);

  const text = await page.evaluate(
    () => document.body.textContent?.match(/contains \d+ objects?/)?.[0] ?? "none",
  );
  expect(text).toBe("contains 1 object");
});
