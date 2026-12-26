/**
 * Capturing a material preset from a toolpath card — the last step of the
 * Material Test loop.
 *
 * Running a test engraves a grid whose squares are labelled with their own
 * power and speed, and each square IS an operation named to match its label
 * (`P80% F300`). You burn the grid, look at the board, find the square that
 * worked, and save the card with that name. Until now the last step was reading
 * the numbers off the board and typing them in again, which is the friction a
 * preset exists to remove.
 *
 * An e2e because the whole thing is DOM: the button only exists on a laser
 * document, it opens an app modal (this codebase has no native prompts), and
 * what it writes has to come back out of the picker in the toolpath dialog.
 */
import type { Page } from "@playwright/test";
import { expect, openDoc, test } from "./appFixture";
import { StorageKeys } from "../src/core/storageKeys";

const LASER_DOC = JSON.stringify({
  version: 3,
  canvas: { width: 200, height: 160 },
  displayUnit: "mm",
  machineKind: "laser",
  layers: [{ id: "layer-0", name: "Default", color: "#cdd2da", visible: true, locked: false }],
  activeLayerId: "layer-0",
  entities: [
    {
      type: "rectangle",
      id: "cell",
      p0: { x: 30, y: 30 },
      p1: { x: 130, y: 110 },
      isConstruction: false,
      layerId: "layer-0",
    },
  ],
  constraints: [],
  dimensions: [],
  variables: [],
  bindings: [],
  patterns: [],
  operations: [],
});

/** One laser operation, as a material-test cell would be: its own beam numbers. */
const CELL_OP = {
  id: "op-cell",
  name: "P80% F300",
  type: "profile",
  entityIds: ["cell"],
  side: "outside",
  toolType: "end-mill",
  toolNumber: 1,
  diameter: 0,
  feedrate: 300,
  plungeRate: 300,
  spindleSpeed: 0,
  safeZ: 5,
  depth: -3,
  stepdown: 1.5,
  stepover: 0.4,
  laserPower: 80,
  laserPasses: 2,
  laserOverride: true,
};

async function withOp(page: Page, op: unknown, extra: Record<string, unknown> = {}) {
  await openDoc(page, LASER_DOC);
  await page.evaluate(
    ([o, ex]) => {
      const doc = (window as unknown as { __app: { doc: Record<string, unknown> } }).__app.doc;
      Object.assign(doc, ex);
      (doc.operations as unknown[]).push(o);
      (doc as { emitChange(): void }).emitChange();
    },
    [op, extra] as [unknown, Record<string, unknown>],
  );
  await page.locator('.rtab[data-tab="cam"]').click();
  await page.waitForTimeout(250);
}

const presets = (page: Page) =>
  page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]"), StorageKeys.laserPresets);
const captureBtn = (page: Page) => page.locator('.tp-icon-btn[title*="material preset"]');

test("saves the card's beam settings under a name you choose", async ({ page }) => {
  await withOp(page, CELL_OP);
  await page.evaluate((key) => localStorage.removeItem(key), StorageKeys.laserPresets);

  await expect(captureBtn(page)).toHaveCount(1);
  await page.locator(".tp-op-item").hover();
  await captureBtn(page).click();
  await page.waitForTimeout(300);

  // An app modal, pre-filled with the operation's name — which for a test cell
  // is exactly the label engraved on the board.
  const input = page.locator("input:focus");
  await expect(input).toBeVisible();
  expect(await input.inputValue()).toBe("P80% F300");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);

  const saved = await presets(page);
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({
    name: "P80% F300",
    kind: "cut", // a profile op cuts
    feedrate: 300,
    laserPower: 80,
    laserPasses: 2,
  });
});

test("saves nothing when the name is cancelled", async ({ page }) => {
  await withOp(page, CELL_OP);
  await page.evaluate((key) => localStorage.removeItem(key), StorageKeys.laserPresets);
  await page.locator(".tp-op-item").hover();
  await captureBtn(page).click();
  await page.waitForTimeout(300);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  expect(await presets(page)).toEqual([]);
});

test("records what the layer actually cuts, not the operation's own numbers", async ({ page }) => {
  // An operation without `laserOverride` on a layer that carries a beam recipe
  // is cut with the LAYER's power and speed; its own fields are whatever they
  // happened to be. Saving those would record a recipe that was never run.
  await withOp(page, { ...CELL_OP, laserOverride: false, feedrate: 300, laserPower: 80 }, {});
  await page.evaluate(() => {
    const doc = (
      window as unknown as {
        __app: { doc: { layers: Record<string, unknown>[]; emitChange(): void } };
      }
    ).__app.doc;
    doc.layers[0].laser = { feedrate: 900, laserPower: 25, laserPasses: 4 };
    doc.emitChange();
  });
  await page.waitForTimeout(250);
  await page.evaluate((key) => localStorage.removeItem(key), StorageKeys.laserPresets);

  await page.locator(".tp-op-item").hover();
  await captureBtn(page).click();
  await page.waitForTimeout(300);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);

  const saved = await presets(page);
  expect(saved[0]).toMatchObject({ feedrate: 900, laserPower: 25, laserPasses: 4 });
});

test("a mill document has no capture button — there is no beam to record", async ({ page }) => {
  await openDoc(page, LASER_DOC.replace('"machineKind":"laser"', '"machineKind":"mill"'));
  await page.evaluate(
    (op) => {
      const doc = (
        window as unknown as { __app: { doc: { operations: unknown[]; emitChange(): void } } }
      ).__app.doc;
      doc.operations.push(op);
      doc.emitChange();
    },
    { ...CELL_OP, laserOverride: false },
  );
  await page.locator('.rtab[data-tab="cam"]').click();
  await page.waitForTimeout(250);

  // The positive control this test is worthless without: the card has to be on
  // screen, with its other actions, or "no capture button" would pass simply
  // because nothing rendered at all.
  await expect(page.locator(".tp-op-actions")).toHaveCount(1);
  await expect(page.locator('.tp-icon-btn[title="Edit"]')).toHaveCount(1);
  await expect(captureBtn(page)).toHaveCount(0);
});

test("what it saves comes back out of the toolpath dialog's picker", async ({ page }) => {
  // The round trip that matters: a preset captured from a card has to appear in
  // the picker that offers presets for that job kind, or the two halves have
  // drifted on what "cut" means.
  await withOp(page, CELL_OP);
  await page.evaluate((key) => localStorage.removeItem(key), StorageKeys.laserPresets);
  await page.locator(".tp-op-item").hover();
  await captureBtn(page).click();
  await page.waitForTimeout(300);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);

  // Open that operation for editing and look in the preset picker.
  await page.locator(".tp-op-item").first().hover();
  await page.locator('.tp-icon-btn[title="Edit"]').first().click();
  await page.waitForTimeout(400);
  await page.locator(".tp-preset-row button", { hasText: /load preset/i }).click();
  await page.waitForTimeout(300);
  const items = page.locator(".tp-preset-item");
  await expect(items).toHaveCount(1);
  await expect(items.first()).toContainText("P80% F300");
  await expect(items.first()).toContainText("80%");
});
