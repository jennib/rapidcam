import { test, waitForApp } from "../e2e/appFixture";

test("how much geometry does text actually become", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await waitForApp(page);
  await page.locator(".welcome-backdrop .welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop").getByRole("button", { name: "Create Project" }).click();
  await page.waitForTimeout(300);

  const out = await page.evaluate(async () => {
    const mod = await import("/src/cam/textOutlines.ts");
    const ents = await import("/src/model/entities.ts");
    const fonts = await import("/src/core/fontManager.ts");
    const list = (fonts.listFonts?.() ?? []).map((f: any) => f.id);
    const fontId = list[0] ?? "";
    const rows: any[] = [];
    for (const [label, text, size] of [
      ["short", "Hi", 14],
      ["word", "Hello", 14],
      ["sign", "WORKSHOP", 25],
      ["sentence", "The quick brown fox", 12],
    ] as [string, string, number][]) {
      const t = new ents.TextEntity(text, fontId, size, { x: 0, y: 0 }, 0);
      for (const tol of [0.05, 0.2]) {
        const cs = mod.textToContours(t, tol);
        rows.push({
          label,
          text,
          tol,
          contours: cs.length,
          points: cs.reduce((n: number, c: any) => n + c.points.length, 0),
        });
      }
    }
    return { fontId, fontCount: list.length, rows };
  });
  console.log("FONT", out.fontId, "of", out.fontCount);
  for (const r of out.rows) console.log("COST", JSON.stringify(r));
});
