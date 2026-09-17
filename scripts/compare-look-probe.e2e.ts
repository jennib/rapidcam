/**
 * PROBE — the SHIPPING Compare With, photographed.
 *
 * The earlier legibility probe faked the diff with layer colours to decide what
 * to build. This one drives the real feature, so what it shows is what a user
 * gets: the colour cascade, the dashed before-state, and the revision clouds
 * that stand in for changes too small to see.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { openDoc, test } from "../e2e/appFixture";

const OUT = process.env.PROBE_OUT ?? join(process.cwd(), "probe-out");
const PLATE = readFileSync(
  fileURLToPath(new URL("../examples/mounting-plate.rcam", import.meta.url)),
  "utf8",
);

/** An UNCONSTRAINED design, so raw coordinate edits survive the solve. */
function plain(mutate: (e: Record<string, any>[]) => Record<string, any>[]): string {
  const entities: Record<string, any>[] = [];
  for (let i = 0; i < 40; i++)
    entities.push({
      type: "circle",
      center: { x: 20 + (i % 8) * 18, y: 20 + Math.floor(i / 8) * 18 },
      radius: 5,
      id: `c${i}`,
      isConstruction: false,
      layerId: "layer-0",
    });
  return JSON.stringify({
    version: 3,
    name: "Array",
    canvas: { width: 170, height: 110 },
    displayUnit: "mm",
    stockThickness: 12,
    origin: { x: "left", y: "bottom", z: "top" },
    groups: [],
    layers: [{ id: "layer-0", name: "Default", color: "#cdd2da", visible: true, locked: false }],
    activeLayerId: "layer-0",
    entities: mutate(entities),
    constraints: [],
    dimensions: [],
  });
}

const CASES: { name: string; before: string; after: string }[] = [
  {
    name: "A-mixed",
    before: PLATE,
    after: (() => {
      const d = JSON.parse(PLATE);
      d.entities = d.entities.filter((e: any) => e.id !== "ent6");
      d.entities.push({
        type: "circle",
        center: { x: 85, y: 65 },
        radius: 7,
        id: "new1",
        isConstruction: false,
        layerId: "layer-0",
      });
      return JSON.stringify(d);
    })(),
  },
  {
    name: "B-array-few-changes",
    before: plain((e) => e),
    after: plain((e) => {
      e[11].center.x += 0.2; // the invisible one — must get a cloud
      e[22].center.x += 3; // plainly visible — must NOT get a cloud
      e[30].radius = 7; // visible
      e.push({
        type: "circle",
        center: { x: 110, y: 92 },
        radius: 5,
        id: "c40",
        isConstruction: false,
        layerId: "layer-0",
      });
      return e.filter((x) => x.id !== "c5");
    }),
  },
  {
    name: "C-pattern-regenerated",
    before: plain((e) => e),
    after: plain((e) => e.map((x) => ({ ...x, id: `${x.id}-regen` }))),
  },
  {
    name: "D-whole-array-nudged",
    before: plain((e) => e),
    after: plain((e) => e.map((x) => ({ ...x, center: { ...x.center, x: x.center.x + 0.2 } }))),
  },
];

test("compare, photographed", async ({ page }) => {
  mkdirSync(OUT, { recursive: true });
  await page.setViewportSize({ width: 1400, height: 900 });
  const notes: string[] = [];

  for (const c of CASES) {
    await page.goto("about:blank");
    await openDoc(page, c.after);
    await page.evaluate((rcam) => {
      (window as unknown as { showOpenFilePicker: unknown }).showOpenFilePicker = async () => [
        { getFile: async () => new File([rcam], "baseline.rcam", { type: "application/json" }) },
      ];
    }, c.before);
    await page.getByRole("button", { name: "File", exact: true }).click();
    await page.getByText("Compare With…").click();
    await page.locator("#comparebar").waitFor({ state: "visible" });
    const info = await page.evaluate(() => {
      const app = (window as unknown as { __app: Record<string, any> }).__app;
      app.view.fit(app.project.doc.bounds());
      app.requestRender();
      return {
        counts: app.compare.diff.counts,
        other: app.compare.diff.other.length,
        scale: app.view.scale,
      };
    });
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(OUT, `real-${c.name}.png`) });

    // ...and again after stepping onto the first change, which is what the
    // change list and the navigator are for.
    const nav = page.locator("#comparebar").getByRole("button", { name: "Next change" });
    if (await nav.count()) {
      await nav.click();
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(OUT, `real-${c.name}-picked.png`) });
    }
    notes.push(
      `${c.name}: ${JSON.stringify(info.counts)} other=${info.other} @ ${info.scale.toFixed(2)} px/mm`,
    );
  }
  console.log(`\n=== Compare With, as shipped ===\n${notes.join("\n")}\n${OUT}\n`);
});
