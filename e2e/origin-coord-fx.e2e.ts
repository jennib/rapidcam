/**
 * Every SIZE/shape formula field (Radius, Length, W/H, Width/Height/Angle)
 * has the ƒx variable picker; POSITION fields (Cx/Cy, line endpoints, image
 * X/Y) didn't, because a point's X/Y isn't a scalar DOF the ScalarBinding
 * channel drives. Fixed by reusing hiddenDimRow's existing mechanism — a
 * formula parks in a hidden horizontal/vertical dimension — anchored to the
 * sketch datum instead of another point on the same entity.
 *
 * That datum is `__origin__`, pinned at world (0,0). It is NOT the WCS origin,
 * which this comment used to claim was "always world (0,0)": the axis glyph is
 * drawn at `resolveOrigin`, and a fresh project puts the blank at world (50,50),
 * so the two are never the same point. The FIELD reads and writes WCS (the zero
 * the posted program uses); the stored dimension stays a world distance from the
 * datum, because horizontal/vertical dimensions are unsigned and WCS
 * coordinates go negative. See model/variables.ts `wcsCoordAxis`.
 */
import { test, expect, waitForApp, APP_URL } from "./appFixture";
import type { Page } from "@playwright/test";

async function newProject(page: Page): Promise<void> {
  const welcome = page.locator(".welcome-backdrop");
  await welcome.locator(".welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
  await expect(welcome).toHaveCount(0);
}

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

async function pickTool(page: Page, label: string): Promise<void> {
  await page.locator(`button.tool-btn[data-tip^="${label}"]`).click();
}

interface CenterEntity {
  id: string;
  center?: { x: number; y: number };
}

test("a circle's Cx gets an fx picker, drives the centre by a variable, and leaves Cy alone", async ({
  page,
}) => {
  await page.goto(APP_URL);
  await waitForApp(page);
  await newProject(page);

  await page.evaluate(() => {
    const app = (
      window as unknown as {
        __app: {
          doc: {
            variables: { id: string; name: string; expr: string; value: number }[];
            emitChange(): void;
          };
        };
      }
    ).__app;
    app.doc.variables.push({ id: "var1", name: "spacing", expr: "220", value: 220 });
    app.doc.emitChange();
  });

  await pickTool(page, "Circle");
  const a = await toPx(page, [150, 100]);
  const b = await toPx(page, [170, 100]);
  await page.mouse.click(a.x, a.y);
  await page.mouse.click(b.x, b.y);

  const sec = page.locator(".props-section", { hasText: "CIRCLE" });
  const cxRow = sec.locator(".props-row", { hasText: "Cx" });
  const cyRow = sec.locator(".props-row", { hasText: "Cy" });
  // Cx and Cy are independent fields, each with its OWN badge — not the old
  // combined "Cx [·] Cy [·]" row, which could only commit both together.
  await expect(cxRow.locator("span", { hasText: "ƒx" })).toBeVisible();
  await expect(cyRow.locator("span", { hasText: "ƒx" })).toBeVisible();

  await cxRow.locator("span", { hasText: "ƒx" }).click();
  await expect(page.locator(".fmenu-item", { hasText: "spacing = 220" })).toBeVisible();
  await page.locator(".fmenu-item", { hasText: "spacing" }).click();

  const center = await page.evaluate(
    () =>
      (
        window as unknown as { __app: { doc: { entities: CenterEntity[] } } }
      ).__app.doc.entities.find((e) => e.center)!.center!,
  );
  // `spacing` is 220 in WCS — the same frame the field displays, the status bar
  // reads and the program posts. A fresh project sets the origin on the blank's
  // left/front corner, so the WCS zero is the blank's own position and the
  // circle lands that much further out in world terms. Derived from the
  // document rather than hard-coded, so this says WHY it is not 220.
  const { originX, originIsLeft } = await page.evaluate(() => {
    const doc = (
      window as unknown as {
        __app: { doc: { stockRect: { x: number } | null; origin: { x: string } } };
      }
    ).__app.doc;
    return { originX: doc.stockRect?.x ?? 0, originIsLeft: doc.origin.x === "left" };
  });
  expect(originIsLeft, "the derivation below only holds for a left-edge origin").toBe(true);
  expect(originX).toBeGreaterThan(0); // or this test proves nothing about frames
  expect(center.x).toBeCloseTo(220 + originX, 3);
  expect(center.y).toBeCloseTo(100, 3); // Cy untouched by driving Cx

  // The Cx field shows the FORMULA, matching every other ƒx-driven field.
  await expect(cxRow.locator("input")).toHaveValue("spacing");
});
