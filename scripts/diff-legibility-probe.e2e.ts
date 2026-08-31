/**
 * PROBE — what a two-version .rcam diff actually looks like on the canvas.
 *
 * Not a test. Run before building any diff UI, to answer three questions the
 * design depends on and that no unit test can answer:
 *
 *   1. Do added/removed/changed read at a glance against the normal geometry
 *      colour, at the zoom a whole design is viewed at?
 *   2. How does "changed" read when the change is a 0.2 mm move (sub-pixel at
 *      fit zoom) versus a reshape?
 *   3. What happens to 40 near-identical instances with three of them edited?
 *
 * Method: no diff code exists yet, so each scenario is COMPOSED into one
 * ordinary document whose layer colours carry the diff classes, and opened
 * through the normal share-URL path. That means the real renderer, the real
 * viewport and the real zoom — the thing being measured is legibility, not a
 * mock of it. Diff classes are assigned by hand here (the edits are authored
 * below, so they are known); computing them is the feature's job, not the
 * probe's.
 *
 * Screenshots land in $PROBE_OUT (default ./probe-out).
 */
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { openDoc, test } from "../e2e/appFixture";

const OUT = process.env.PROBE_OUT ?? join(process.cwd(), "probe-out");

type Ent = Record<string, unknown> & { id: string; layerId?: string; isConstruction?: boolean };
type Doc = Record<string, unknown> & { entities: Ent[]; layers?: unknown[] };
type AppHook = Record<string, any>;

/** The diff palette under test — GitHub's added/removed, amber for changed. */
const LAYERS = [
  { id: "layer-0", name: "Unchanged", color: "#cdd2da", visible: true, locked: false },
  { id: "dif-add", name: "Added", color: "#3fb950", visible: true, locked: false },
  { id: "dif-del", name: "Removed", color: "#e05a5a", visible: true, locked: false },
  { id: "dif-chg", name: "Changed", color: "#d29922", visible: true, locked: false },
  { id: "dif-old", name: "Changed (was)", color: "#8a6d1f", visible: true, locked: false },
];

function canon(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  const rec = v as Record<string, unknown>;
  return `{${Object.keys(rec)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canon(rec[k])}`)
    .join(",")}}`;
}

/**
 * Compose one document out of A and B with every entity on its diff-class layer.
 * `ghostOld` draws the BEFORE state of a changed entity as well as the after —
 * the variant the 0.2 mm case is meant to discriminate.
 */
function compose(a: Doc, b: Doc, ghostOld: boolean): string {
  const aById = new Map(a.entities.map((e) => [e.id, e]));
  const bById = new Map(b.entities.map((e) => [e.id, e]));
  const out: Ent[] = [];
  const put = (e: Ent, layerId: string, suffix = ""): void => {
    out.push({ ...e, id: e.id + suffix, layerId, isConstruction: false });
  };
  // Draw order follows B, then the removals — a removed shape must not be
  // buried under the geometry that replaced it.
  for (const e of b.entities) {
    const old = aById.get(e.id);
    if (!old) put(e, "dif-add");
    else if (canon(old) !== canon(e)) {
      if (ghostOld) put(old, "dif-old", "~was");
      put(e, "dif-chg");
    } else put(e, "layer-0");
  }
  for (const e of a.entities) if (!bById.has(e.id)) put(e, "dif-del");

  return JSON.stringify({
    ...a,
    name: `${String(a.name)} - diff`,
    layers: LAYERS,
    activeLayerId: "layer-0",
    entities: out,
    // Stripped: a diff view shows geometry, and leaving these in would let the
    // solver move the composed shapes out from under the comparison.
    constraints: [],
    dimensions: [],
    patterns: [],
    operations: [],
    variables: [],
    bindings: [],
  });
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/** Scenario 1 — mounting plate, one edit of each kind including a 0.2 mm move. */
function mixedEdit(): [Doc, Doc] {
  const a = JSON.parse(
    readFileSync(join(process.cwd(), "examples/mounting-plate.rcam"), "utf8"),
  ) as Doc;
  const b = clone(a);
  const find = (id: string): Ent => b.entities.find((e) => e.id === id)!;
  // ent4: moved 0.2 mm — the "did anything really change?" case.
  const c4 = find("ent4") as Ent & { center: { x: number; y: number } };
  c4.center = { x: c4.center.x + 0.2, y: c4.center.y };
  // ent5: reshaped — radius 4 -> 6.
  (find("ent5") as Ent & { radius: number }).radius = 6;
  // ent1: the outer rectangle, one corner pulled in 8 mm.
  const r1 = find("ent1") as Ent & { p1: { x: number; y: number } };
  r1.p1 = { x: r1.p1.x - 8, y: r1.p1.y };
  // ent6 deleted; one new hole added.
  b.entities = b.entities.filter((e) => e.id !== "ent6");
  b.entities.push({
    type: "circle",
    center: { x: 85, y: 65 },
    radius: 7,
    id: "ent-new-1",
    isConstruction: false,
    layerId: "layer-0",
  });
  return [a, b];
}

/** Scenario 2 — 40 near-identical instances, three edited, one added, one gone. */
function manyInstances(): [Doc, Doc] {
  const entities: Ent[] = [];
  for (let i = 0; i < 40; i++) {
    entities.push({
      type: "circle",
      center: { x: 20 + (i % 8) * 18, y: 20 + Math.floor(i / 8) * 18 },
      radius: 5,
      id: `ent-c${i}`,
      isConstruction: false,
      layerId: "layer-0",
    });
  }
  const a: Doc = {
    version: 3,
    name: "40 instances",
    canvas: { width: 170, height: 110 },
    displayUnit: "mm",
    stockThickness: 12,
    origin: { x: "left", y: "bottom", z: "top" },
    groups: [],
    layers: [{ id: "layer-0", name: "Default", color: "#cdd2da", visible: true, locked: false }],
    activeLayerId: "layer-0",
    entities,
    constraints: [],
    dimensions: [],
  };
  const b = clone(a);
  // One moved 0.2 mm, one moved 3 mm, one resized — all "changed", wildly
  // different in how much they LOOK changed.
  const c = (id: string): Ent & { center: { x: number; y: number }; radius: number } =>
    b.entities.find((e) => e.id === id)! as Ent & {
      center: { x: number; y: number };
      radius: number;
    };
  c("ent-c11").center = { x: c("ent-c11").center.x + 0.2, y: c("ent-c11").center.y };
  c("ent-c22").center = { x: c("ent-c22").center.x + 3, y: c("ent-c22").center.y };
  c("ent-c30").radius = 7;
  b.entities = b.entities.filter((e) => e.id !== "ent-c5");
  b.entities.push({
    type: "circle",
    center: { x: 20 + 5 * 18, y: 20 + 4 * 18 },
    radius: 5,
    id: "ent-c40",
    isConstruction: false,
    layerId: "layer-0",
  });
  return [a, b];
}

/**
 * The array cases that DECIDE whether canvas colour is enough on its own.
 *
 * "regenerated": a pattern regenerated on one branch mints NEW ids for every
 * instance (see the rcam-git-merge notes), so an id-keyed diff reads it as 40
 * removals and 40 additions sitting exactly on top of each other — not as
 * "nothing happened", which is what it LOOKS like on the canvas.
 *
 * "allNudged": the whole array moved 0.2 mm. Every instance is legitimately
 * changed, so the honest frame is 40 amber circles — it says "everything
 * changed" and shows nothing.
 */
function arrayCase(kind: "regenerated" | "allNudged"): () => [Doc, Doc] {
  return () => {
    const [a] = manyInstances();
    const b = clone(a);
    for (const e of b.entities) {
      const c = e as Ent & { center: { x: number; y: number } };
      if (kind === "regenerated") c.id = `${c.id}-regen`;
      else c.center = { x: c.center.x + 0.2, y: c.center.y };
    }
    return [a, b];
  };
}

const SCENARIOS: {
  name: string;
  make: () => [Doc, Doc];
  ghost: boolean;
  zoomAt: [number, number];
}[] = [
  { name: "1-mixed-ghost", make: mixedEdit, ghost: true, zoomAt: [40, 40] },
  { name: "2-mixed-no-ghost", make: mixedEdit, ghost: false, zoomAt: [40, 40] },
  { name: "3-many-ghost", make: manyInstances, ghost: true, zoomAt: [74, 38] },
  { name: "4-many-no-ghost", make: manyInstances, ghost: false, zoomAt: [74, 38] },
  { name: "5-pattern-regenerated", make: arrayCase("regenerated"), ghost: false, zoomAt: [74, 38] },
  { name: "6-whole-array-nudged", make: arrayCase("allNudged"), ghost: true, zoomAt: [74, 38] },
];

/**
 * Clear the renderer's DOF status map so the layer colours are what actually
 * reaches the canvas. Stands in for the decision the real feature has to make:
 * diff colouring must OUTRANK constraint-status colouring, or it never shows.
 */
async function suppressDof(page: import("@playwright/test").Page): Promise<void> {
  await page.evaluate(() => {
    const app = (window as unknown as { __app: AppHook }).__app;
    app.renderer.entityStatus = new Map();
    app.requestRender();
  });
  await page.waitForTimeout(250);
}

test("diff legibility probe", async ({ page }) => {
  mkdirSync(OUT, { recursive: true });
  await page.setViewportSize({ width: 1400, height: 900 });
  const notes: string[] = [];

  for (const s of SCENARIOS) {
    const [a, b] = s.make();
    // A goto that changes only the #fragment is a SAME-DOCUMENT navigation, so
    // the app is never rebuilt and every scenario after the first reads the
    // first one back. The identical entity counts that exposed this are why the
    // per-layer control below is printed at all.
    await page.goto("about:blank");
    await openDoc(page, compose(a, b, s.ghost));
    const info = await page.evaluate(() => {
      const app = (window as unknown as { __app: AppHook }).__app;
      const doc = app.project.doc;
      app.view.fit(doc.bounds());
      app.requestRender();
      const status = app.entityStatus as Map<string, string> | undefined;
      const dof: Record<string, number> = {};
      for (const v of status?.values() ?? []) dof[v] = (dof[v] ?? 0) + 1;
      const perLayer: Record<string, number> = {};
      for (const e of doc.entities)
        perLayer[e.layerId ?? "-"] = (perLayer[e.layerId ?? "-"] ?? 0) + 1;
      return { scale: app.view.scale as number, dof, n: doc.entities.length as number, perLayer };
    });
    await page.waitForTimeout(500);
    // AS THE APP DRAWS IT TODAY. The DOF colour (blue = under-defined) sits ABOVE
    // layer.color in the renderer cascade, and a normal design is mostly free,
    // so this frame is entirely blue and the diff classes are invisible.
    await page.screenshot({ path: join(OUT, `${s.name}-fit-dof.png`) });
    await suppressDof(page);
    await page.screenshot({ path: join(OUT, `${s.name}-fit.png`) });
    notes.push(
      `${s.name}: fit ${info.scale.toFixed(2)} px/mm — 0.2 mm = ${(info.scale * 0.2).toFixed(2)} px` +
        ` | ${info.n} entities ${JSON.stringify(info.perLayer)} | DOF ${JSON.stringify(info.dof)}`,
    );

    // Second look: zoomed hard onto the subtle change, to see what it takes.
    await page.evaluate((at: [number, number]) => {
      const app = (window as unknown as { __app: AppHook }).__app;
      app.view.scale = 60;
      app.view.tx = app.view.width / 2 - at[0] * app.view.scale;
      app.view.ty = app.view.height / 2 + at[1] * app.view.scale;
      app.requestRender();
    }, s.zoomAt);
    await page.waitForTimeout(400);
    await suppressDof(page);
    await page.screenshot({ path: join(OUT, `${s.name}-zoom60.png`) });
  }
  console.log(`\n=== diff legibility probe ===\n${notes.join("\n")}\nscreenshots: ${OUT}\n`);
});
