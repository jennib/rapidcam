// @vitest-environment happy-dom
import { beforeEach, describe, expect, test, vi } from "vitest";
import { addPreset, loadPresets } from "../src/cam/laserPresets";
import { registerPluginController, unregisterPluginController } from "../src/cam/postprocessors/controllers";
import { addTool, loadLibrary, removeTool } from "../src/cam/toolLibrary";
import type { ToolDef } from "../src/cam/types";
import {
  getBed,
  getCustomGcode,
  getHasToolChanger,
  getMotion,
  getPostFor,
  getRuidaHomingCorner,
  getSerialProbeThickness,
  isPostAssumed,
  POST_CHANGE_EVENT,
  setBed,
  setCustomGcode,
  setHasToolChanger,
  setMotion,
  setPostFor,
  setRuidaHomingCorner,
  setRuidaMagicByte,
  setSerialProbeThickness,
} from "../src/core/prefs";
import { StorageKeys } from "../src/core/storageKeys";
import {
  applySetup,
  changedSettings,
  NOT_IN_SETUP,
  parseSetup,
  SETUP_ITEMS,
  SETUP_SECTIONS,
  type SetupKey,
  type SetupSection,
  sectionState,
  serializeSetup,
} from "../src/io/setupFile";
import { listBlocks, saveBlock } from "../src/model/blockLibrary";
import type { EntitySnapshot } from "../src/model/document";

/**
 * The setup file: what is saved in one copy of RapidCAM is what the other one
 * has after loading it, and nothing a file says is stored unchecked.
 */

const ALL = new Set<SetupSection>(SETUP_SECTIONS);
const save = () => serializeSetup({ app: "9.9.9", savedAt: new Date("2026-12-24T12:00:00Z"), plugins: [] });

const bit = (over: Partial<ToolDef> = {}): ToolDef => ({
  id: "mine",
  name: "My compression bit",
  toolType: "end-mill",
  diameter: 6.35,
  feedrate: 2540,
  plungeRate: 800,
  spindleSpeed: 18000,
  safeZ: 5,
  number: 42,
  unit: "in",
  ...over,
});

const line: EntitySnapshot = { type: "line", id: "l1", a: { x: 0, y: 0 }, b: { x: 10, y: 5 } } as EntitySnapshot;

/** The file with one setting's value swapped, as a hand edit or an older version would leave it. */
function edited(change: (settings: Record<string, unknown>, file: Record<string, unknown>) => void): string {
  const file = JSON.parse(save());
  change(file.settings, file);
  return JSON.stringify(file);
}

/** Everything the setup file is responsible for, as stored. */
const stored = () =>
  Object.fromEntries((Object.keys(SETUP_ITEMS) as SetupKey[]).map((k) => [k, localStorage.getItem(StorageKeys[k])]));

/** A setup with something in every section. */
function fill(): void {
  addTool(bit());
  removeTool(loadLibrary().find((t) => t.id !== "mine")!.id);
  setPostFor("mill", "linuxcnc");
  setPostFor("laser", "marlin");
  setHasToolChanger(false);
  setBed({ width: 1220.5, height: 2440 });
  setMotion({ rapidXY: 3000, rapidZ: 1000, accel: 400 });
  setCustomGcode({ start: "G54\nG0 Z10", end: "G0 X0 Y0" });
  setRuidaHomingCorner("bottom-left");
  setRuidaMagicByte(0x11);
  setSerialProbeThickness(12.7);
  addPreset({ id: "p", name: "3mm ply", kind: "cut", feedrate: 300, laserPower: 80, laserPasses: 1 });
  localStorage.setItem(StorageKeys.laserKerf, "0.15");
  saveBlock("Handle", [line]);
  localStorage.setItem(
    StorageKeys.defaultProjectSettings,
    JSON.stringify({ width: 600, height: 400, stockThickness: 18, displayUnit: "in", machineKind: "mill" }),
  );
  localStorage.setItem(StorageKeys.lastMachineKind, "laser");
}

beforeEach(() => {
  localStorage.clear();
});

describe("save here, load there", () => {
  test("the other copy ends up with the same setup, setting for setting", () => {
    fill();
    const text = save();
    const from = stored();
    localStorage.clear();
    loadLibrary();
    expect(stored(), "control: the other copy starts different").not.toEqual(from);

    const setup = parseSetup(text);
    expect(setup.refused).toEqual([]);
    expect(Object.values(setup.dropped).flat()).toEqual([]);
    applySetup(setup, ALL);
    expect(stored()).toEqual(from);

    // And through the readers the app uses, not only as text.
    expect(loadLibrary().find((t) => t.id === "mine")).toEqual(bit());
    expect(getPostFor("mill")).toBe("linuxcnc");
    expect(getHasToolChanger()).toBe(false);
    expect(getBed()).toEqual({ width: 1220.5, height: 2440 });
    expect(getMotion()).toEqual({ rapidXY: 3000, rapidZ: 1000, accel: 400 });
    expect(getCustomGcode()).toEqual({ start: "G54\nG0 Z10", end: "G0 X0 Y0" });
    expect(getRuidaHomingCorner()).toBe("bottom-left");
    expect(getSerialProbeThickness()).toBe(12.7);
    expect(loadPresets()).toHaveLength(1);
    expect(listBlocks().map((b) => b.name)).toEqual(["Handle"]);
  });

  test("a built-in tool deleted there stays deleted here", () => {
    const gone = loadLibrary()[0].id;
    removeTool(gone);
    const text = save();
    localStorage.clear();
    expect(loadLibrary().some((t) => t.id === gone)).toBe(true);
    applySetup(parseSetup(text), ALL);
    expect(loadLibrary().some((t) => t.id === gone)).toBe(false);
  });

  test("a setting not set there is cleared here", () => {
    setPostFor("mill", "grbl");
    const text = save();
    setBed({ width: 300, height: 300 });
    setCustomGcode({ start: "M8", end: "" });
    applySetup(parseSetup(text), ALL);
    expect(getBed()).toBeNull();
    expect(getCustomGcode().start).toBe("");
  });

  test("a setting the file does not mention keeps what it has here", () => {
    setPostFor("mill", "grbl");
    const text = edited((s) => {
      delete s.machineBed;
    });
    setBed({ width: 300, height: 300 });
    applySetup(parseSetup(text), ALL);
    expect(getBed()).toEqual({ width: 300, height: 300 });
  });

  test("an update the file's library never had runs on it after loading", () => {
    loadLibrary();
    const text = edited((s) => {
      delete s.toolLibraryNumbersBackfilled;
      for (const t of s.toolLibrary as ToolDef[]) delete t.number;
    });
    expect(localStorage.getItem(StorageKeys.toolLibraryNumbersBackfilled)).toBe("1");
    applySetup(parseSetup(text), ALL);
    expect(loadLibrary().some((t) => typeof t.number === "number")).toBe(true);
  });

  test("only the ticked sections change", () => {
    fill();
    const text = save();
    localStorage.clear();
    loadLibrary();
    const before = stored();
    applySetup(parseSetup(text), new Set<SetupSection>(["laser"]));
    const after = stored();
    for (const key of Object.keys(SETUP_ITEMS) as SetupKey[]) {
      if (SETUP_ITEMS[key].section === "laser") expect(after[key], key).not.toBe(before[key]);
      else expect(after[key], key).toBe(before[key]);
    }
  });

  test("the top bar is told, so it names the new controller", () => {
    setPostFor("mill", "smoothie");
    const text = save();
    setPostFor("mill", "grbl");
    const heard = vi.fn(() => getPostFor("mill"));
    window.addEventListener(POST_CHANGE_EVENT, heard);
    applySetup(parseSetup(text), ALL);
    window.removeEventListener(POST_CHANGE_EVENT, heard);
    expect(heard).toHaveReturnedWith("smoothie");
  });
});

describe("undo, and a load that cannot be stored", () => {
  test("undo puts back exactly what was there", () => {
    fill();
    const text = save();
    localStorage.clear();
    addTool(bit({ id: "other", name: "Other" }));
    setPostFor("mill", "smoothie");
    const before = stored();
    const undo = applySetup(parseSetup(text), ALL);
    expect(stored()).not.toEqual(before);
    undo();
    expect(stored()).toEqual(before);
  });

  test("storage that fills up part way leaves everything as it was", () => {
    fill();
    const text = save();
    localStorage.clear();
    addTool(bit({ id: "other", name: "Other" }));
    setPostFor("mill", "smoothie");
    const before = stored();
    const setup = parseSetup(text);

    const real = localStorage;
    let writes = 0;
    let refusing = true;
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => real.getItem(k),
      removeItem: (k: string) => real.removeItem(k),
      setItem: (k: string, v: string) => {
        if (refusing && ++writes === 6) {
          refusing = false;
          throw new Error("full");
        }
        real.setItem(k, v);
      },
    });
    expect(() => applySetup(setup, ALL)).toThrow("full");
    vi.unstubAllGlobals();
    expect(writes, "control: some writes got through first").toBe(6);
    expect(stored()).toEqual(before);
  });
});

describe("a file is not trusted", () => {
  test("a damaged tool is left out and named; the rest load", () => {
    addTool(bit());
    const bad: [string, unknown][] = [
      ["no feed", { ...bit(), id: "b1", name: "no feed", feedrate: null }],
      ["zero size", { ...bit(), id: "b2", name: "zero size", diameter: 0 }],
      ["text speed", { ...bit(), id: "b3", name: "text speed", spindleSpeed: "18000" }],
      ["odd type", { ...bit(), id: "b4", name: "odd type", toolType: "chainsaw" }],
      ["lost angle", { ...bit(), id: "b5", name: "lost angle", toolType: "v-bit", vAngle: null }],
      ["odd unit", { ...bit(), id: "b6", name: "odd unit", unit: "cm" }],
      ["twice", { ...bit(), name: "twice" }],
    ];
    const setup = parseSetup(
      edited((s) => {
        (s.toolLibrary as unknown[]).push(...bad.map(([, t]) => t), 7);
      }),
    );
    expect(setup.dropped.tools).toEqual([...bad.map(([n]) => n), expect.stringMatching(/^#\d+$/)]);
    applySetup(setup, ALL);
    expect(loadLibrary().filter((t) => t.name === "My compression bit")).toEqual([bit()]);
    for (const [name] of bad) expect(loadLibrary().some((t) => t.name === name), name).toBe(false);
  });

  test("a block that cannot be drawn is left out and named", () => {
    saveBlock("Good", [line]);
    const setup = parseSetup(
      edited((s) => {
        const blocks = s.blockLibrary as Record<string, unknown>[];
        blocks.push({ ...blocks[0], id: "x1", name: "no end", entities: [{ type: "line", id: "l", a: { x: 0, y: 0 } }] });
        blocks.push({ ...blocks[0], id: "x2", name: "no shapes", entities: "none" });
        blocks.push({ ...blocks[0], id: "x3", name: "bad inside", definitions: [{ id: "d", entities: [null] }] });
      }),
    );
    expect(setup.dropped.blocks).toEqual(["no end", "no shapes", "bad inside"]);
    applySetup(setup, ALL);
    expect(listBlocks().map((b) => b.name)).toEqual(["Good"]);
  });

  /** One bad value per setting. Typed, so a setting added to the file needs one too. */
  const BAD: Record<Exclude<SetupKey, "toolLibrary" | "laserPresets" | "blockLibrary">, unknown[]> = {
    toolLibraryRemovedBuiltins: [[1, 2], "x"],
    toolLibraryNumbersBackfilled: ["yes", 1],
    toolLibraryInchFeedsRounded: ["yes"],
    toolLibraryFlutesBackfilled: ["yes"],
    postMill: ["mach9", 3, "ruida"],
    postLaser: ["grbl", "plugin:x/y"],
    hasToolChanger: ["true", 1, true],
    pauseManualToolChange: ["no"],
    machineHasCoolant: ["2"],
    machinePreset: ["my-own", 4],
    machineBed: ["0x500", "500x0", "ax5", "500", "500x-5", [500, 500]],
    machineMotion: [{ rapidXY: "fast" }, { rapidXY: 3000, accel: null }, {}, [3000]],
    machineClampCeiling: ["-5", "0", "9999", "Infinity", "high", 20],
    machineDefaultOrigin: ["left-front", "middle-front-top", { x: "left" }],
    rotaryAxisWord: ["C", "a"],
    rotaryArcTolerance: ["0", "50"],
    machineTufting: ["x", [1]],
    ruidaHomingCorner: ["middle"],
    ruidaMagicByte: ["1ff", "zz", 88],
    gcodeCustomStart: [["G0 Z-50"], "x".repeat(20_001)],
    gcodeCustomEnd: [5],
    gcodeEmbedThumbnails: ["on"],
    drawingCheck: ["on"],
    serialBaudRate: ["fast", "0"],
    serialProbeThickness: ["-15", "1500", "0x0f"],
    serialProbeFeed: ["0"],
    serialProbeMaxDistance: ["0"],
    laserKerf: ["-0.1", "50"],
    defaultProjectSettings: [[], "x", { width: -5 }],
    lastMachineKind: ["lathe"],
  };
  test.each(Object.entries(BAD))("%s: a wrong value is refused and what is here stays", (key, values) => {
    const k = key as SetupKey;
    fill();
    const here = stored()[k];
    for (const v of values) {
      const setup = parseSetup(edited((s) => {
          s[k] = v;
        }));
      expect(setup.refused, JSON.stringify(v).slice(0, 40)).toEqual([k]);
      applySetup(setup, ALL);
      expect(localStorage.getItem(StorageKeys[k])).toBe(here);
    }
  });

  test("new project defaults keep the good fields and lose the rest", () => {
    const setup = parseSetup(
      edited((s) => {
        s.defaultProjectSettings = { width: 600, height: "tall", machineKind: "mill", name: "x", rotary: { diameter: 0 } };
      }),
    );
    expect(JSON.parse(setup.values.get("defaultProjectSettings")!)).toEqual({ width: 600, machineKind: "mill" });
  });

  test("anything that is not a setup file, or is from a newer version, is refused whole", () => {
    for (const text of ["", "{", "[]", "null", '{"format":"rcam","version":1,"settings":{}}', '{"entities":[]}']) {
      expect(() => parseSetup(text), text).toThrow("notSetup");
    }
    expect(() => parseSetup(edited((_s, f) => {
        f.version = 2;
      }))).toThrow("newer");
    expect(() => parseSetup(`\uFEFF${save()}`), "control: a good one, with a byte-order mark").not.toThrow();
  });
});

describe("a controller that comes from a plugin", () => {
  const id = "plugin:mach/mach3";
  const withPlugin = () => edited((s) => {
    s.postMill = id;
  });

  test("not installed here: unset, so the next export asks", () => {
    setPostFor("mill", "smoothie");
    const setup = parseSetup(withPlugin());
    expect(setup.missingPost).toBe(id);
    applySetup(setup, ALL);
    expect(isPostAssumed("mill")).toBe(true);
  });

  test("installed here: used", () => {
    registerPluginController({
      id,
      label: "Mach3",
      shortName: "Mach3",
      pluginId: "mach",
      postId: "mach3",
      version: "1.0.0",
      dialect: {} as never,
      hasHooks: false,
    });
    try {
      const setup = parseSetup(withPlugin());
      expect(setup.missingPost).toBeNull();
      applySetup(setup, ALL);
      expect(getPostFor("mill")).toBe(id);
    } finally {
      unregisterPluginController(id);
    }
  });
});

describe("what loading would change", () => {
  test("a section the file has nothing for cannot be ticked, so it cannot wipe one here", () => {
    const text = save();
    addPreset({ id: "p", name: "3mm ply", kind: "cut", feedrate: 300, laserPower: 80, laserPasses: 1 });
    saveBlock("Handle", [line]);
    const setup = parseSetup(text);
    expect(sectionState(setup, "laser")).toBe("empty");
    expect(sectionState(setup, "blocks")).toBe("empty");
  });

  test("the setup loaded back where it was saved is the same everywhere", () => {
    fill();
    const setup = parseSetup(save());
    for (const s of SETUP_SECTIONS) expect(sectionState(setup, s), s).toBe("same");
  });

  test("machine changes are listed by setting", () => {
    fill();
    const setup = parseSetup(save());
    setPostFor("mill", "grbl");
    setBed(null);
    expect(sectionState(setup, "machine")).toBe("changes");
    expect(changedSettings(setup, "machine")).toEqual(["postMill", "machineBed"]);
  });
});

describe("what stays out", () => {
  test("no sign-in, consent, sender or design is in the file", () => {
    const secret = "SHOULD-NOT-LEAVE";
    for (const key of Object.keys(NOT_IN_SETUP) as (keyof typeof NOT_IN_SETUP)[]) {
      localStorage.setItem(StorageKeys[key], secret);
    }
    localStorage.setItem(StorageKeys.gcodeCustomStart, "CONTROL");
    const text = save();
    expect(text).toContain("CONTROL");
    expect(text).not.toContain(secret);
  });

  test("a file that carries one anyway does not get it stored", () => {
    const setup = parseSetup(
      edited((s) => {
        s.ncsenderUrl = "http://example.invalid";
        s.hubAuth = "x";
        s.disclaimerAccepted = "x";
      }),
    );
    applySetup(setup, ALL);
    for (const key of Object.keys(NOT_IN_SETUP) as (keyof typeof NOT_IN_SETUP)[]) {
      expect(localStorage.getItem(StorageKeys[key]), key).toBeNull();
    }
  });
});
