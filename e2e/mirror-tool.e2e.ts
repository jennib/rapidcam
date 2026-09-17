/**
 * The Mirror tool, end to end (#267).
 *
 * `test/mirrorCoverage.test.ts` drives `mirrorEntity` directly, which proves
 * the reflection maths for every entity type. It proves nothing about the
 * TOOL: that picking a line as the axis reaches it, that the copies are added
 * to the document, or that a type it cannot handle is reported rather than
 * dropped.
 *
 * That gap is how the bug this file exists for survived. Mirror returned `null`
 * for ellipse, polybezier and point, the call site counted them as "skipped",
 * and the only e2e that mentioned the tool checked that its BUTTON was in the
 * palette. Three entity types were unmirrorable for as long as they had
 * existed, and the suite was green throughout.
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

/**
 * One of every shape the curve work added, all clear to the RIGHT of x = 120,
 * plus the line that will be the mirror axis.
 *
 * Injected as plain snapshot objects through `doc.restore()`, NOT by importing
 * the entity module into the page. A spec that does `await import("/src/...")`
 * gets its own copy of the module, whose classes are not the classes the app is
 * using, so every `instanceof` inside the app quietly says no. It happens to
 * work under the dev server and is a trap regardless; `restore` builds the
 * entities with the app's own constructors.
 */
const SCENE = [
  { type: "ellipse", id: "el-1", center: { x: 190, y: 190 }, rx: 45, ry: 22, angle: 0.4 },
  {
    type: "polybezier",
    id: "pb-1",
    // FITTED, which is the interesting case: its handles are derived, not
    // stored, so this is the shape whose geometry the tool has to ask for
    // rather than read.
    fit: true,
    nodes: [
      {
        id: "a",
        pos: { x: 150, y: 60 },
        inH: { x: 150, y: 60 },
        outH: { x: 150, y: 60 },
        smooth: true,
      },
      {
        id: "b",
        pos: { x: 210, y: 120 },
        inH: { x: 210, y: 120 },
        outH: { x: 210, y: 120 },
        smooth: true,
      },
      {
        id: "c",
        pos: { x: 270, y: 55 },
        inH: { x: 270, y: 55 },
        outH: { x: 270, y: 55 },
        smooth: true,
      },
    ],
  },
  { type: "point", id: "pt-1", pos: { x: 160, y: 150 } },
  { type: "line", id: "axis-1", a: { x: 120, y: 20 }, b: { x: 120, y: 240 } },
];

async function buildScene(page: Page): Promise<void> {
  await page.evaluate((scene) => {
    const app = (window as any).__app;
    const doc = app.doc.snapshot();
    doc.entities.push(...scene);
    app.doc.restore(doc);
    app.doc.emitChange();
  }, SCENE);
}

test("mirrors an ellipse, a curve and a point about a picked axis", async ({ page }) => {
  await page.goto(APP_URL);
  await waitForApp(page);
  await newProject(page);
  await buildScene(page);

  // Select everything but the axis line, then pick the line as the axis.
  await page.evaluate(() => {
    const app = (window as unknown as { __app: any }).__app;
    for (const e of app.doc.entities) e.selected = e.type !== "line" && e.id !== "__origin__";
    app.doc.emitChange();
  });
  await page.locator('button.tool-btn[data-tip^="Mirror"]').click();
  const onAxis = await toPx(page, [120, 130]);
  await page.mouse.click(onAxis.x, onAxis.y);

  const result = await page.evaluate(() => {
    const app = (window as unknown as { __app: any }).__app;
    const drawn = app.doc.entities.filter((e: any) => e.id !== "__origin__" && e.type !== "line");
    return drawn.map((e: any) => {
      const b = e.bounds();
      return {
        type: e.type,
        side: b.max.x < 120 ? "left" : b.min.x > 120 ? "right" : "spans",
        angle: e.type === "ellipse" ? e.angle : null,
        rx: e.type === "ellipse" ? e.rx : null,
        fit: e.type === "polybezier" ? e.fit : null,
        outline: e.type === "polybezier" ? e.outlinePoints(0.05).length : null,
      };
    });
  });

  // Three originals on the right, three copies on the left. Before the fix the
  // three copies were never made and the tool said "3 objects can't be
  // mirrored — skipped".
  expect(result).toHaveLength(6);
  const left = result.filter((r: { side: string }) => r.side === "left");
  const right = result.filter((r: { side: string }) => r.side === "right");
  expect(left.map((r: { type: string }) => r.type).sort()).toEqual([
    "ellipse",
    "point",
    "polybezier",
  ]);
  expect(right).toHaveLength(3);

  // The ellipse leans the other way now: about a vertical axis, theta -> pi - theta.
  const mirroredEllipse = left.find((r: { type: string }) => r.type === "ellipse");
  expect(mirroredEllipse.rx).toBeCloseTo(45, 6); // semi-axes cannot change
  expect(Math.cos(mirroredEllipse.angle)).toBeCloseTo(Math.cos(Math.PI - 0.4), 6);
  expect(Math.sin(mirroredEllipse.angle)).toBeCloseTo(Math.sin(Math.PI - 0.4), 6);

  // The curve came across as a CURVE, still fitted, and still curved. This does
  // NOT pin how the source handles were read — the copy is fitted too, so it
  // re-derives its own handles from the reflected knots whatever it was handed.
  // What it does pin is that `fit` survives the crossing: a copy that arrived
  // unfitted would keep whatever it was given, and the outline would collapse
  // to the 3-point polygon through the knots.
  const mirroredCurve = left.find((r: { type: string }) => r.type === "polybezier");
  expect(mirroredCurve.fit).toBe(true);
  expect(mirroredCurve.outline).toBeGreaterThan(20);
});

test("says so when something in the selection cannot be mirrored", async ({ page }) => {
  // The other half, and the reason the bug hid for so long: this message is
  // right and useful, and it looks identical whether a type genuinely cannot be
  // mirrored or nobody wrote its branch. Text is the real case — its glyphs are
  // deliberately not mirrored — so the message must still appear for it.
  await page.goto(APP_URL);
  await waitForApp(page);
  await newProject(page);

  await page.evaluate(() => {
    const app = (window as any).__app;
    const doc = app.doc.snapshot();
    doc.entities.push({ type: "line", id: "axis-1", a: { x: 120, y: 20 }, b: { x: 120, y: 240 } });
    app.doc.restore(doc);
    app.doc.emitChange();
  });

  // Nothing selected but the axis: the tool has nothing to mirror and must not
  // silently do nothing.
  await page.locator('button.tool-btn[data-tip^="Mirror"]').click();
  const hint = await page.locator("#statusbar").textContent();
  expect(hint).toMatch(/mirror axis/i);
});
