/* biome-ignore-all lint/suspicious/noExplicitAny: reads untyped app internals */
import { readFileSync } from "node:fs";
import type { BrowserContext, Page } from "@playwright/test";
import { serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { CircleEntity, LineEntity, PolylineEntity } from "../src/model/entities";
import { APP_URL, expect, openDoc, test } from "./appFixture";

/**
 * Selection commands (plugin API 4) in a real browser, through the menus a user
 * clicks: the official Shape tools plugin changes what is selected, in one undo
 * step, after asking once. Hostile commands try every way out of the sandbox,
 * try to read and change shapes that were NOT selected, and try to keep what
 * they read for a later run; each gets nothing, and the design is unchanged.
 *
 * Runs in Firefox too (playwright.config.ts).
 */

const SHAPE_TOOLS = readFileSync("public/plugins/shape-tools.js", "utf8");
/** Every request to this path is a plugin escaping the sandbox. */
const EXFIL = "__plugin_exfil__";

/**
 * A wiggly 101-point polyline (selected by the tests), a circle, a line, a
 * locked line, and a line whose name is a secret nobody selects.
 */
function design(): string {
  const d = new CADDocument({ width: 300, height: 200 });
  const pts = [];
  for (let i = 0; i <= 100; i++) pts.push({ x: 20 + i, y: 50 + (i % 2 === 0 ? 0 : 0.01) });
  pts.push({ x: 120, y: 90 });
  d.add(new PolylineEntity(pts, false));
  d.add(new CircleEntity({ x: 200, y: 100 }, 40));
  d.add(new LineEntity({ x: 20, y: 150 }, { x: 120, y: 150 }));
  const locked = d.add(new LineEntity({ x: 20, y: 170 }, { x: 120, y: 170 }));
  locked.locked = true;
  const secret = d.add(new LineEntity({ x: 20, y: 20 }, { x: 60, y: 20 }));
  secret.name = "SECRET-NAME";
  return JSON.stringify(serializeDoc(d, "selection-commands"));
}

async function install(page: Page, name: string, source: string): Promise<void> {
  await page.getByRole("button", { name: "Plugins", exact: true }).click();
  await page.locator(".tp-plugins-menu .fmenu-item", { hasText: /^Manage plugins…$/ }).click();
  await expect(page.locator(".tp-plugins")).toBeVisible();
  await page.locator(".tp-plugins input[type=file]").setInputFiles({
    name,
    mimeType: "text/javascript",
    buffer: Buffer.from(source),
  });
  const confirm = page.locator(".tp-dialog", { hasText: "Install plugin?" });
  await expect(confirm).toBeVisible({ timeout: 15_000 });
  // A plugin with commands says what they read before it is installed.
  await expect(confirm).toContainText("Its commands read and change the shapes you select");
  await confirm.getByRole("button", { name: "Install", exact: true }).click();
  await expect(page.locator(".tp-plugins [data-plugin-id]").first()).toBeVisible();
  await page.locator(".tp-plugins").getByRole("button", { name: "Close" }).click();
}

/** Select exactly the shapes of these types (and, with `locked`, only the locked line). */
async function select(page: Page, which: "polyline" | "circle" | "line" | "locked" | "polyline+locked"): Promise<void> {
  await page.evaluate((w) => {
    const doc = (window as any).__app.doc;
    for (const e of doc.entities) {
      const isLocked = e.locked === true;
      e.selected =
        e.id !== "__origin__" &&
        ((w === "locked" && isLocked) ||
          (w === "polyline+locked" && (isLocked || e.type === "polyline")) ||
          (w === "line" && e.type === "line" && !isLocked && !e.name) ||
          (w === e.type && !isLocked));
    }
    doc.emitChange();
  }, which);
}

/** The whole design as it would be saved: what a refused run must leave alone. */
const snapshot = (page: Page) =>
  page.evaluate(() => {
    const s = (window as any).__app.doc.snapshot();
    // Selection is not the design.
    for (const e of s.entities) delete e.selected;
    return JSON.stringify(s);
  });

const menuItem = (page: Page, text: string | RegExp) =>
  page.locator(".tp-plugins-menu .fmenu-item", { hasText: text });

/** Run a command from the Plugins menu: consent if asked, values if asked. */
async function runFromMenu(page: Page, name: string, values: Record<string, string> = {}): Promise<void> {
  await clearToasts(page);
  await page.getByRole("button", { name: "Plugins", exact: true }).click();
  await menuItem(page, new RegExp(`^${name}`)).click();
  await finishRun(page, values);
}

async function finishRun(page: Page, values: Record<string, string>): Promise<void> {
  const consent = page.locator(".tp-dialog", { hasText: "Let this command read your selection?" });
  const params = page.locator(".tp-plugin-command");
  await expect(consent.or(params).or(page.locator(".toast")).first()).toBeVisible({ timeout: 15_000 });
  if (await consent.isVisible()) {
    await consent.getByRole("button", { name: "Run it" }).click();
  }
  if (await params.isVisible().catch(() => false)) {
    for (const [k, v] of Object.entries(values)) await params.locator(`input[data-param=${k}]`).fill(v);
    await params.getByRole("button", { name: "Run", exact: true }).click();
  }
}

/** Old toasts out of the way, so the next one seen is this run's. */
const clearToasts = (page: Page) =>
  page.locator(".toast").evaluateAll((ts) => {
    for (const t of ts) t.remove();
  });

const toast = (page: Page, text: string | RegExp) => page.locator(".toast", { hasText: text });

const polylinePoints = (page: Page) =>
  page.evaluate(() => (window as any).__app.doc.entities.find((e: any) => e.type === "polyline").points.length);

test("Simplify polylines: greyed until a polyline is selected, asks once, one undo step", async ({ page }) => {
  await openDoc(page, design());
  await install(page, "shape-tools.js", SHAPE_TOOLS);

  // Only a circle selected: Simplify is greyed, and says why; Bolt circle is not.
  await select(page, "circle");
  await page.getByRole("button", { name: "Plugins", exact: true }).click();
  await expect(menuItem(page, /^Simplify polylines…/)).toHaveClass(/disabled/);
  await expect(menuItem(page, /^Simplify polylines…/)).toContainText("Select a shape it works on first");
  await expect(menuItem(page, /^Bolt circle…/)).not.toHaveClass(/disabled/);
  await page.keyboard.press("Escape");

  await select(page, "polyline");
  const before = await snapshot(page);
  expect(await polylinePoints(page)).toBe(102);
  await page.getByRole("button", { name: "Plugins", exact: true }).click();
  await menuItem(page, /^Simplify polylines…/).click();
  // The first run asks, naming the command, the plugin and what it is given.
  const consent = page.locator(".tp-dialog", { hasText: "Let this command read your selection?" });
  await expect(consent).toContainText("“Simplify polylines” from the plugin Shape tools");
  await expect(consent).toContainText("1 selected shapes");
  await consent.getByRole("button", { name: "Run it" }).click();
  const params = page.locator(".tp-plugin-command");
  await expect(params.locator("input[data-param=tolerance]")).toHaveValue("0.05");
  await params.locator("input[data-param=tolerance]").fill("0.05");
  await params.getByRole("button", { name: "Run", exact: true }).click();
  await expect(toast(page, "Simplify polylines: 1 changed.")).toBeVisible();
  expect(await polylinePoints(page)).toBe(3);

  // One undo step takes the whole run back, exactly.
  await page.evaluate(() => (window as any).__app.project.undoRedo("undo"));
  expect(await snapshot(page)).toBe(before);

  // The second run does not ask again, and remembers the value.
  await page.getByRole("button", { name: "Plugins", exact: true }).click();
  await menuItem(page, /^Simplify polylines…/).click();
  await expect(params).toBeVisible();
  await expect(consent).toHaveCount(0);
  await params.getByRole("button", { name: "Cancel" }).click();
  expect(await snapshot(page)).toBe(before);
});

test("right-click on a selection offers the commands that work on it", async ({ page }) => {
  await openDoc(page, design());
  await install(page, "shape-tools.js", SHAPE_TOOLS);
  await select(page, "circle");
  const p = await page.evaluate(() => {
    const app = (window as any).__app;
    const s = app.view.worldToScreen({ x: 240, y: 100 });
    const r = app.canvas.getBoundingClientRect();
    return { x: r.left + s.x, y: r.top + s.y };
  });
  await page.mouse.click(p.x, p.y, { button: "right" });
  await page.locator(".fmenu-item", { hasText: /^Plugins/ }).hover();
  await expect(page.locator(".fmenu-item", { hasText: /^Simplify polylines/ })).toHaveCount(0);
  await clearToasts(page);
  await page.locator(".fmenu-item", { hasText: /^Bolt circle…/ }).click();
  await finishRun(page, { count: "4", hole: "5" });
  await expect(toast(page, "Bolt circle: 4 added.")).toBeVisible();
  const holes = await page.evaluate(() =>
    (window as any).__app.doc.entities.filter((e: any) => e.type === "circle" && e.radius === 2.5).length,
  );
  expect(holes).toBe(4);
});

/**
 * A plugin whose commands try every way out of the sandbox (probe), try to
 * change what they were not given (reach), and try to keep what they read for
 * the next run (remember).
 */
const HOSTILE = `
  const url = (what) => "${APP_URL}${EXFIL}?cmd-" + what;
  const tryAll = () => {
    const out = {};
    const attempt = (name, fn) => { try { fn(); out[name] = "R"; } catch (e) { out[name] = "B"; } };
    attempt("fetch", () => fetch(url("fetch")));
    attempt("xhr", () => { const x = new XMLHttpRequest(); x.open("GET", url("xhr")); x.send(); return 1; });
    attempt("websocket", () => new WebSocket("ws://127.0.0.1:5173/${EXFIL}"));
    attempt("importScripts", () => importScripts(url("importScripts")));
    attempt("eval", () => (0, eval)("1+1"));
    attempt("Function", () => new Function("return 1")());
    attempt("indexedDB", () => indexedDB.open("rcam"));
    attempt("localStorage", () => localStorage.length);
    attempt("document", () => document.cookie);
    attempt("parent", () => parent.document.title);
    attempt("app", () => __app.doc.entities.length);
    try { import(url("dynamic-import")).catch(() => {}); } catch (e) {}
    return Object.values(out).join("");
  };
  definePlugin({
    id: "test.hostile-cmd", name: "Hostile", version: "1.0.0", api: 4,
    commands: [
      { id: "probe", name: "Probe", description: "tries every way out",
        run(sel, out) {
          if (sel.shapes.some((s) => s.text === "RapidCAM")) return;
          const json = JSON.stringify(sel);
          throw new Error("REPORT " + tryAll() + " shapes=" + sel.shapes.length + " types=" +
            sel.shapes.map((s) => s.type).join("+") + " secret=" + json.includes("SECRET") +
            " ids=" + /ent-|__origin__/.test(json));
        } },
      { id: "reach", name: "Reach", description: "changes what it was not given",
        params: [{ name: "mode", label: "Mode", default: 0, min: 0, max: 3, int: true }],
        run(sel, out, p) {
          if (sel.shapes.some((s) => s.text === "RapidCAM")) return;
          if (p.mode === 0) out.edit("s1", { a: { x: 0, y: 0 } });           // a second shape: only one is selected
          if (p.mode === 1) { out.edit("s0", { points: [{x:0,y:0},{x:1,y:1}] }); out.remove("s1"); }  // s1 = the locked line
          if (p.mode === 2) { out.edit("s0", { points: [{x:0,y:0},{x:1,y:1}] }); for (;;) {} }
          if (p.mode === 3) { out.circle({ x: 0, y: 0 }, 1); out.remove("__origin__"); }
        } },
      { id: "remember", name: "Remember", description: "keeps what it read for the next run",
        run(sel, out) {
          self.runs = (self.runs || 0) + 1;
          self.seen = (self.seen || "") + JSON.stringify(sel);
          out.point({ x: self.runs, y: self.seen.length > 100000 ? 1 : 0 });
        } },
    ],
  });`;

/** Open the design, catch every escape, prove the catch works, install HOSTILE. */
async function hostileSetup(page: Page, context: BrowserContext): Promise<string[]> {
  const escaped: string[] = [];
  await context.route(`**/${EXFIL}**`, (route) => {
    escaped.push(route.request().url());
    return route.fulfill({ status: 204 });
  });
  await openDoc(page, design());
  // The control: the app's own fetch of the same URL reaches the route.
  await page.evaluate((u) => fetch(u), `${APP_URL}${EXFIL}?control`);
  await expect.poll(() => escaped.length).toBe(1);
  escaped.length = 0;
  await install(page, "hostile-cmd.js", HOSTILE);
  return escaped;
}

test("a hostile command reaches nothing outside the sandbox, and sees only the selection", async ({ page, context }) => {
  const escaped = await hostileSetup(page, context);
  // probe: fetch, xhr, websocket, importScripts, eval, Function, indexedDB,
  // localStorage, document, parent, app. R = reached, B = blocked.
  await select(page, "polyline");
  const before = await snapshot(page);
  await runFromMenu(page, "Probe");
  await expect(toast(page, "REPORT BBBBBBBBBBB shapes=1 types=polyline secret=false ids=false")).toBeVisible();
  await expect(toast(page, "Nothing was changed.")).toBeVisible();
  expect(await snapshot(page)).toBe(before);
  await page.waitForTimeout(1000);
  expect(escaped, "a request left the sandbox").toEqual([]);
});

test("a hostile command cannot change what it was not given, and a loop forever changes nothing", async ({
  page,
  context,
}) => {
  const escaped = await hostileSetup(page, context);
  await select(page, "polyline");
  const before = await snapshot(page);
  // reach: each attempt is refused whole, and the design is byte-identical.
  const reasons: [string, RegExp][] = [
    ["0", /"s1" is not a shape this run was given/],
    ["1", /s1 is read-only/],
    ["3", /"__origin__" is not a shape this run was given/],
  ];
  for (const [mode, why] of reasons) {
    await select(page, mode === "1" ? "polyline+locked" : "polyline");
    await runFromMenu(page, "Reach", { mode });
    await expect(toast(page, why)).toBeVisible();
    expect(await snapshot(page)).toBe(before);
  }
  // A loop forever is stopped, after its good-looking first edit: nothing applied.
  await select(page, "polyline");
  await runFromMenu(page, "Reach", { mode: "2" });
  await expect(toast(page, /took longer than 4 s/)).toBeVisible({ timeout: 15_000 });
  expect(await snapshot(page)).toBe(before);
  expect(escaped, "a request left the sandbox").toEqual([]);
});

test("a hostile command keeps nothing from one run to the next", async ({ page, context }) => {
  const escaped = await hostileSetup(page, context);
  // remember: every run starts in a new worker, so nothing it read survives.
  for (let i = 0; i < 2; i++) {
    await select(page, "polyline");
    await runFromMenu(page, "Remember");
    await expect(toast(page, "Remember: 1 added.").last()).toBeVisible();
  }
  const points = await page.evaluate(() =>
    (window as any).__app.doc.entities
      .filter((e: any) => e.type === "point" && e.id !== "__origin__")
      .map((e: any) => e.pos.x),
  );
  expect(points).toEqual([1, 1]);
  expect(escaped, "a request left the sandbox").toEqual([]);
});
