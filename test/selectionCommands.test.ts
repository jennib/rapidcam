/**
 * Selection commands (plugin API 4): the boundary, driven end to end through the
 * Node sandbox (cli/pluginVm.ts), which shares every check with the browser's.
 *
 * Each guarantee the design makes is a test here, and each test perturbs ONE
 * thing against a control: the run that is allowed, and the one that is not.
 *  - A command is given only the selected shapes it accepts, under made-up refs.
 *  - It changes only what it was given, and nothing read-only.
 *  - One run is one undo step; a refused run changes nothing at all.
 * The browser's isolation is driven in e2e/selection-commands.e2e.ts.
 */

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test } from "vitest";
import { checkPluginSource } from "../cli/pluginCheck";
import { vmPluginSandbox } from "../cli/pluginVm";
import { serializeDoc } from "../src/io/fileio";
import type { CAMOperation } from "../src/cam/types";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument, type DocSnapshot, ORIGIN_ENTITY_ID } from "../src/model/document";
import {
  CircleEntity,
  type Entity,
  LineEntity,
  PolylineEntity,
  RasterImageEntity,
  RectEntity,
  TextEntity,
} from "../src/model/entities";
import { checkManifest, PLUGIN_API_VERSION, pluginCommandId } from "../src/plugins/definition";
import { PluginInstallError, PluginManager } from "../src/plugins/manager";
import { isReadOnlyForCommands, readSelection } from "../src/plugins/selectionApply";
import type { FeatureInstance } from "../src/model/document";
import type { PatternDef } from "../src/model/patterns";
import {
  findPluginCommand,
  type PluginCommand,
  pluginCommands,
  runSelectionCommand,
} from "../src/plugins/selectionCommands";
import { makeCommandOutput, normalizeEdits, TEST_SELECTION, testSelectionFor } from "../src/plugins/selectionData";
import { memoryPluginStore } from "../src/plugins/store";

const SHAPE_TOOLS = readFileSync("public/plugins/shape-tools.js", "utf8");

/**
 * A one-command plugin around `body`, the command's run(sel, out, p) body.
 * `hostile` code runs only on a real selection: on RapidCAM's install-time test
 * selection (the one with the text "RapidCAM") it behaves. A hostile plugin
 * would do exactly that, which is why the install check is not the boundary.
 */
function cmdPlugin(body: string, opts: { extra?: string; hostile?: boolean; id?: string } = {}): string {
  const guard = opts.hostile ? `if (sel.shapes.some((s) => s.text === "RapidCAM")) return;` : "";
  return `definePlugin({
  id: "${opts.id ?? "test.cmd"}", name: "Cmd", version: "1.0.0", api: 4,
  commands: [{ id: "c", name: "C", description: "test", ${opts.extra ?? ""}
    run(sel, out, p) { ${guard} ${body} } }],
});`;
}

const managers: PluginManager[] = [];
function manager(timeoutMs?: number): PluginManager {
  const sb = vmPluginSandbox(timeoutMs);
  const m = new PluginManager(memoryPluginStore(), () => sb);
  managers.push(m);
  return m;
}

afterEach(async () => {
  for (const m of managers.splice(0)) {
    for (const p of m.list()) await m.uninstall(p.manifest.id);
  }
});

async function install(source: string, timeoutMs?: number): Promise<PluginCommand> {
  const m = manager(timeoutMs);
  const manifest = await m.install(source);
  return findPluginCommand(pluginCommandId(manifest.id, manifest.commands![0].id))!;
}

/** The whole document as it would be saved and undone: the thing that must not change. */
const state = (doc: CADDocument): string => JSON.stringify(doc.snapshot());

/** A host that records undo steps instead of keeping a real stack. */
function host() {
  const pushed: DocSnapshot[] = [];
  let solves = 0;
  return {
    pushed,
    solves: () => solves,
    pushHistory: (s: DocSnapshot) => pushed.push(s),
    solve: () => {
      solves++;
    },
  };
}

function profileOp(entityIds: string[]): CAMOperation {
  return {
    id: "op1",
    name: "Profile",
    type: "profile",
    entityIds,
    side: "outside",
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 800,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -5,
    stepdown: 1,
    stepover: 0.4,
  } as CAMOperation;
}

/**
 * Two lines joined at a corner (a constraint, a dimension), a square polyline in
 * a toolpath, a circle, a text and an image. `select` names which are selected.
 */
function design(select: string[]) {
  const doc = new CADDocument({ width: 300, height: 200 });
  const lineA = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 50, y: 0 }));
  const lineB = doc.add(new LineEntity({ x: 50, y: 0 }, { x: 50, y: 40 }));
  const square = doc.add(
    new PolylineEntity(
      [
        { x: 100, y: 0 },
        { x: 140, y: 0 },
        { x: 140, y: 40 },
        { x: 100, y: 40 },
      ],
      true,
    ),
  );
  const circle = doc.add(new CircleEntity({ x: 200, y: 50 }, 10));
  const text = doc.add(new TextEntity("Hello", "font-a", 10, { x: 10, y: 100 }, 0));
  const image = doc.add(new RasterImageEntity("img-1", { x: 0, y: 150 }, 20, 20, 0));
  doc.addConstraint(
    makeConstraint("coincident", {
      points: [
        { entityId: lineA.id, key: "b" },
        { entityId: lineB.id, key: "a" },
      ],
    }),
  );
  doc.addDimension(makeDimension("distance", { entities: [lineA.id], value: 50, offset: 5 }));
  doc.operations.push(profileOp([square.id]));
  const byName: Record<string, Entity> = { lineA, lineB, square, circle, text, image };
  for (const n of select) byName[n].selected = true;
  return { doc, ...byName } as {
    doc: CADDocument;
    lineA: LineEntity;
    lineB: LineEntity;
    square: PolylineEntity;
    circle: CircleEntity;
    text: TextEntity;
    image: RasterImageEntity;
  };
}

describe("what a command is given", () => {
  test("only the selected shapes it accepts, under made-up refs, never ids, images or the origin", () => {
    const d = design(["lineA", "square", "image", "text"]);
    // The origin point, selected by hand: it must still never be given.
    d.doc.entities.find((e) => e.id === ORIGIN_ENTITY_ID)!.selected = true;
    const all = readSelection(d.doc, TEST_SELECTION.shapes.map((s) => s.type));
    expect(all.selection.shapes.map((s) => s.type)).toEqual(["line", "polyline", "text"]);
    expect(all.selection.shapes.map((s) => s.ref)).toEqual(["s0", "s1", "s2"]);
    // The image was selected and not given. The origin is not counted: it is nobody's shape.
    expect(all.skipped).toBe(1);
    const json = JSON.stringify(all.selection);
    for (const e of d.doc.entities) expect(json).not.toContain(e.id);
    // Unselected shapes: lineB at (50,40), the circle at (200,50) are nowhere in it.
    expect(json).not.toContain('"radius"');
    expect(all.selection.shapes[0]).toMatchObject({ a: { x: 0, y: 0 }, b: { x: 50, y: 0 }, readOnly: false });
    expect(all.selection.shapes[2]).toMatchObject({ text: "Hello", font: "font-a", size: 10 });

    // Perturb ONE thing: select one more shape; exactly that one is added.
    d.circle.selected = true;
    expect(readSelection(d.doc, ["line", "polyline", "circle", "text"]).selection.shapes).toHaveLength(4);
    // A command that accepts only polylines gets only the polyline.
    expect(readSelection(d.doc, ["polyline"]).selection.shapes.map((s) => s.type)).toEqual(["polyline"]);
  });

  test("a locked shape is given read-only; the same shape unlocked is editable", () => {
    const d = design(["lineA"]);
    expect(readSelection(d.doc, ["line"]).selection.shapes[0].readOnly).toBe(false);
    d.lineA.locked = true;
    expect(readSelection(d.doc, ["line"]).selection.shapes[0].readOnly).toBe(true);
  });

  test("a shape something else rebuilds is read-only: a part, a linked block, a pattern, a finger joint", () => {
    const fresh = () => design(["lineA", "lineB"]);
    const control = fresh();
    expect([control.lineA, control.lineB].map((e) => isReadOnlyForCommands(control.doc, e))).toEqual([false, false]);
    // A plain group stays editable: only a group something rebuilds is not.
    control.doc.groups.push({ id: "g", name: "G", entityIds: [control.lineA.id] });
    expect(isReadOnlyForCommands(control.doc, control.lineA)).toBe(false);

    const part = fresh();
    part.doc.groups.push({ id: "g", name: "G", entityIds: [part.lineA.id] });
    part.doc.features.push({ id: "f", generatorId: "gear", params: {}, groupId: "g" } as FeatureInstance);
    expect(isReadOnlyForCommands(part.doc, part.lineA)).toBe(true);
    expect(isReadOnlyForCommands(part.doc, part.lineB)).toBe(false);

    // Nested in a linked block, one level down.
    const linked = fresh();
    linked.doc.groups.push({ id: "outer", name: "O", entityIds: [], definitionId: "def1" });
    linked.doc.groups.push({ id: "inner", name: "I", entityIds: [linked.lineA.id], parentGroupId: "outer" });
    expect(isReadOnlyForCommands(linked.doc, linked.lineA)).toBe(true);

    const pattern = fresh();
    pattern.doc.patterns.push({ id: "p", kind: "linear", sourceIds: [pattern.lineB.id], instanceIds: [] } as unknown as PatternDef);
    expect(isReadOnlyForCommands(pattern.doc, pattern.lineB)).toBe(true);

    const joint = fresh();
    joint.doc.fingerJoints.push({ id: "j", a: { entityId: joint.lineA.id }, b: { entityId: "other" } } as never);
    expect(isReadOnlyForCommands(joint.doc, joint.lineA)).toBe(true);
  });

  test("the plugin's worker is new for every run: nothing it read survives into the next", async () => {
    const cmd = await install(
      cmdPlugin(`globalThis.runs = (globalThis.runs || 0) + 1; out.point({ x: globalThis.runs, y: 0 });`),
    );
    for (let i = 0; i < 2; i++) {
      const d = design(["lineA"]);
      const r = await runSelectionCommand(d.doc, cmd, {}, host());
      expect(r.ok).toBe(true);
      const pts = d.doc.entities.filter((e) => e.type === "point" && e.id !== ORIGIN_ENTITY_ID);
      expect(pts.map((p) => (p as unknown as { pos: { x: number } }).pos.x)).toEqual([1]);
    }
  });
});

describe("a run that is allowed", () => {
  test("an edit keeps the shape's id and toolpath, drops its parametrics, and is ONE undo step", async () => {
    const cmd = await install(
      cmdPlugin(`for (const s of sel.shapes) if (!s.readOnly) out.edit(s.ref, { b: { x: 60, y: 0 } });`, {
        extra: `accepts: ["line"],`,
      }),
    );
    const d = design(["lineA"]);
    const before = state(d.doc);
    const h = host();
    const r = await runSelectionCommand(d.doc, cmd, {}, h);
    expect(r).toMatchObject({ ok: true, outcome: { changed: 1, constraintsRemoved: 1, dimensionsRemoved: 1 } });
    const line = d.doc.entities.find((e) => e.id === d.lineA.id) as LineEntity;
    expect(line.b).toEqual({ x: 60, y: 0 });
    expect(line.selected).toBe(true);
    // lineB, which the constraint tied to it, did not move.
    expect((d.doc.entities.find((e) => e.id === d.lineB.id) as LineEntity).a).toEqual({ x: 50, y: 0 });
    expect(d.doc.constraints).toHaveLength(0);
    expect(d.doc.dimensions).toHaveLength(0);
    // ONE undo step, holding exactly the state from before.
    expect(h.pushed).toHaveLength(1);
    expect(JSON.stringify(h.pushed[0])).toBe(before);
    d.doc.restore(h.pushed[0]);
    expect(state(d.doc)).toBe(before);
  });

  test("a replaced shape's toolpath cuts its replacements, on its layer", async () => {
    const cmd = await install(
      cmdPlugin(
        `const s = sel.shapes[0]; out.replace(s.ref, (d) => { d.line(s.points[0], s.points[1]); d.line(s.points[1], s.points[2]); });`,
        { extra: `accepts: ["polyline"],` },
      ),
    );
    const d = design(["square"]);
    d.doc.layers.push({ id: "layer-cuts", name: "Cuts", color: "#10b981", visible: true, locked: false });
    d.doc.moveEntitiesToLayer([d.square], "layer-cuts");
    expect(d.square.layerId).toBe("layer-cuts");
    const r = await runSelectionCommand(d.doc, cmd, {}, host());
    expect(r).toMatchObject({ ok: true, outcome: { replaced: 1, added: 0 } });
    expect(d.doc.entities.find((e) => e.id === d.square.id)).toBeUndefined();
    const fresh = d.doc.entities.filter((e) => e.selected);
    expect(fresh.map((e) => e.type)).toEqual(["line", "line"]);
    expect(d.doc.operations[0].entityIds).toEqual(fresh.map((e) => e.id));
    for (const e of fresh) expect(e.layerId).toBe(d.square.layerId);
  });

  test("a polyline edited with the same number of points keeps its vertex ids; with another count it gets new ones", async () => {
    const cmd = await install(
      cmdPlugin(
        `const s = sel.shapes[0]; const pts = s.points.map((q) => ({ x: q.x + 1, y: q.y }));
         out.edit(s.ref, { points: p.drop ? pts.slice(1) : pts });`,
        { extra: `accepts: ["polyline"], params: [{ name: "drop", label: "Drop", default: 0, min: 0, max: 1, int: true }],` },
      ),
    );
    for (const drop of [0, 1]) {
      const d = design(["square"]);
      const ids = [...d.square.vertexIds];
      d.square.cornerRadii.set(ids[1], 3);
      await runSelectionCommand(d.doc, cmd, { drop }, host());
      const sq = d.doc.entities.find((e) => e.id === d.square.id) as PolylineEntity;
      if (drop) {
        expect(sq.points).toHaveLength(3);
        expect(sq.cornerRadii.size).toBe(0);
      } else {
        expect(sq.vertexIds).toEqual(ids);
        expect(sq.cornerRadii.get(ids[1])).toBe(3);
        expect(sq.points[0]).toEqual({ x: 101, y: 0 });
      }
    }
  });

  test("text is read and edited; a font not on a selected text is refused, the default needs none", async () => {
    const cmd = await install(
      cmdPlugin(
        `const t = sel.shapes[0];
         if (p.mode === 0) out.edit(t.ref, { text: t.text.toUpperCase(), size: t.size * 2 });
         if (p.mode === 1) out.text("New", { at: { x: 0, y: 0 }, size: 5, font: "font-of-my-choosing" });
         if (p.mode === 2) out.text("New", { at: { x: 0, y: 0 }, size: 5, font: t.font });`,
        { extra: `accepts: ["text"], params: [{ name: "mode", label: "Mode", default: 0, min: 0, max: 2, int: true }],` },
      ),
    );
    const d = design(["text"]);
    expect(await runSelectionCommand(d.doc, cmd, { mode: 0 }, host())).toMatchObject({ ok: true });
    const t = d.doc.entities.find((e) => e.id === d.text.id) as TextEntity;
    expect([t.text, t.sizeMM, t.fontId]).toEqual(["HELLO", 20, "font-a"]);

    const d2 = design(["text"]);
    const before = state(d2.doc);
    const bad = await runSelectionCommand(d2.doc, cmd, { mode: 1 }, host());
    expect(bad).toMatchObject({ ok: false });
    expect((bad as { message: string }).message).toMatch(/font of a selected text/);
    expect(state(d2.doc)).toBe(before);

    const d3 = design(["text"]);
    const r3 = await runSelectionCommand(d3.doc, cmd, { mode: 2 }, host());
    expect(r3, JSON.stringify(r3)).toMatchObject({ ok: true, outcome: { added: 1 } });
  });

  test("new shapes join the first selected shape's layer and plain group, and are the selection afterwards", async () => {
    const cmd = await install(cmdPlugin(`out.circle({ x: 5, y: 5 }, 2);`));
    const d = design(["lineA", "lineB"]);
    d.doc.groups.push({ id: "g1", name: "Pair", entityIds: [d.lineA.id, d.lineB.id] });
    await runSelectionCommand(d.doc, cmd, {}, host());
    const c = d.doc.entities.filter((e) => e.selected);
    expect(c.map((e) => e.type)).toEqual(["circle"]);
    expect(c[0].layerId).toBe(d.lineA.layerId);
    expect(d.doc.groups[0].entityIds).toContain(c[0].id);
  });
});

describe("a run that is refused changes nothing at all", () => {
  // Each case: a hostile log, against the same design, compared byte for byte.
  const cases: [string, string, RegExp][] = [
    ["a ref it was never given", `out.edit("s99", { a: { x: 1, y: 1 } });`, /not a shape this run was given/],
    ["an entity id instead of a ref", `out.remove(globalThis.anyId || "ent-1");`, /not a shape this run was given/],
    ["the same shape twice", `out.edit("s0", { a: { x: 1, y: 1 } }); out.remove("s0");`, /already changed/],
    ["a number that is not finite", `out.edit("s0", { a: { x: NaN, y: 1 } });`, /finite/],
    ["a field the type does not have", `out.edit("s0", { radius: 5 });`, /has no field "radius"/],
    ["a good edit, then a bad one", `out.edit("s0", { a: { x: 1, y: 1 } }); out.edit("s7", {});`, /not a shape/],
    ["the plugin's own error", `out.edit("s0", { a: { x: 1, y: 1 } }); throw new Error("Select two lines");`, /Select two lines/],
  ];
  for (const [what, body, why] of cases) {
    test(what, async () => {
      const cmd = await install(cmdPlugin(body, { hostile: true }));
      const d = design(["lineA"]);
      const before = state(d.doc);
      const h = host();
      const r = await runSelectionCommand(d.doc, cmd, {}, h);
      expect(r.ok).toBe(false);
      expect((r as { message: string }).message).toMatch(why);
      expect(state(d.doc)).toBe(before);
      expect(h.pushed).toHaveLength(0);
      expect(h.solves()).toBe(0);
    });
  }

  test("a log from a compromised sandbox, which skipped its own checks, is checked again by the app", async () => {
    const forged = (edits: unknown[]): PluginCommand => ({
      id: "plugin:forged/c",
      pluginId: "forged",
      pluginName: "Forged",
      version: "1",
      commandId: "c",
      name: "Forged",
      description: "d",
      accepts: ["line"],
      params: [],
      run: async () => ({ ok: true, edits: edits as never }),
    });
    const d = design(["lineA"]);
    // The control: a well-formed forged log is applied.
    expect(await runSelectionCommand(d.doc, forged([["edit", "s0", { a: { x: 2, y: 2 } }]]), {}, host())).toMatchObject({
      ok: true,
    });
    for (const edits of [
      [["remove", "s1"]],
      [["edit", "s0", { a: { x: Infinity, y: 0 } }]],
      [["draw", ["textToPath", "x"]]],
      // Calls a part may make but a command must not: each would reach past the
      // selection (a design variable, a new layer, a suggested toolpath).
      [["draw", ["variable", "w", "999"]]],
      [["draw", ["layer", "Pwned", "#ff0000", {}]]],
      [["draw", ["note", "x"]]],
      [["draw", ["key", "k"]]],
      [["edit", "s0", { a: { x: 1, y: 1 }, layerId: "elsewhere" }]],
      "not a log",
    ]) {
      const e = design(["lineA"]);
      const before = state(e.doc);
      const r = await runSelectionCommand(e.doc, forged(edits as unknown[]), {}, host());
      expect(r.ok, JSON.stringify(edits)).toBe(false);
      expect(state(e.doc)).toBe(before);
    }
  });

  test("a read-only shape cannot be changed; the same edit on it unlocked goes through (control)", async () => {
    const cmd = await install(cmdPlugin(`out.edit("s0", { a: { x: 1, y: 1 } });`, { hostile: true }));
    const d = design(["lineA"]);
    expect(await runSelectionCommand(d.doc, cmd, {}, host())).toMatchObject({ ok: true });
    const locked = design(["lineA"]);
    locked.lineA.locked = true;
    const before = state(locked.doc);
    const r = await runSelectionCommand(locked.doc, cmd, {}, host());
    expect(r).toMatchObject({ ok: false });
    expect((r as { message: string }).message).toMatch(/read-only/);
    expect(state(locked.doc)).toBe(before);
  });

  test("a loop forever is stopped, and nothing changes", async () => {
    const cmd = await install(cmdPlugin(`for (;;) {}`, { hostile: true }), 200);
    const d = design(["lineA"]);
    const before = state(d.doc);
    const r = await runSelectionCommand(d.doc, cmd, {}, host());
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.message).toMatch(/took longer than 0\.2 s/);
    // Stopped by RapidCAM, not declined by the command: the install check treats
    // a refusal as fine, so a loop forever must not read as one.
    const raw = await cmd.run(testSelectionFor(["line"]), {});
    expect(raw).toMatchObject({ ok: false });
    expect(raw.ok === false && raw.refused).toBeFalsy();
    expect(state(d.doc)).toBe(before);
  });

  test("a design changed while the command ran is not touched by its result", async () => {
    const cmd = await install(cmdPlugin(`out.edit("s0", { a: { x: 1, y: 1 } });`));
    const d = design(["lineA"]);
    const real = cmd.run;
    const slow: PluginCommand = {
      ...cmd,
      run: async (sel, p) => {
        const r = await real(sel, p);
        d.doc.add(new RectEntity({ x: 0, y: 0 }, { x: 1, y: 1 })); // the user kept drawing
        return r;
      },
    };
    const before = d.doc.entities.length;
    const r = await runSelectionCommand(d.doc, slow, {}, host());
    expect(r).toMatchObject({ ok: false });
    expect((d.doc.entities.find((e) => e.id === d.lineA.id) as LineEntity).a).toEqual({ x: 0, y: 0 });
    expect(d.doc.entities.length).toBe(before + 1);
  });

  test("a failure part-way through applying restores the document and pushes no undo step", async () => {
    const cmd = await install(cmdPlugin(`out.edit("s0", { a: { x: 1, y: 1 } }); out.remove("s1");`));
    const d = design(["lineA", "lineB"]);
    const before = state(d.doc);
    d.doc.batchRemove = () => {
      throw new Error("disk on fire");
    };
    const h = host();
    const r = await runSelectionCommand(d.doc, cmd, {}, h);
    expect(r).toMatchObject({ ok: false, message: "disk on fire" });
    expect(state(d.doc)).toBe(before);
    expect(h.pushed).toHaveLength(0);
  });
});

describe("installing a command plugin", () => {
  test("the API is 4, and a plugin with commands must ask for it", () => {
    expect(PLUGIN_API_VERSION).toBeGreaterThanOrEqual(4);
    const base = { id: "a.b", name: "N", version: "1", commands: [{ id: "c", name: "C", description: "d" }] };
    expect(() => checkManifest({ ...base, api: 3 })).toThrow(/needs api: 4/);
    expect(checkManifest({ ...base, api: 4 }).commands![0].accepts).toContain("text");
  });

  test("a command cannot ask for images, or for a type that does not exist", () => {
    const m = (accepts: unknown) => ({
      id: "a.b", name: "N", version: "1", api: 4,
      commands: [{ id: "c", name: "C", description: "d", accepts }],
    });
    // The control: an accepted list is kept, in canonical order.
    expect(checkManifest(m(["text", "line"])).commands![0].accepts).toEqual(["line", "text"]);
    expect(() => checkManifest(m(["image"]))).toThrow(/accepts has "image"/);
    expect(() => checkManifest(m(["line", "group"]))).toThrow(/accepts has "group"/);
    expect(() => checkManifest(m([]))).toThrow(/non-empty/);
    expect(checkManifest(m(undefined)).commands![0].accepts).not.toContain("image");
  });

  test("a command that breaks a rule on the test selection is refused; one that declines it installs", async () => {
    await expect(manager().install(cmdPlugin(`out.remove("s10");`))).rejects.toThrow(PluginInstallError);
    await expect(manager().install(cmdPlugin(`out.remove("s10");`))).rejects.toThrow(/read-only/);
    await expect(manager().install(cmdPlugin(`throw new Error("Select two lines");`))).resolves.toBeTruthy();
  });

  test("uninstalling removes its commands", async () => {
    const m = manager();
    await m.install(cmdPlugin(`out.point({ x: 0, y: 0 });`));
    expect(pluginCommands().map((c) => c.id)).toContain("plugin:test.cmd/c");
    await m.uninstall("test.cmd");
    expect(pluginCommands().map((c) => c.id)).not.toContain("plugin:test.cmd/c");
  });

  test("the test selection gives every readable type, and one read-only shape", () => {
    expect(new Set(TEST_SELECTION.shapes.map((s) => s.type)).size).toBe(10);
    expect(TEST_SELECTION.shapes.filter((s) => s.readOnly)).toHaveLength(1);
    expect(() => normalizeEdits([["remove", "s10"]], TEST_SELECTION)).toThrow(/read-only/);
  });
});

describe("the example plugin, Shape tools", () => {
  test("Simplify polylines removes the points within its tolerance, and keeps the corners", async () => {
    const m = manager();
    await m.install(SHAPE_TOOLS);
    const cmd = findPluginCommand("plugin:rapidcam.shape-tools/simplify")!;
    const doc = new CADDocument({ width: 300, height: 200 });
    const pts = [];
    for (let i = 0; i <= 100; i++) pts.push({ x: i, y: i % 2 === 0 ? 0 : 0.01 });
    pts.push({ x: 100, y: 50 });
    const pl = doc.add(new PolylineEntity(pts, false));
    pl.selected = true;
    const r = await runSelectionCommand(doc, cmd, { tolerance: 0.05 }, host());
    expect(r).toMatchObject({ ok: true, outcome: { changed: 1 } });
    expect((doc.entities.find((e) => e.id === pl.id) as PolylineEntity).points).toEqual([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 50 },
    ]);
  });

  test("Bolt circle puts its holes evenly round a selected circle's centre", async () => {
    const m = manager();
    await m.install(SHAPE_TOOLS);
    const cmd = findPluginCommand("plugin:rapidcam.shape-tools/bolt-circle")!;
    const doc = new CADDocument({ width: 300, height: 200 });
    const c = doc.add(new CircleEntity({ x: 100, y: 100 }, 40));
    c.selected = true;
    const r = await runSelectionCommand(doc, cmd, { count: 6, pitch: 60, hole: 5 }, host());
    expect(r).toMatchObject({ ok: true, outcome: { added: 6 } });
    const holes = doc.entities.filter((e) => e.selected) as CircleEntity[];
    for (const h of holes) {
      expect(Math.hypot(h.center.x - 100, h.center.y - 100)).toBeCloseTo(30, 9);
      expect(h.radius).toBeCloseTo(2.5, 9);
    }
    expect(doc.entities.find((e) => e.id === c.id)).toBeDefined();
  });
});

describe("the log crosses the sandbox and is checked again", () => {
  test("a log the sandbox accepted passes the app's check unchanged: every kind of edit", () => {
    const out = makeCommandOutput(TEST_SELECTION);
    const o = out.api as Record<string, (...a: unknown[]) => void>;
    o.line({ x: 0, y: 0 }, { x: 1, y: 1 });
    o.polygon({ sides: 6, center: { x: 0, y: 0 }, radius: 5 });
    o.text("Hi", { at: { x: 1, y: 2 }, size: 4, font: "test-font", align: "center", lineSpacing: 1.5 });
    o.edit("s9", { text: "Bye", angle: 15 });
    o.edit("s5", { points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], closed: true });
    o.replace("s0", (d: Record<string, (...a: unknown[]) => void>) => d.arc({ x: 0, y: 0 }, 3, 0, 90));
    o.remove("s2");
    const once = normalizeEdits(structuredClone(out.log), TEST_SELECTION);
    expect(once).toEqual(out.log);
    expect(normalizeEdits(structuredClone(once), TEST_SELECTION)).toEqual(once);
  });
});

describe("the CLI / MCP plugin check", () => {
  test("runs each command on the test selection, and with a design, on every shape in it", async () => {
    const doc = new CADDocument({ width: 300, height: 200 });
    doc.add(new CircleEntity({ x: 100, y: 100 }, 40));
    doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 }));
    const rcam = JSON.stringify(serializeDoc(doc, "d"));
    const r = await checkPluginSource(SHAPE_TOOLS, { rcam });
    if (!r.ok) throw new Error(r.error);
    const bolt = r.commands.find((c) => c.id === "bolt-circle")!;
    expect(bolt.testSelection).toEqual({ edits: { draw: 6 } });
    expect(bolt.design).toMatchObject({ outcome: { added: 6 }, skipped: 1 });
    const simplify = r.commands.find((c) => c.id === "simplify")!;
    expect(simplify.testSelection).toMatchObject({ refused: expect.stringMatching(/nothing was simplified/) });
    // No polyline in the design: refused, before the plugin is even started.
    expect(simplify.design).toMatchObject({ error: expect.any(String) });
  });
});

describe("the guide", () => {
  test("its example command installs and does what the guide says", async () => {
    const guide = readFileSync("docs/plugins.md", "utf8");
    const section = guide.slice(guide.indexOf("## Selection commands"));
    const code = /```js\n([\s\S]*?)```/.exec(section)![1];
    const m = manager();
    await m.install(code);
    const cmd = findPluginCommand("plugin:yourname.nudge/nudge-right")!;
    const d = design(["lineA"]);
    const r = await runSelectionCommand(d.doc, cmd, { by: 5 }, host());
    expect(r).toMatchObject({ ok: true, outcome: { changed: 1 } });
    const line = d.doc.entities.find((e) => e.id === d.lineA.id) as LineEntity;
    expect([line.a, line.b]).toEqual([
      { x: 5, y: 0 },
      { x: 55, y: 0 },
    ]);
  });
});
