/**
 * Explode turns text into curves, and says so when it can't.
 *
 * An e2e because both halves are wiring: the command is reached by keyboard and
 * by two menus, and the refusal has to arrive in the status bar. Unit tests
 * cover what explodeSelected returns; nothing but this covers whether anyone
 * acts on it. The silent no-op that started this was exactly a wiring bug —
 * the reason existed nowhere, and app.ts threw the boolean away.
 */
import { expect, openDoc, test } from "./appFixture";

const doc = (entities: unknown[]) =>
  JSON.stringify({
    version: 3,
    canvas: { width: 200, height: 160 },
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

const TEXT = {
  type: "text",
  id: "t1",
  text: "Ao",
  fontId: "roboto-regular",
  sizeMM: 20,
  position: { x: 20, y: 60 },
  angle: 0,
  isConstruction: false,
  layerId: "layer-0",
};
const CIRCLE = {
  type: "circle",
  id: "c1",
  center: { x: 100, y: 60 },
  radius: 15,
  isConstruction: false,
  layerId: "layer-0",
};

const kinds = (page: import("@playwright/test").Page) =>
  page.evaluate(() =>
    (window as any).__app.doc.entities
      .filter((e: any) => e.id !== "__origin__")
      .map((e: any) => e.type)
      .sort(),
  );
const select = (page: import("@playwright/test").Page, id: string | null) =>
  page.evaluate((eid) => {
    const app = (window as any).__app;
    for (const e of app.doc.entities) e.selected = e.id === eid;
    app.doc.emitChange();
  }, id);
const statusText = (page: import("@playwright/test").Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".status-item")].map((e) => e.textContent).join(" | "),
  );

test("text explodes into its outlines", async ({ page }) => {
  await openDoc(page, doc([TEXT]));
  await select(page, "t1");
  await page.keyboard.press("Control+Shift+J");
  await page.waitForTimeout(300);

  const after = await kinds(page);
  expect(after).not.toContain("text");
  // "Ao" is four rings: A outer + counter, o outer + counter.
  expect(after.filter((k: string) => k === "polyline")).toHaveLength(4);
});

test("the outlines land on the text, not at the origin", async ({ page }) => {
  await openDoc(page, doc([TEXT]));
  const before = await page.evaluate(() => {
    const t = (window as any).__app.doc.entities.find((e: any) => e.id === "t1");
    return t.bounds();
  });
  await select(page, "t1");
  await page.keyboard.press("Control+Shift+J");
  await page.waitForTimeout(300);

  const box = await page.evaluate(() => {
    const app = (window as any).__app;
    const xs: number[] = [];
    for (const e of app.doc.entities)
      if (e.type === "polyline") for (const p of e.points) xs.push(p.x);
    return { min: Math.min(...xs), max: Math.max(...xs) };
  });
  expect(box.min).toBeGreaterThan(before.min.x - 1);
  expect(box.max).toBeLessThan(before.max.x + 1);
});

test("geometry with no parts is refused OUT LOUD", async ({ page }) => {
  await openDoc(page, doc([CIRCLE]));
  await select(page, "c1");
  await page.keyboard.press("Control+Shift+J");
  await page.waitForTimeout(300);

  expect(await statusText(page)).toMatch(/already single objects/i);
  expect(await kinds(page)).toEqual(["circle"]); // and nothing was destroyed
});

test("a successful explode says nothing — the positive control", async ({ page }) => {
  // A status bar that talks on every path is a status bar nobody reads.
  await openDoc(page, doc([TEXT]));
  await select(page, "t1");
  await page.keyboard.press("Control+Shift+J");
  await page.waitForTimeout(300);
  expect(await statusText(page)).not.toMatch(/cannot|can't|already single|select something/i);
});

test("Join names the gap when the ends don't meet", async ({ page }) => {
  await openDoc(
    page,
    doc([
      {
        type: "line",
        id: "l1",
        a: { x: 10, y: 20 },
        b: { x: 60, y: 20 },
        isConstruction: false,
        layerId: "layer-0",
      },
      {
        type: "line",
        id: "l2",
        a: { x: 70, y: 20 },
        b: { x: 70, y: 70 },
        isConstruction: false,
        layerId: "layer-0",
      },
    ]),
  );
  await page.evaluate(() => {
    const app = (window as any).__app;
    for (const e of app.doc.entities) e.selected = e.type === "line";
    app.doc.emitChange();
  });
  await page.keyboard.press("Control+J");
  await page.waitForTimeout(300);

  expect(await statusText(page)).toMatch(/ends don't meet/i);
  expect(await kinds(page)).toEqual(["line", "line"]);
});
