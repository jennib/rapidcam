/**
 * Dimensioning FROM a rigid block's reference points — the 2c follow-up that
 * wires `{ blockId, key }` anchors into the Dimension tool's click-to-pick
 * path. Model-level correctness (the anchor resolves, the solver drives through
 * it, an internal bbox dimension stays reference) is covered in
 * test/blockDimensioning.test.ts; this drives the actual Dimension tool with
 * real clicks, which is the only way to prove the click-to-pick path in
 * dimensionTool.ts reaches the block's origin rather than landing on whatever
 * geometry happens to be nearest.
 */
/* biome-ignore-all lint/suspicious/noExplicitAny: reads untyped app internals */
import { expect, openDoc, test } from "./appFixture";
import type { Page } from "@playwright/test";
import { serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { CircleEntity, LineEntity } from "../src/model/entities";

interface DimSnapshot {
  type: string;
  points: { entityId: string; key: string }[];
  value: number;
}

/**
 * A rigid block (two lines forming an L over (100,100)-(120,120)) with an
 * origin that is deliberately NOT its bbox centre — origin (105,110) vs centre
 * (110,110) — so a click on the origin is unambiguous. A circle sits well clear
 * as the second operand.
 */
function design(): { text: string; blockId: string; circleId: string } {
  const doc = new CADDocument({ width: 300, height: 250 }, "mm");
  const a = doc.add(new LineEntity({ x: 100, y: 100 }, { x: 120, y: 100 }));
  const b = doc.add(new LineEntity({ x: 120, y: 100 }, { x: 120, y: 120 }));
  const circle = doc.add(new CircleEntity({ x: 180, y: 110 }, 5));
  const blockId = "blk-e2e";
  doc.groups.push({
    id: blockId,
    name: "Block",
    entityIds: [a.id, b.id],
    rigid: true,
    origin: { x: 105, y: 110 },
    angle: 0,
  });
  return { text: JSON.stringify(serializeDoc(doc, "block-dim")), blockId, circleId: circle.id };
}

async function toPx(page: Page, mm: [number, number]): Promise<{ x: number; y: number }> {
  return page.evaluate(([x, y]) => {
    const app = (window as any).__app;
    const p = app.view.worldToScreen({ x, y });
    const r = app.canvas.getBoundingClientRect();
    return { x: r.left + p.x, y: r.top + p.y };
  }, mm);
}

const click = async (page: Page, mm: [number, number]): Promise<void> => {
  const p = await toPx(page, mm);
  await page.mouse.click(p.x, p.y);
};

const dims = (page: Page): Promise<DimSnapshot[]> =>
  page.evaluate(() =>
    (window as any).__app.doc.dimensions.map((d: any) => ({
      type: d.type,
      points: d.points,
      value: d.value,
    })),
  );

test("dimensioning from a block's origin anchors to the block, not to nearby geometry", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const { text, blockId, circleId } = design();
  await openDoc(page, text);

  await page.locator('button.tool-btn[data-tip^="Dimension"]').click();

  // First point the block's origin, second the circle centre, third click
  // places in open space above both → a HORIZONTAL (X-distance) dimension.
  await click(page, [105, 110]); // block origin
  await click(page, [180, 110]); // circle centre
  await click(page, [140, 150]); // place — open space, clear of both

  const created = await dims(page);
  expect(created).toHaveLength(1);
  expect(created[0].type).toBe("horizontal");

  // The whole point: the dimension is REALLY anchored to the block, not to a
  // coincidentally-nearby member endpoint or the canvas.
  expect(created[0].points).toContainEqual({ entityId: blockId, key: "origin" });
  expect(created[0].points).toContainEqual({ entityId: circleId, key: "c" });

  // And the number is real: |circle.x(180) − block-origin.x(105)| = 75.
  expect(created[0].value).toBeCloseTo(75, 3);
});
