/**
 * Drawing onto a curve's body must actually land on the curve.
 *
 * "Somewhere along this" (AutoCAD's NEArest) worked only on straight lines and
 * rectangle edges, so hovering a circle's rim or a polyline segment away from a
 * named point snapped to nothing and the cursor fell through to grid (#240).
 *
 * This has to be end-to-end. The pickup radius is **10 screen pixels**, so the
 * world band it covers is `10 / view.scale` — and a unit `Viewport` defaults to
 * `scale: 1`, where that band is 10 MILLIMETRES and very nearly every probe is
 * "on" very nearly everything. `test/onCurveSnap.test.ts` sets a realistic
 * scale to dodge that, but only a real zoom in a real window proves the number
 * means what it should. It also proves the chain the unit tests skip: snap
 * engine → tool → document.
 */
import { expect, openDoc, test } from "./appFixture";
import { CADDocument } from "../src/model/document";
import { CircleEntity, PolylineEntity } from "../src/model/entities";
import { serializeDoc } from "../src/io/fileio";
import type { Page } from "@playwright/test";

function curves(): string {
  const d = new CADDocument({ width: 200, height: 150 }, "mm");
  d.add(new CircleEntity({ x: 70, y: 75 }, 40));
  // Open, and long enough that a quarter-way probe is clear of both the vertex
  // and the segment midpoint — those already snapped, and would mask the fix.
  d.add(
    new PolylineEntity(
      [
        { x: 120, y: 20 },
        { x: 180, y: 20 },
        { x: 180, y: 120 },
      ],
      false,
    ),
  );
  return JSON.stringify(serializeDoc(d, "curves"));
}

async function toPx(page: Page, mm: [number, number]) {
  return page.evaluate(([x, y]) => {
    const app = (window as any).__app;
    const p = app.view.worldToScreen({ x, y });
    const r = app.canvas.getBoundingClientRect();
    return { x: r.left + p.x, y: r.top + p.y };
  }, mm);
}

const hover = async (page: Page, mm: [number, number]) => {
  const p = await toPx(page, mm);
  await page.mouse.move(p.x, p.y);
};

/** What the app decided is under the cursor, as the marker reads it. */
const currentSnap = (page: Page) =>
  page.evaluate(() => {
    const s = (window as any).__app.currentSnap;
    return s ? { kind: s.kind, pos: s.pos } : null;
  });

test("live: hovering a circle's rim and a polyline segment reports a body snap", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openDoc(page, curves());
  await page.locator('button.tool-btn[data-tip^="Line"]').click();

  // CONTROL FIRST. A driven hover that shows nothing looks exactly like a
  // broken feature, and a marker that has simply not painted yet reads the
  // same — so establish that the reader works before trusting any negative.
  await hover(page, [110, 75]); // the circle's right quadrant
  expect(await currentSnap(page)).toMatchObject({ kind: "quadrant" });

  // 30° round the rim: no quadrant, no centre. This used to report nothing.
  const a = Math.PI / 6;
  const rim: [number, number] = [70 + 40 * Math.cos(a), 75 + 40 * Math.sin(a)];
  await hover(page, rim);
  const onRim = await currentSnap(page);
  expect(onRim, "no snap on the circle's rim").not.toBeNull();
  expect(onRim!.kind).toBe("nearest");
  // On the rim, not merely near it — the whole point of a snap.
  expect(Math.hypot(onRim!.pos.x - 70, onRim!.pos.y - 75)).toBeCloseTo(40, 1);

  // Control: the polyline's own vertex already snapped.
  await hover(page, [180, 20]);
  expect(await currentSnap(page)).toMatchObject({ kind: "vertex" });

  // A quarter along the first segment — neither vertex nor midpoint.
  await hover(page, [135, 20]);
  const onSeg = await currentSnap(page);
  expect(onSeg, "no snap along the polyline segment").not.toBeNull();
  expect(onSeg!.kind).toBe("pointOnLine");
  expect(onSeg!.pos.y).toBeCloseTo(20, 1);
});

test("live: a line drawn onto a polyline segment is held there", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openDoc(page, curves());
  await page.locator('button.tool-btn[data-tip^="Line"]').click();

  // Draw from open space onto the polyline's first segment, away from its ends
  // AND away from its midpoint. The segment runs 120→180, so (150, 20) is the
  // midpoint — a first draft landed there and got a `coincident` constraint,
  // because an exact point outranks a body snap and should. Same trap the
  // crossing spec next door documents.
  const from = await toPx(page, [130, 60]);
  const onto = await toPx(page, [140, 20]);
  await page.mouse.click(from.x, from.y);
  await page.mouse.move(onto.x, onto.y);
  await page.mouse.click(onto.x, onto.y);

  const state = await page.evaluate(() => {
    const doc = (window as any).__app.doc;
    const poly = doc.entities.find((e: any) => e.type === "polyline");
    const line = doc.entities.find((e: any) => e.type === "line");
    return {
      end: line ? { x: line.b.x, y: line.b.y } : null,
      // Constraints naming the new line, and what they point AT.
      held: doc.constraints
        .filter((c: any) => c.points.some((p: any) => p.entityId === line?.id))
        .map((c: any) => ({ type: c.type, target: c.entities[0] })),
      polyId: poly.id,
      firstVertexId: poly.vertexIds[0],
    };
  });

  expect(state.end).not.toBeNull();
  expect(state.end!.y).toBeCloseTo(20, 1);

  // The snap does not merely place the endpoint — it CONSTRAINS it to the
  // segment, so a later edit carries it along instead of leaving it behind.
  // The target must name the segment by its start VERTEX id: a bare polyline id
  // resolves to nothing through `lineGeom`, which is the failure mode a bare
  // rectangle id used to cause.
  expect(state.held).toContainEqual({
    type: "pointOnLine",
    target: `${state.polyId}#${state.firstVertexId}`,
  });
});
