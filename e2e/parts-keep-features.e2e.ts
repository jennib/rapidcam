import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { GENERATORS, runGenerator } from "../src/generators/index";
import { serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { CircleEntity } from "../src/model/entities";
import { expect, openDoc, test } from "./appFixture";

/**
 * A hole someone drilled in a cabinet side, in the real app: a click on the
 * cabinet takes it, Edit… brings it along or says it could not, and one part can
 * be cut again on its own. The rules are unit-tested (test/addedShapes.test.ts,
 * test/cutOnePart.test.ts); this is that they are wired to the mouse.
 */
function cabinet(): string {
  const doc = new CADDocument({ width: 1320, height: 1320 }, "mm");
  doc.stockThickness = 18;
  doc.stockRect = { x: 50, y: 50, width: 1220, height: 1220 };
  const run = runGenerator(
    doc,
    GENERATORS["cabinet-shelf"],
    { height: 700, depth: 250, shelfWidth: 480, shelfCount: 2 },
    { createOps: true },
  );
  const side = doc.entities.find((e) => e.id === run.feature.keyIds?.["side-right"])!.bounds();
  doc.add(new CircleEntity({ x: side.min.x + 60, y: side.min.y + 100 }, 17.5));
  doc.add(new CircleEntity({ x: side.min.x + 60, y: side.min.y + 620 }, 17.5));
  doc.clearSelection();
  return JSON.stringify(serializeDoc(doc, "cabinet"));
}

type Seen = {
  side: { x: number; y: number; x1: number; y1: number };
  holes: { x: number; y: number; selected: boolean }[];
  own: number;
  selected: number;
};
const seen = (page: Page) =>
  page.evaluate(`(() => {
    const d = window.__app.doc;
    const b = d.entities.find((e) => e.id === d.features[0].keyIds["side-right"]).bounds();
    const own = d.groups.find((g) => g.id === d.features[0].groupId).entityIds;
    return {
      side: { x: b.min.x, y: b.min.y, x1: b.max.x, y1: b.max.y },
      holes: d.entities.filter((e) => e.type === "circle" && !own.includes(e.id))
        .map((e) => ({ x: e.center.x, y: e.center.y, selected: e.selected })),
      own: own.length,
      selected: d.selected.length,
    };
  })()`) as Promise<Seen>;

async function at(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  return (await page.evaluate(`(() => {
    const a = window.__app;
    const p = a.view.worldToScreen({ x: ${x}, y: ${y} });
    const r = a.canvas.getBoundingClientRect();
    return { x: r.left + p.x, y: r.top + p.y };
  })()`)) as { x: number; y: number };
}

/** Holes as they lie on the side, from its lower-left corner. */
const onSide = (s: Seen) =>
  s.holes.map((h) => [Math.round(h.x - s.side.x), Math.round(h.y - s.side.y)]);

async function editHeight(page: Page, mm: string): Promise<void> {
  await page.getByRole("button", { name: "Edit…", exact: true }).click();
  const dialog = page.locator(".tp-dialog");
  const field = dialog.locator(".tp-field", { hasText: "Side panel height" }).locator("input.dim");
  await field.fill(mm);
  await field.press("Tab");
  await dialog.locator(".tp-apply-btn").click();
  await expect(dialog).toHaveCount(0);
}

test("live: a hole added to a cabinet side stays with it, and the side can be cut again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openDoc(page, cabinet());
  const before = await seen(page);
  expect(before.selected).toBe(0);

  // The side's own right-hand edge, between two dados.
  const edge = await at(page, before.side.x1, before.side.y + 300);
  await page.mouse.click(edge.x, edge.y);
  await expect.poll(async () => (await seen(page)).selected).toBe(before.own + 2);

  // Still the cabinet's Edit… with the holes selected too.
  await editHeight(page, "900");
  const taller = await seen(page);
  expect(Math.round(taller.side.y1 - taller.side.y)).toBe(900);
  expect(onSide(taller)).toEqual(onSide(before));
  await expect(page.locator(".stranded-notice")).toHaveCount(0);

  await editHeight(page, "500");
  const notice = page.locator(".stranded-notice");
  await expect(notice).toContainText("1 shape you added");
  await notice.getByRole("button", { name: "Show on drawing" }).click();
  expect((await seen(page)).holes.map((h) => h.selected)).toEqual([false, true]);
  await page.keyboard.press("Delete");
  await expect.poll(async () => (await seen(page)).holes.length).toBe(1);

  // "Show on drawing" zoomed in on it.
  await page.evaluate("window.__app.fitView()");
  const now = await seen(page);
  const inside = await at(page, now.side.x + 150, now.side.y + 60);
  await page.mouse.click(inside.x, inside.y, { button: "right" });
  await page.getByText("Cut This Part Again…").click();
  const dialog = page.locator(".cut-part-dialog");
  await expect(dialog).toContainText("Right side");
  await expect(dialog).toContainText("266.00 × 516.00 mm");
  await dialog.getByRole("button", { name: "Generate G-code" }).click();

  const preview = page.locator(".tp-dialog", { hasText: "Export preview" });
  await expect(preview).toContainText("266.00 × 516.00 × 18.00mm", { timeout: 20_000 });
  const download = page.waitForEvent("download");
  await preview.getByRole("button", { name: /^Export/ }).click();
  const file = await download;
  expect(file.suggestedFilename()).toContain("Right_side");
  const gcode = readFileSync(await file.path(), "utf8");
  const xs = [...gcode.matchAll(/^[^;\n]*X(-?[\d.]+)/gm)].map((m) => Number(m[1]));
  // From its own corner, and no further than its own piece.
  expect(Math.min(...xs)).toBeGreaterThanOrEqual(0);
  expect(Math.max(...xs)).toBeLessThanOrEqual(266);
});
