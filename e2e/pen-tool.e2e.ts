/**
 * The pen gesture in a real browser (#248).
 *
 * `test/penTool.test.ts` calls `onPointerDown`, `onPointerMove` and
 * `onPointerUp` itself, which proves the tool's logic and nothing about whether
 * the app ever delivers those three to it in that order. That distinction is
 * not academic here: the pen is the only tool where a press that MOVES means
 * something different from a press that does not, so "the app routes the
 * gesture" is the feature, not plumbing. #244 is the cautionary tale — every
 * unit test for multi-line text passed while multi-line was reachable only by
 * paste, because no unit test types and no unit test drags.
 *
 * The three claims below are each unreachable from a unit test:
 *   1. a real drag on the canvas pulls handles out and the curve bends;
 *   2. a real click does NOT, so corners survive a normal hand;
 *   3. the handles the tool leaves behind can actually be grabbed and dragged,
 *      which is what makes the curve editable after the fact.
 */
import { test, expect, waitForApp, APP_URL } from "./appFixture";
import type { Page } from "@playwright/test";

async function newProject(page: Page): Promise<void> {
  const welcome = page.locator(".welcome-backdrop");
  await welcome.locator(".welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
  await expect(welcome).toHaveCount(0);
}

/** Model millimetres -> viewport pixels, through the app's own viewport. */
async function toPx(page: Page, mm: [number, number]): Promise<{ x: number; y: number }> {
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

interface ChainState {
  closed: boolean;
  segs: number;
  nodes: { smooth: boolean; pos: [number, number]; inH: [number, number]; outH: [number, number] }[];
  /** Farthest the flattened curve strays from the straight line through the knots. */
  bow: number;
}

/** The one polybezier in the document, as plain data. */
async function chain(page: Page): Promise<ChainState | null> {
  return page.evaluate(() => {
    interface Pt {
      x: number;
      y: number;
    }
    interface Node {
      pos: Pt;
      inH: Pt;
      outH: Pt;
      smooth: boolean;
    }
    interface PB {
      type: string;
      closed: boolean;
      nodes: Node[];
      segmentCount(): number;
      outlinePoints(t: number): Pt[];
    }
    const doc = (window as unknown as { __app: { doc: { entities: PB[] } } }).__app.doc;
    const e = doc.entities.find((x) => x.type === "polybezier");
    if (!e) return null;
    const pair = (p: Pt): [number, number] => [Math.round(p.x), Math.round(p.y)];
    // Distance of each flattened point from the chord joining the two ends —
    // the honest measure of "did it actually curve", rather than reading the
    // handle coordinates the test itself set up.
    const pts = e.outlinePoints(0.05);
    const a = pts[0];
    const b = pts[pts.length - 1];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const bow =
      len < 1e-9
        ? 0
        : Math.max(
            ...pts.map(
              (p) => Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / len,
            ),
          );
    return {
      closed: e.closed,
      segs: e.segmentCount(),
      bow,
      nodes: e.nodes.map((n) => ({
        smooth: n.smooth,
        pos: pair(n.pos),
        inH: pair(n.inH),
        outH: pair(n.outH),
      })),
    };
  });
}

async function pickTool(page: Page, label: string): Promise<void> {
  await page.locator(`button.tool-btn[data-tip^="${label}"]`).click();
}

test("a real drag on the canvas pulls a smooth node's handles out", async ({ page }) => {
  await page.goto(APP_URL);
  await waitForApp(page);
  await newProject(page);

  await pickTool(page, "Pen");
  const a = await toPx(page, [60, 60]);
  const b = await toPx(page, [140, 60]);
  const pull = await toPx(page, [175, 105]);
  const c = await toPx(page, [220, 60]);

  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.up(); // a plain click: corner

  await page.mouse.move(b.x, b.y);
  await page.mouse.down();
  await page.mouse.move(pull.x, pull.y); // the pen drag
  await page.mouse.up();

  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.press("Enter");

  const pb = await chain(page);
  expect(pb, "the pen drew no polybezier at all").not.toBeNull();
  expect(pb!.segs).toBe(2);
  expect(pb!.closed).toBe(false);
  expect(pb!.nodes.map((n) => n.smooth)).toEqual([false, true, false]);

  // Both handles of the dragged node are out, and on opposite sides of it —
  // the symmetric pull. With only the out-handle placed, the segment ARRIVING
  // at the node comes out dead straight and kinks into the curve.
  const mid = pb!.nodes[1];
  const away = (h: [number, number]) => Math.hypot(h[0] - mid.pos[0], h[1] - mid.pos[1]);
  expect(away(mid.outH)).toBeGreaterThan(10);
  expect(away(mid.inH)).toBeGreaterThan(10);
  expect(Math.sign(mid.outH[1] - mid.pos[1])).toBe(-Math.sign(mid.inH[1] - mid.pos[1]));

  // And the curve genuinely leaves the straight line between its ends.
  expect(pb!.bow, "the chain is flat — the drag never reached the tool").toBeGreaterThan(5);
});

test("a real click leaves a corner, so a normal hand does not round every joint", async ({
  page,
}) => {
  await page.goto(APP_URL);
  await waitForApp(page);
  await newProject(page);

  await pickTool(page, "Pen");
  for (const mm of [
    [60, 60],
    [140, 60],
    [220, 60],
  ] as [number, number][]) {
    const p = await toPx(page, mm);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.mouse.up();
  }
  await page.keyboard.press("Enter");

  const pb = await chain(page);
  expect(pb!.nodes.every((n) => n.smooth)).toBe(false);
  expect(pb!.bow, "clicking produced a curve").toBeLessThan(0.01);
});

test("the handles it leaves behind can be grabbed and dragged", async ({ page }) => {
  // The claim that makes the curve editable at all. `dragOnlyPoints` is not in
  // `dofPoints`, so nothing about the existing grip path guaranteed this would
  // work — the hit-test had to be widened for it, and only a real press on the
  // real canvas shows that it was.
  await page.goto(APP_URL);
  await waitForApp(page);
  await newProject(page);

  await pickTool(page, "Pen");
  const a = await toPx(page, [60, 60]);
  const b = await toPx(page, [140, 60]);
  const pull = await toPx(page, [175, 105]);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.up();
  await page.mouse.move(b.x, b.y);
  await page.mouse.down();
  await page.mouse.move(pull.x, pull.y);
  await page.mouse.up();
  await page.keyboard.press("Enter");

  const before = await chain(page);
  expect(before!.nodes[1].outH).toEqual([175, 105]);

  await pickTool(page, "Select");
  const onCurve = await toPx(page, [100, 60]);
  await page.mouse.click(onCurve.x, onCurve.y); // select the chain so its grips draw

  // Grab the out-handle where the model says it is, and drag it somewhere else.
  const grip = await toPx(page, [175, 105]);
  const target = await toPx(page, [175, 150]);
  await page.mouse.move(grip.x, grip.y);
  await page.mouse.down();
  await page.mouse.move(grip.x + 6, grip.y + 6); // past the drag threshold
  await page.mouse.move(target.x, target.y);
  await page.mouse.up();

  const after = await chain(page);
  const moved = Math.hypot(
    after!.nodes[1].outH[0] - before!.nodes[1].outH[0],
    after!.nodes[1].outH[1] - before!.nodes[1].outH[1],
  );
  expect(moved, "the handle did not move — the grip was never grabbed").toBeGreaterThan(20);
  // The knot stayed put: a handle drag re-shapes the curve, it does not move it.
  expect(after!.nodes[1].pos).toEqual(before!.nodes[1].pos);
  // And its partner turned to stay collinear, which is the smooth invariant
  // holding through a path the drag code knows nothing about.
  const n = after!.nodes[1];
  const bearing = (h: [number, number]) => Math.atan2(h[1] - n.pos[1], h[0] - n.pos[0]);
  expect(Math.abs(Math.abs(bearing(n.inH) - bearing(n.outH)) - Math.PI)).toBeLessThan(0.02);
});
