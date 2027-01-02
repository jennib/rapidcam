/**
 * The setup file (`.rcamsetup`): a person's tools, machine settings, laser
 * presets, saved blocks and new-project defaults in one file. It is the backup
 * of a tool library, and how a setup gets from the browser to the desktop app
 * and back, since each keeps its own storage.
 *
 * A design is not in it (that is a `.rcam`), and neither is anything that
 * belongs to one computer or one person's account: see {@link NOT_IN_SETUP}.
 *
 * Nothing read from a file is trusted. Every value passes its check in
 * {@link SETUP_ITEMS} before it can be stored, a value that fails is left out
 * and reported, and loading either stores all of what was ticked or none of it.
 * Driven by test/setupFile.test.ts.
 */

import { isPreset } from "../cam/laserPresets";
import { laserPostOptions } from "../cam/laserposts";
import { machinePreset } from "../cam/machinePresets";
import { isMaterialId } from "../cam/materials";
import { findPluginController, isPluginPost, MILL_CONTROLLERS } from "../cam/postprocessors/controllers";
import { loadLibrary } from "../cam/toolLibrary";
import type { ToolType } from "../cam/types";
import { POST_CHANGE_EVENT } from "../core/prefs";
import { StorageKeys } from "../core/storageKeys";
import { type EntitySnapshot, entityFromSnapshot, MACHINE_KINDS } from "../model/document";

export const SETUP_EXTENSION = ".rcamsetup";
const FORMAT = "rapidcam-setup";
const VERSION = 1;

export type SetupSection = "tools" | "machine" | "laser" | "blocks" | "defaults";
export const SETUP_SECTIONS: readonly SetupSection[] = ["tools", "machine", "laser", "blocks", "defaults"];

type KeyName = keyof typeof StorageKeys;

/** Told the name of each list entry a check left out, for the dialog. */
type Dropped = (name: string) => void;

interface SetupItem {
  section: SetupSection;
  /** Stored as JSON text, and written into the file as JSON. Otherwise a plain string. */
  json?: true;
  /** The value to store, or `undefined` to refuse it. Gets the parsed JSON, or the string. */
  check: (v: unknown, dropped: Dropped) => unknown;
  /**
   * A "this one-time update has run" mark. A file without it holds a library the
   * update never saw, so the mark here must go too, or the update never runs on it.
   */
  updateMark?: true;
}

// ---- checks ------------------------------------------------------------------

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const positive = (v: unknown): v is number => finite(v) && v > 0;

const oneOf =
  (...allowed: readonly string[]) =>
  (v: unknown): unknown =>
    typeof v === "string" && allowed.includes(v) ? v : undefined;
const matches =
  (re: RegExp) =>
  (v: unknown): unknown =>
    typeof v === "string" && re.test(v) ? v : undefined;
/** A number stored as text: a plain positive one, no larger than `max`. */
const positiveText =
  (max: number) =>
  (v: unknown): unknown =>
    typeof v === "string" && /^\d+(\.\d+)?(e-\d+)?$/.test(v) && Number(v) > 0 && Number(v) <= max ? v : undefined;
const flag = oneOf("0", "1");
/** Start and end G-code. The dialog shows it, so it has to be a size a person can read. */
const gcodeText = (v: unknown): unknown => (typeof v === "string" && v.length <= 20_000 ? v : undefined);

/** Machine travel, "WxH" in mm. */
function bedText(v: unknown): unknown {
  const m = typeof v === "string" ? /^(\d{1,6}(?:\.\d+)?)x(\d{1,6}(?:\.\d+)?)$/.exec(v) : null;
  return m && Number(m[1]) > 0 && Number(m[2]) > 0 ? v : undefined;
}

const TOOL_TYPES: readonly ToolType[] = [
  "end-mill",
  "ball-nose",
  "v-bit",
  "drill",
  "tapered-ball-nose",
  "thread-mill",
];
const TOOL_OPTIONAL_NUMBERS = [
  "number",
  "vAngle",
  "tipDiameter",
  "tipAngle",
  "tipFlat",
  "neckDiameter",
  "reach",
  "stepdown",
  "flutes",
] as const;

/**
 * Whether a tool can be cut with as it stands. One damaged number refuses the
 * whole tool rather than being filled in: a guessed feed or angle under a
 * familiar name is a tool the person has no reason to check.
 */
function isUsableTool(v: unknown): boolean {
  return (
    isObject(v) &&
    typeof v.id === "string" &&
    v.id !== "" &&
    typeof v.name === "string" &&
    (TOOL_TYPES as readonly unknown[]).includes(v.toolType) &&
    positive(v.diameter) &&
    positive(v.feedrate) &&
    positive(v.plungeRate) &&
    finite(v.spindleSpeed) &&
    v.spindleSpeed >= 0 &&
    positive(v.safeZ) &&
    (v.unit === undefined || v.unit === "mm" || v.unit === "in") &&
    TOOL_OPTIONAL_NUMBERS.every((f) => v[f] === undefined || (finite(v[f]) && (v[f] as number) >= 0))
  );
}

/** Whether a saved block can be drawn: every shape in it can be made, at real coordinates. */
function isUsableBlock(v: unknown): boolean {
  if (!isObject(v) || typeof v.id !== "string" || typeof v.name !== "string" || !Array.isArray(v.entities)) {
    return false;
  }
  if (v.children !== undefined && !Array.isArray(v.children)) return false;
  if (v.definitions !== undefined && !Array.isArray(v.definitions)) return false;
  const inner = (v.definitions ?? []) as unknown[];
  if (!inner.every((d) => isObject(d) && typeof d.id === "string" && Array.isArray(d.entities))) return false;
  const shapes = [...v.entities, ...inner.flatMap((d) => (d as { entities: unknown[] }).entities)];
  try {
    return shapes.every((s) => {
      const b = entityFromSnapshot(s as EntitySnapshot)?.bounds();
      return b !== undefined && [b.min.x, b.min.y, b.max.x, b.max.y].every(Number.isFinite);
    });
  } catch {
    return false;
  }
}

/** The usable entries of a list, each id once; the rest are reported by name. */
function listOf(usable: (v: unknown) => boolean) {
  return (v: unknown, dropped: Dropped): unknown => {
    if (!Array.isArray(v)) return undefined;
    const seen = new Set<unknown>();
    return v.filter((e, i) => {
      if (usable(e) && !seen.has(e.id)) {
        seen.add(e.id);
        return true;
      }
      dropped(isObject(e) && typeof e.name === "string" && e.name ? e.name.slice(0, 80) : `#${i + 1}`);
      return false;
    });
  };
}

/** New Project's "Save as default": the fields that make sense, and no others. */
function checkDefaults(v: unknown): unknown {
  if (!isObject(v)) return undefined;
  const out: Record<string, unknown> = {};
  for (const f of ["width", "height", "stockThickness"]) if (positive(v[f])) out[f] = v[f];
  if (v.displayUnit === "mm" || v.displayUnit === "in") out.displayUnit = v.displayUnit;
  if (MACHINE_KINDS.some(([k]) => k === v.machineKind)) out.machineKind = v.machineKind;
  if (isMaterialId(v.material)) out.material = v.material;
  // Only ever read as an old zero, by getDefaultOrigin in core/prefs.ts, which checks it.
  if (isObject(v.origin)) out.origin = v.origin;
  const r = v.rotary;
  if (
    isObject(r) &&
    positive(r.diameter) &&
    (r.axisWord === "A" || r.axisWord === "B") &&
    (r.wrapAxis === "x" || r.wrapAxis === "y")
  ) {
    out.rotary = {
      axisWord: r.axisWord,
      diameter: r.diameter,
      wrapAxis: r.wrapAxis,
      ...(positive(r.arcTolerance) ? { arcTolerance: r.arcTolerance } : {}),
      ...(r.zero === "surface" || r.zero === "center" ? { zero: r.zero } : {}),
    };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** A machine's rapid speeds: every one a real number, or the lot is refused. */
function checkMotion(v: unknown): unknown {
  if (!isObject(v)) return undefined;
  const known = Object.entries(v).filter(([k]) => ["rapidXY", "rapidZ", "accel"].includes(k));
  return known.length > 0 && known.every(([, n]) => positive(n)) ? Object.fromEntries(known) : undefined;
}

const strings = (v: unknown): unknown =>
  Array.isArray(v) && v.every((s) => typeof s === "string") ? v : undefined;

// ---- what is in the file -----------------------------------------------------

/** Every setting the file carries. */
export const SETUP_ITEMS = {
  toolLibrary: { section: "tools", json: true, check: listOf(isUsableTool) },
  toolLibraryRemovedBuiltins: { section: "tools", json: true, check: strings },
  toolLibraryNumbersBackfilled: { section: "tools", check: oneOf("1"), updateMark: true },
  toolLibraryInchFeedsRounded: { section: "tools", check: oneOf("1"), updateMark: true },
  toolLibraryFlutesBackfilled: { section: "tools", check: oneOf("1"), updateMark: true },

  postMill: {
    section: "machine",
    check: (v: unknown) =>
      typeof v === "string" && (MILL_CONTROLLERS.some((c) => c.id === v) || findPluginController(v)) ? v : undefined,
  },
  postLaser: {
    section: "machine",
    check: (v: unknown) => (laserPostOptions().some(([id]) => id === v) ? v : undefined),
  },
  hasToolChanger: { section: "machine", check: flag },
  pauseManualToolChange: { section: "machine", check: flag },
  machineHasCoolant: { section: "machine", check: flag },
  machinePreset: {
    section: "machine",
    check: (v: unknown) => (typeof v === "string" ? machinePreset(v)?.id : undefined),
  },
  machineBed: { section: "machine", check: bedText },
  machineMotion: { section: "machine", json: true, check: checkMotion },
  machineClampCeiling: { section: "machine", check: positiveText(2000) },
  machineDefaultOrigin: {
    section: "machine",
    check: matches(/^(left|center|right)-(front|center|back)-(top|bed)$/),
  },
  rotaryAxisWord: { section: "machine", check: oneOf("A", "B") },
  rotaryArcTolerance: { section: "machine", check: positiveText(10) },
  // Every reader runs it through sanitizeTuftMachine.
  machineTufting: { section: "machine", json: true, check: (v: unknown) => (isObject(v) ? v : undefined) },
  ruidaHomingCorner: { section: "machine", check: oneOf("top-right", "top-left", "bottom-left") },
  ruidaMagicByte: { section: "machine", check: matches(/^[0-9a-f]{1,2}$/i) },
  gcodeCustomStart: { section: "machine", check: gcodeText },
  gcodeCustomEnd: { section: "machine", check: gcodeText },
  gcodeEmbedThumbnails: { section: "machine", check: flag },
  drawingCheck: { section: "machine", check: flag },
  serialBaudRate: { section: "machine", check: positiveText(10_000_000) },
  serialProbeThickness: { section: "machine", check: positiveText(200) },
  serialProbeFeed: { section: "machine", check: positiveText(10_000) },
  serialProbeMaxDistance: { section: "machine", check: positiveText(1000) },

  laserPresets: { section: "laser", json: true, check: listOf(isPreset) },
  laserKerf: { section: "laser", check: positiveText(10) },

  blockLibrary: { section: "blocks", json: true, check: listOf(isUsableBlock) },

  defaultProjectSettings: { section: "defaults", json: true, check: checkDefaults },
  lastMachineKind: { section: "defaults", check: oneOf(...MACHINE_KINDS.map(([k]) => k)) },
} as const satisfies Partial<Record<KeyName, SetupItem>>;

export type SetupKey = keyof typeof SETUP_ITEMS;

/**
 * Every other stored key, and why it stays out of the file. Typed so that a new
 * key fails the type check until someone decides which side it belongs on.
 */
export const NOT_IN_SETUP: Record<Exclude<KeyName, SetupKey>, string> = {
  hubAuth: "sign-in tokens: whoever has the file would have the account",
  analyticsConsent: "consent is given by a person in one place, not copied",
  analyticsReplayConsent: "consent",
  disclaimerAccepted: "consent: the safety notice is read where programs leave from",
  pluginCommandConsent: "consent, for plugins that are not in the file",
  pluginCommandParams: "last values of plugins that are not in the file",
  pluginUpdateCheck: "bookkeeping",
  updateCheck: "bookkeeping",
  migratedKeys: "bookkeeping",
  sharePromptCounter: "bookkeeping",
  partQuestion: "bookkeeping, and the name of a design",
  recents: "designs, not setup",
  autosaveDraft: "a design, not setup",
  gsenderUrl: "where programs are sent, and an address on one computer's network",
  ncsenderUrl: "where programs are sent, and an address on one computer's network",
  senderApp: "which sender one computer has",
  uiScale: "depends on the screen",
  panelLayout: "depends on the screen",
  propertiesFolds: "depends on the screen",
  cutsView: "how one person likes to look at the drawing",
  locale: "follows the computer",
  toolLibraryDialogPosition: "depends on the screen",
  generatorDialogPosition: "depends on the screen",
  toolpathOpenSections: "a dialog's last state",
  stitchSettings: "a dialog's last values",
  fingerJointSettings: "a dialog's last values",
  nestSettings: "a dialog's last values",
};

const ITEMS = Object.entries(SETUP_ITEMS) as [SetupKey, SetupItem][];

// ---- saving ------------------------------------------------------------------

/** A plugin this setup uses. The file names it, so the other side can say what is missing. */
export interface SetupPlugin {
  id: string;
  name: string;
}

interface SetupFile {
  format: typeof FORMAT;
  version: number;
  app: string;
  savedAt: string;
  /** Each setting's value; `null` = not set here, which loading makes true there too. */
  settings: Partial<Record<SetupKey, unknown>>;
  plugins: SetupPlugin[];
}

/** This computer's setup, as the text of a setup file. */
export function serializeSetup(info: { app: string; savedAt: Date; plugins: SetupPlugin[] }): string {
  // Seeds a library nobody has opened yet, and runs its one-time updates.
  loadLibrary();
  const settings: SetupFile["settings"] = {};
  for (const [key, item] of ITEMS) {
    const raw = localStorage.getItem(StorageKeys[key]);
    if (raw === null || !item.json) {
      settings[key] = raw;
      continue;
    }
    try {
      settings[key] = JSON.parse(raw);
    } catch {
      // Unreadable here. Left out, so loading the file does not touch it there.
    }
  }
  const file: SetupFile = {
    format: FORMAT,
    version: VERSION,
    app: info.app,
    savedAt: info.savedAt.toISOString(),
    settings,
    plugins: info.plugins,
  };
  return JSON.stringify(file, null, 2);
}

// ---- reading -----------------------------------------------------------------

/** Why a file cannot be loaded at all. The dialog has the words. */
export class SetupFileError extends Error {
  constructor(readonly reason: "notSetup" | "newer") {
    super(reason);
  }
}

export interface ParsedSetup {
  savedAt: Date | null;
  /** What each setting would be stored as; `null` clears it. A setting not here is left alone. */
  values: Map<SetupKey, string | null>;
  /** Damaged tools, presets and blocks that were left out, by name. */
  dropped: Record<SetupSection, string[]>;
  /** Settings whose value was refused. They keep what they have here. */
  refused: SetupKey[];
  /** The mill controller comes from a post plugin that is not installed here: its id. */
  missingPost: string | null;
  plugins: SetupPlugin[];
}

/** Read and check a setup file. Throws {@link SetupFileError} when it is not one this version can load. */
export function parseSetup(text: string): ParsedSetup {
  let file: unknown;
  try {
    file = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new SetupFileError("notSetup");
  }
  if (!isObject(file) || file.format !== FORMAT || !finite(file.version) || !isObject(file.settings)) {
    throw new SetupFileError("notSetup");
  }
  if (file.version > VERSION) throw new SetupFileError("newer");

  const settings = file.settings;
  const out: ParsedSetup = {
    savedAt: null,
    values: new Map(),
    dropped: { tools: [], machine: [], laser: [], blocks: [], defaults: [] },
    refused: [],
    missingPost: null,
    plugins: [],
  };
  const when = typeof file.savedAt === "string" ? new Date(file.savedAt) : null;
  if (when && !Number.isNaN(when.getTime())) out.savedAt = when;
  for (const p of Array.isArray(file.plugins) ? (file.plugins as unknown[]) : []) {
    if (isObject(p) && typeof p.id === "string" && typeof p.name === "string") {
      out.plugins.push({ id: p.id, name: p.name.slice(0, 80) });
    }
  }

  for (const [key, item] of ITEMS) {
    const v = Object.hasOwn(settings, key) ? settings[key] : undefined;
    if (v === null || (v === undefined && item.updateMark)) {
      out.values.set(key, null);
      continue;
    }
    if (v === undefined) continue;
    if (key === "postMill" && typeof v === "string" && isPluginPost(v) && !findPluginController(v)) {
      // Cleared, not kept: the settings beside it are for another controller than
      // the one stored here. An unset controller is asked for at the next export.
      out.missingPost = v;
      out.values.set(key, null);
      continue;
    }
    const checked = item.check(v, (name) => out.dropped[item.section].push(name));
    if (checked === undefined) out.refused.push(key);
    else out.values.set(key, item.json ? JSON.stringify(checked) : (checked as string));
  }
  return out;
}

const LIST_KEY: Partial<Record<SetupSection, SetupKey>> = {
  tools: "toolLibrary",
  laser: "laserPresets",
  blocks: "blockLibrary",
};

const countOf = (raw: string | null | undefined): number => {
  try {
    const v: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.length : 0;
  } catch {
    return 0;
  }
};

/** How many tools, presets or blocks the file has, and how many are here. Null for the other sections. */
export function sectionCounts(setup: ParsedSetup, section: SetupSection): { file: number; here: number } | null {
  const key = LIST_KEY[section];
  if (!key) return null;
  return { file: countOf(setup.values.get(key)), here: countOf(localStorage.getItem(StorageKeys[key])) };
}

const canonical = (v: unknown): string =>
  JSON.stringify(v, (_k, x) =>
    isObject(x) ? Object.fromEntries(Object.entries(x).sort(([p], [q]) => (p < q ? -1 : 1))) : x,
  );

/** Same stored value, whatever order or spacing its JSON was written with. */
function sameValue(item: SetupItem, a: string | null, b: string | null): boolean {
  if (a === b) return true;
  if (!item.json || a === null || b === null) return false;
  try {
    return canonical(JSON.parse(a)) === canonical(JSON.parse(b));
  } catch {
    return false;
  }
}

/** The settings of one section that loading would change. */
export function changedSettings(setup: ParsedSetup, section: SetupSection): SetupKey[] {
  return ITEMS.filter(([key, item]) => {
    if (item.section !== section || item.updateMark || !setup.values.has(key)) return false;
    return !sameValue(item, localStorage.getItem(StorageKeys[key]), setup.values.get(key) ?? null);
  }).map(([key]) => key);
}

/**
 * - `empty`: the file has nothing for it, so loading could only take things away;
 * - `same`: loading would change nothing;
 * - `changes`: it can be ticked.
 */
export function sectionState(setup: ParsedSetup, section: SetupSection): "empty" | "same" | "changes" {
  const list = LIST_KEY[section];
  const has = list
    ? countOf(setup.values.get(list)) > 0
    : setup.missingPost !== null ||
      ITEMS.some(([key, item]) => item.section === section && (setup.values.get(key) ?? null) !== null);
  if (!has) return "empty";
  return changedSettings(setup, section).length === 0 ? "same" : "changes";
}

// ---- loading -----------------------------------------------------------------

type Stored = Map<SetupKey, string | null>;

function write(values: Stored): void {
  // Clear first, so replacing one large library with another never needs room for both.
  for (const k of values.keys()) localStorage.removeItem(StorageKeys[k]);
  for (const [k, v] of values) if (v !== null) localStorage.setItem(StorageKeys[k], v);
}

/** Store a set of values, all or none: a full or blocked store puts back what was there, and throws. */
function replace(next: Stored): Stored {
  const before: Stored = new Map([...next.keys()].map((k) => [k, localStorage.getItem(StorageKeys[k])]));
  try {
    write(next);
  } catch (e) {
    write(before);
    throw e;
  }
  // The top bar names the controller.
  if (typeof window !== "undefined") window.dispatchEvent(new Event(POST_CHANGE_EVENT));
  return before;
}

/**
 * Replace the ticked sections with the file's. Returns the undo, which puts back
 * exactly what was stored before. Throws, with nothing changed, when it cannot be stored.
 */
export function applySetup(setup: ParsedSetup, sections: ReadonlySet<SetupSection>): () => void {
  const next: Stored = new Map();
  for (const [key, item] of ITEMS) {
    const v = setup.values.get(key);
    if (sections.has(item.section) && v !== undefined) next.set(key, v);
  }
  const before = replace(next);
  return () => {
    replace(before);
  };
}
