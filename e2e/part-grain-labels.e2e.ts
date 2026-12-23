import { GENERATORS, runGenerator } from "../src/generators/index";
import { serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { expect, openDoc, test } from "./appFixture";

/**
 * A flat-pack cabinet, start to finish, in the real app: names engraved with the
 * font the browser loads, every board laid along the sheet, notes on the canvas.
 * The rules themselves are unit-tested; this is that they are wired up.
 */
type App = {
  doc: {
    entities: { id: string; type: string; text?: string; name?: string; grain?: string }[];
    operations: { name: string; type: string; entityIds: string[] }[];
    nestSheets?: unknown;
  };
  renderer: { partNotes: { name: string | null; grain: string | null; angle: number }[] };
};
const app = () => (window as unknown as { __app: App }).__app;

function cabinet(): string {
  const doc = new CADDocument({ width: 1220, height: 610 }, "mm");
  doc.stockThickness = 18;
  runGenerator(
    doc,
    GENERATORS["cabinet-shelf"],
    { height: 700, depth: 250, shelfWidth: 480, shelfCount: 2 },
    { createOps: true },
  );
  return JSON.stringify(serializeDoc(doc, "cabinet"));
}

test("live: name the parts on the wood, then nest them along the grain", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openDoc(page, cabinet());
  const notes = () => page.evaluate(`(${app})().renderer.partNotes`) as Promise<App["renderer"]["partNotes"]>;
  await expect.poll(async () => (await notes()).filter((n) => n.name && n.grain).length).toBe(6);

  await page.locator("#design-tree-toggle").click();
  await page.getByRole("button", { name: "Engrave part names" }).click();
  await expect(page.locator(".toast", { hasText: "6 names" })).toBeVisible();
  const doc = () => page.evaluate(`(() => { const d = (${app})().doc; return {
    labels: d.entities.filter((e) => e.type === "text").map((e) => e.text),
    ops: d.operations.map((o) => o.name) }; })()`) as Promise<{ labels: string[]; ops: string[] }>;
  const made = await doc();
  expect(made.labels.sort()).toEqual(["Bottom", "Left side", "Right side", "Shelf", "Shelf", "Top"]);
  expect(made.ops.indexOf("Part names")).toBeLessThan(made.ops.length - 1);

  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".fmenu-item", { hasText: "Nest parts" }).click();
  const dialog = page.locator(".tp-dialog");
  await expect(dialog.locator("select").nth(1)).toHaveValue("x");
  await dialog.getByRole("button", { name: "Nest parts" }).click();
  await expect(page.locator(".toast", { hasText: "Nested 6 parts" })).toBeVisible({ timeout: 20_000 });
  // Length along the sheet for all six, sides and shelves alike.
  await expect
    .poll(async () => (await notes()).map((n) => [n.grain, Math.abs(Math.round(n.angle * 100))]))
    .toEqual(Array(6).fill(["along", 0]));
});
