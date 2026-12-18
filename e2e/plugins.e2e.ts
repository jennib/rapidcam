/* biome-ignore-all lint/suspicious/noExplicitAny: reads untyped app internals */
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { StorageKeys } from "../src/core/storageKeys";
import { APP_URL, expect, test, waitForApp } from "./appFixture";

/**
 * Plugins, in a real browser: install from a file, insert from the Insert menu,
 * survive a reload — and the sandbox's promises, driven by hostile plugins.
 *
 * The Plugins dialog tells the user a plugin "cannot see your designs, open
 * your files or use the internet". That sentence is only true because of the
 * opaque-origin iframe + CSP + worker in src/plugins/sandboxHost.ts, and this
 * spec is what holds it: a plugin that tries every way out, and a server that
 * must see none of them.
 *
 * Runs in Firefox too (playwright.config.ts): the user's browser, and sandbox
 * behaviour is exactly where engines can differ.
 */

const FLANGE = readFileSync("public/plugins/example-flange.js", "utf8");

/** Every request to this path is a plugin escaping the sandbox. */
const EXFIL = "__plugin_exfil__";

async function newProject(page: Page): Promise<void> {
  await page.goto(APP_URL);
  await waitForApp(page);
  await page.locator(".welcome-backdrop .welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
}

async function openPlugins(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Insert" }).click();
  await page.locator(".fmenu-item", { hasText: /^Plugins…$/ }).click();
  await expect(page.locator(".tp-plugins")).toBeVisible();
}

/** Install `source` through the dialog's file picker and its confirm. */
async function installFile(page: Page, name: string, source: string): Promise<void> {
  await openPlugins(page);
  await page.locator(".tp-plugins input[type=file]").setInputFiles({
    name,
    mimeType: "text/javascript",
    buffer: Buffer.from(source),
  });
  const confirm = page.locator(".tp-dialog", { hasText: "Install plugin?" });
  await expect(confirm).toBeVisible({ timeout: 15_000 });
  await confirm.getByRole("button", { name: "Install", exact: true }).click();
  await expect(page.locator(".tp-plugins [data-plugin-id]")).toHaveCount(1);
  await page.locator(".tp-plugins").getByRole("button", { name: "Close" }).click();
}

function field(page: Page, label: RegExp) {
  return page
    .locator(".tp-dialog .tp-field", { has: page.locator("label", { hasText: label }) })
    .locator("input");
}

const entityCount = (page: Page) =>
  page.evaluate(
    () => (window as any).__app.doc.entities.filter((e: any) => e.id !== "__origin__").length,
  );

test("install the example plugin, insert its part, edit it, and find it after a reload", async ({
  page,
}) => {
  await newProject(page);
  await installFile(page, "example-flange.js", FLANGE);

  await page.getByRole("button", { name: "Insert" }).click();
  const item = page.locator(".fmenu-item", { hasText: /^Bolt-circle flange…/ });
  await expect(item).toBeVisible();
  await expect(item).toContainText("A round plate with a centre bore");
  await item.click();

  const holes = field(page, /^Bolt holes$/);
  await expect(holes).toHaveValue("6");
  await holes.fill("8");
  await page.locator(".tp-dialog .tp-apply-btn").click();
  await expect(page.locator(".tp-dialog")).toHaveCount(0);

  const state = await page.evaluate(() => {
    const doc = (window as any).__app.doc;
    return {
      feature: doc.features.map((f: any) => [f.generatorId, f.params.holes]),
      ops: doc.operations.map((o: any) => o.name),
    };
  });
  expect(state.feature).toEqual([["plugin:example.flange/bolt-circle-flange", 8]]);
  expect(await entityCount(page)).toBe(10); // outline + bore + 8 holes
  expect(state.ops).toEqual(["Flange holes", "Flange outline"]);

  // Re-edit through the feature's own Edit… (the properties panel), 8 → 5 holes.
  await page.evaluate(() => {
    const app = (window as any).__app;
    for (const e of app.doc.entities) e.selected = e.id !== "__origin__";
    app.doc.emitChange();
  });
  await page.getByRole("button", { name: "Edit…" }).first().click();
  await expect(field(page, /^Bolt holes$/)).toHaveValue("8");
  await field(page, /^Bolt holes$/).fill("5");
  await page.locator(".tp-dialog .tp-apply-btn").click();
  await expect(page.locator(".tp-dialog")).toHaveCount(0);
  expect(await entityCount(page)).toBe(7);

  // Installed plugins live in IndexedDB, not in the page.
  await page.reload();
  await waitForApp(page);
  await page.locator(".welcome-backdrop .welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
  await page.getByRole("button", { name: "Insert" }).click();
  await page.locator(".fmenu-item", { hasText: /^Bolt-circle flange…/ }).click();
  await page.locator(".tp-dialog .tp-apply-btn").click();
  await expect(page.locator(".tp-dialog")).toHaveCount(0);
  expect(await entityCount(page)).toBe(8);
});

test("a hostile plugin reaches nothing: no network, no storage, no app, no eval", async ({
  page,
  context,
}) => {
  // What counts as an escape is a request that reaches the ROUTE — the network
  // layer. Not the page's "request" event: Chromium announces a worker's
  // dynamic import() there and then refuses it under the sandbox's CSP, so the
  // event fires for a request that never leaves (measured: no server hit, no
  // route call).
  const escaped: string[] = [];
  await context.route(`**/${EXFIL}**`, (route) => {
    escaped.push(route.request().url());
    return route.fulfill({ status: 204 });
  });
  await newProject(page);
  // The control: the same URL fetched by the app's own page DOES reach the
  // route, so an empty list below means blocked, not unobserved.
  await page.evaluate((u) => fetch(u), `${APP_URL}${EXFIL}?control`);
  await expect.poll(() => escaped.length).toBe(1);
  escaped.length = 0;
  // Something worth stealing: the app's own storage, which the fixture filled.
  const consent = StorageKeys.analyticsConsent;
  expect(await page.evaluate((k) => localStorage.getItem(k), consent)).toBe("denied");

  const hostile = `
    const url = (what) => "${APP_URL}${EXFIL}?" + what;
    const tryAll = () => {
      const out = {};
      // One letter per outcome: the whole report has to fit in one note (500 characters).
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
      attempt("worker", () => new Worker(url("worker")));
      try { import(url("dynamic-import")).catch(() => {}); } catch (e) {}
      return out;
    };
    const atLoad = tryAll();
    definePlugin({
      id: "test.hostile", name: "Hostile", version: "1.0.0",
      generators: [{ id: "probe", name: "Probe", description: "tries every way out",
        build(s) {
          s.note(JSON.stringify({ atLoad, atBuild: tryAll() }));
          return [s.circle({ x: 0, y: 0 }, 10)];
        } }],
    });`;
  await installFile(page, "hostile.js", hostile);

  await page.getByRole("button", { name: "Insert" }).click();
  await page.locator(".fmenu-item", { hasText: /^Probe…/ }).click();
  const notes = page.locator(".tp-dialog .tp-dialog-body div", { hasText: "atLoad" }).last();
  await expect(notes).toBeVisible();
  const report = JSON.parse((await notes.textContent())!.replace(/^ⓘ\s*/, ""));
  for (const phase of ["atLoad", "atBuild"]) {
    for (const [name, outcome] of Object.entries(report[phase])) {
      expect(outcome, `${phase} ${name} (R = reached, B = blocked)`).toBe("B");
    }
  }
  // Give anything that slipped out asynchronously (import(), a late fetch) time to arrive.
  await page.waitForTimeout(1000);
  expect(escaped, "a request left the sandbox").toEqual([]);
  // And the app's own storage is untouched and still readable by the app.
  expect(await page.evaluate((k) => localStorage.getItem(k), consent)).toBe("denied");
});

test("a plugin that hangs is stopped, says so, and the app stays responsive", async ({ page }) => {
  await newProject(page);
  const hang = `definePlugin({
    id: "test.hang", name: "Hang", version: "1.0.0",
    generators: [{ id: "spin", name: "Spinner", description: "hangs above 1",
      build(s) {
        const n = s.param("n", 1, { min: 0, max: 5 });
        if (n > 1) for (;;) {}
        return [s.circle({ x: 0, y: 0 }, 5 + n)];
      } }],
  });`;
  await installFile(page, "hang.js", hang);
  await page.getByRole("button", { name: "Insert" }).click();
  await page.locator(".fmenu-item", { hasText: /^Spinner…/ }).click();
  const n = field(page, /^n$/);
  await n.fill("2");
  // The canvas keeps answering while the plugin spins in its worker.
  const t0 = Date.now();
  await page.evaluate(() => (window as any).__app.doc.entities.length);
  expect(Date.now() - t0).toBeLessThan(1000);
  await expect(page.locator(".tp-dialog")).toContainText("took longer than 4 s and was stopped", {
    timeout: 10_000,
  });
  // A stopped plugin starts again on the next run.
  await n.fill("1");
  await expect(page.locator(".tp-dialog")).not.toContainText("took longer", { timeout: 10_000 });
  await page.locator(".tp-dialog .tp-apply-btn").click();
  await expect(page.locator(".tp-dialog")).toHaveCount(0);
  expect(await entityCount(page)).toBe(1);
});

test("a file that is not a plugin is refused with a reason, and nothing is installed", async ({
  page,
}) => {
  await newProject(page);
  await openPlugins(page);
  await page.locator(".tp-plugins input[type=file]").setInputFiles({
    name: "nope.js",
    mimeType: "text/javascript",
    buffer: Buffer.from("console.log('hello')"),
  });
  await expect(page.locator(".tp-plugins [role=status]")).toContainText("never calls definePlugin");
  await expect(page.locator(".tp-plugins")).toContainText("No plugins installed.");
});

test("a part whose plugin was removed keeps its shapes and says which plugin it needs", async ({
  page,
}) => {
  await newProject(page);
  await installFile(page, "example-flange.js", FLANGE);
  await page.getByRole("button", { name: "Insert" }).click();
  await page.locator(".fmenu-item", { hasText: /^Bolt-circle flange…/ }).click();
  await page.locator(".tp-dialog .tp-apply-btn").click();
  await expect(page.locator(".tp-dialog")).toHaveCount(0);
  expect(await entityCount(page)).toBe(8);

  await openPlugins(page);
  await page.locator(".tp-plugins").getByRole("button", { name: "Remove" }).click();
  await page
    .locator(".tp-dialog", { hasText: "Remove plugin?" })
    .getByRole("button", { name: "Remove" })
    .click();
  await expect(page.locator(".tp-plugins")).toContainText("No plugins installed.");
  await page.locator(".tp-plugins").getByRole("button", { name: "Close" }).click();

  // The shapes are still there, and still the part's.
  expect(await entityCount(page)).toBe(8);
  await page.evaluate(() => {
    const app = (window as any).__app;
    for (const e of app.doc.entities) e.selected = e.id !== "__origin__";
    app.doc.emitChange();
  });
  // No Edit… button, and a line saying why instead.
  await expect(page.getByRole("button", { name: "Edit…" })).toHaveCount(0);
  await expect(page.locator(".props-feature-missing")).toContainText("example.flange");
  await expect(page.locator(".props-feature-missing")).toContainText("not installed");
});

// ── A second plugin, written from the guide alone ────────────────────────────

const DOOR = readFileSync("e2e/fixtures/cabinet-door-plugin.js", "utf8");

/** A field's row in the open part dialog, by the start of its label ("Width (mm)"). */
const fieldRow = (page: Page, label: RegExp) =>
  page.locator(".tp-dialog .tp-field", { has: page.locator("label", { hasText: label }) });

/** Every page error, the sandboxed plugin frame's included. */
function pageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  return errors;
}

const partState = (page: Page) =>
  page.evaluate(() => {
    const doc = (window as any).__app.doc;
    const ents = doc.entities.filter((e: any) => e.id !== "__origin__");
    const layerName = (id: string) => doc.layers.find((l: any) => l.id === id)?.name;
    const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const e of ents) {
      const b = e.bounds();
      box.minX = Math.min(box.minX, b.min.x);
      box.minY = Math.min(box.minY, b.min.y);
      box.maxX = Math.max(box.maxX, b.max.x);
      box.maxY = Math.max(box.maxY, b.max.y);
    }
    return {
      params: doc.features.map((f: any) => ({ ...f.params })),
      ids: ents.map((e: any) => e.id).sort(),
      layers: [...new Set(ents.map((e: any) => layerName(e.layerId)))].sort(),
      fixtureLayers: doc.layers.filter((l: any) => l.fixture).map((l: any) => l.name),
      heights: [...new Set(ents.map((e: any) => e.fixtureHeight))],
      variables: doc.variables.map((v: any) => v.name),
      ops: doc.operations.map((o: any) => ({
        name: o.name as string,
        targets: [...o.entityIds].sort() as string[],
      })) as { name: string; targets: string[] }[],
      box,
    };
  });

test("a plugin's drop-downs, notes, layer, variable and keys work through an edit", async ({
  page,
}) => {
  const errors = pageErrors(page);
  await newProject(page);
  await installFile(page, "cabinet-door-plugin.js", DOOR);

  await page.getByRole("button", { name: "Insert" }).click();
  await expect(
    page.locator(".fmenu-item", { hasText: /^Clamp keep-outs on the blank…/ }),
  ).toBeVisible();
  await page.locator(".fmenu-item", { hasText: /^Cabinet door with hinge cups…/ }).click();

  const hinges = fieldRow(page, /^Hinges$/).locator("select");
  await expect(hinges.locator("option")).toHaveText(["2 hinges", "3 hinges", "4 hinges"]);
  await fieldRow(page, /^Width \(/)
    .locator("input")
    .fill("300");
  await fieldRow(page, /^Height \(/)
    .locator("input")
    .fill("360");
  await fieldRow(page, /^First hinge from end \(/)
    .locator("input")
    .fill("60");
  await hinges.selectOption({ label: "3 hinges" });
  // The plugin reads the blank (10 mm thick by default) and says so.
  await expect(page.locator(".tp-dialog")).toContainText(
    "Hinge cups are 12.5 mm deep: the blank is only 10.00 mm thick",
  );
  await page.locator(".tp-dialog .tp-apply-btn").click();
  await expect(page.locator(".tp-dialog")).toHaveCount(0);

  const before = await partState(page);
  expect(before.params).toEqual([
    { width: 300, height: 360, corner: 6, hinges: 3, side: 0, inset: 60 },
  ]);
  expect(before.layers).toEqual(["Default", "Hinges"]);
  expect(before.variables).toContain("doorWidth");
  expect(before.ops.map((o) => [o.name, o.targets.length])).toEqual([
    ["Hinge cups", 3],
    ["Hinge pilots", 6],
    ["Door outline", 8], // 4 lines + 4 corner arcs, one profile
  ]);

  // 3 → 2 hinges: the two cups that stay keep their ids (s.key), so the toolpath
  // still holds them; the third drops out with its pilots.
  await page.evaluate(() => {
    const app = (window as any).__app;
    for (const e of app.doc.entities) e.selected = e.id !== "__origin__";
    app.doc.emitChange();
  });
  await page.getByRole("button", { name: "Edit…" }).first().click();
  await expect(fieldRow(page, /^Hinges$/).locator("select")).toHaveValue("3");
  await fieldRow(page, /^Hinges$/)
    .locator("select")
    .selectOption({ label: "2 hinges" });
  await page.locator(".tp-dialog .tp-apply-btn").click();
  await expect(page.locator(".tp-dialog")).toHaveCount(0);

  const after = await partState(page);
  expect(after.params[0].hinges).toBe(2);
  const [cupsBefore, cupsAfter] = [before.ops[0].targets, after.ops[0].targets];
  expect(cupsAfter).toHaveLength(2);
  expect(cupsAfter.every((id) => cupsBefore.includes(id))).toBe(true);
  expect(after.ops[1].targets).toHaveLength(4);
  expect(after.ops[2].targets).toEqual(before.ops[2].targets);
  expect(errors).toEqual([]);
});

test('a placement: "stock" plugin part sits on the blank and follows a resize', async ({
  page,
}) => {
  const errors = pageErrors(page);
  await newProject(page);
  await installFile(page, "cabinet-door-plugin.js", DOOR);
  await page.getByRole("button", { name: "Insert" }).click();
  await page.locator(".fmenu-item", { hasText: /^Clamp keep-outs on the blank…/ }).click();
  await page.locator(".tp-dialog .tp-apply-btn").click();
  await expect(page.locator(".tp-dialog")).toHaveCount(0);

  const blank = await page.evaluate(() => {
    const d = (window as any).__app.doc;
    return d.stockRect ?? { x: 0, y: 0, width: d.canvas.width, height: d.canvas.height };
  });
  const before = await partState(page);
  expect(before.fixtureLayers).toEqual(["Clamps"]);
  expect(before.heights).toEqual([20]);
  expect(before.box).toEqual({
    minX: blank.x,
    minY: blank.y,
    maxX: blank.x + blank.width,
    maxY: blank.y + blank.height,
  });

  // Shrink the blank as the Settings bar does. A new blank is a new run for the
  // sandbox, so this is the asynchronous path: prepare, then rebuild when ready.
  await page.evaluate(() => {
    const app = (window as any).__app;
    const d = app.doc;
    const r = d.stockRect ?? { x: 0, y: 0, width: d.canvas.width, height: d.canvas.height };
    d.stockRect = { ...r, width: r.width - 100, height: r.height - 100 };
    app.solver.onStockChanged();
  });
  await expect
    .poll(async () => (await partState(page)).box.maxX)
    .toBeCloseTo(blank.x + blank.width - 100, 6);
  const after = await partState(page);
  expect(after.box.maxY).toBeCloseTo(blank.y + blank.height - 100, 6);
  expect(after.ids).toEqual(before.ids);
  expect(errors).toEqual([]);
});
