import { readFileSync } from "node:fs";
import { serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { expect, openDoc, test } from "./appFixture";

/**
 * A drawer with 12 mm walls and a 6 mm bottom, from the Insert menu to the files
 * on disk. The programs are written by a worker that is sent each sheet as a
 * file: the bottom was once drawn again there, for 6 mm walls, and cut 600 mm
 * from where it lay. Nothing short of the real worker showed it.
 */
function blank(): string {
  const doc = new CADDocument({ width: 1320, height: 710 }, "mm");
  doc.stockThickness = 12;
  doc.stockRect = { x: 50, y: 50, width: 1220, height: 610 };
  // openDoc waits for a shape. No toolpath cuts this one.
  doc.add(new RectEntity({ x: 1240, y: 630 }, { x: 1260, y: 650 }));
  doc.clearSelection();
  return JSON.stringify(serializeDoc(doc, "drawer"));
}

/** The programs in a zip that stores its files as they are. */
function programs(zip: string): { name: string; x: number[]; y: number[]; z: number }[] {
  return zip
    .split("PK\x03\x04")
    .slice(1)
    .map((entry) => {
      const moves = entry.split("\n").filter((l) => /^G[0-3] /.test(l));
      const all = (axis: string) =>
        moves.flatMap((l) => new RegExp(`${axis}(-?[\\d.]+)`).exec(l)?.[1] ?? []).map(Number);
      const range = (axis: string) => [Math.min(...all(axis)), Math.max(...all(axis))];
      return {
        name: /sheet\d-of-\d-\w+mm/.exec(entry)?.[0] ?? "",
        x: range("X"),
        y: range("Y"),
        z: range("Z")[0],
      };
    });
}

test("live: a drawer's 6 mm bottom is cut from its own board, where it is drawn", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openDoc(page, blank());

  await page.getByRole("button", { name: "Insert", exact: true }).click();
  await page.locator(".fmenu-item", { hasText: "Finger-Joint Box" }).click();
  const dialog = page.locator(".tp-dialog");
  const fill = async (label: string, mm: string) => {
    const field = dialog.locator(".tp-field", { hasText: label }).locator("input.dim").first();
    await field.fill(mm);
    await field.press("Tab");
  };
  await fill("Length (X)", "397");
  await fill("Width (Y)", "450");
  await fill("Height (Z)", "118.5");
  await dialog
    .locator("select", { has: page.locator("option", { hasText: "Its own thickness" }) })
    .selectOption({ label: "Its own thickness" });
  await fill("Bottom thickness", "6");
  await expect(dialog).toContainText("6 mm board");
  await dialog.locator(".tp-apply-btn").click();
  await expect(dialog).toHaveCount(0);

  const lies = (await page.evaluate(`(() => {
    const d = window.__app.doc;
    const b = d.entities.find((e) => e.id === d.features[0].keyIds.bottom).bounds();
    const [board] = d.boards;
    return [b.min.x - board.x, b.max.x - board.x, b.min.y - board.y, b.max.y - board.y];
  })()`)) as number[];

  await page.locator('.rtab[data-tab="cam"]').click();
  await page.getByRole("button", { name: "Generate G-code" }).click();
  // One window for both boards, a tab each.
  const preview = page.locator(".tp-dialog", { hasText: "Export preview" });
  const tabs = preview.getByRole("tab");
  await expect(tabs).toHaveText([/^Sheet 1 of 2, 12 mm/, /^Sheet 2 of 2, 6 mm/], { timeout: 20_000 });
  const shown = preview.getByRole("tabpanel");
  await expect(shown).toHaveCount(1);
  await expect(shown).toContainText("12 mm deep, exactly through the stock");
  const where = await tabs.nth(1).boundingBox();
  await tabs.nth(1).click();
  await expect(shown).toHaveCount(1);
  await expect(shown).toContainText("6 mm deep, exactly through the stock");
  expect(await tabs.nth(1).boundingBox(), "the tabs stay under the pointer").toEqual(where);
  // Its picture is drawn when it is first seen, not left empty.
  const colours = await shown.locator("canvas").evaluate((c: HTMLCanvasElement) => {
    const { data } = c.getContext("2d")!.getImageData(0, 0, c.width, c.height);
    return new Set(new Uint32Array(data.buffer)).size;
  });
  expect(colours).toBeGreaterThan(3);
  const download = page.waitForEvent("download");
  await preview.getByRole("button", { name: /^Export/ }).click();
  const files = programs(readFileSync(await (await download).path(), "latin1"));
  expect(files.map((f) => [f.name, f.z])).toEqual([
    ["sheet1-of-2-12mm", -12],
    ["sheet2-of-2-6mm", -6],
  ]);
  // A 6 mm cutter goes round 3 mm outside the part.
  const [x0, x1, y0, y1] = lies;
  const { x, y } = files[1];
  for (const [cut, drawn] of [
    [x[0], x0 - 3],
    [x[1], x1 + 3],
    [y[0], y0 - 3],
    [y[1], y1 + 3],
  ])
    expect(cut).toBeCloseTo(drawn, 1);
});
