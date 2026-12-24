/**
 * The machine profile — everything that describes *this computer's machine*
 * rather than a design. Stored in localStorage, never in a `.rcam`: a file is a
 * drawing, so it travels, and machine configuration does not. See
 * SETTINGS_MODEL.md.
 *
 * The custom G-code, coolant and sender entries always lived here and were
 * always right. The post-processor, tool changer and the two machine-ish rotary
 * fields used to sit on the document — which meant a shared design carried the
 * author's controller, and two adjacent checkboxes in one dialog wrote to two
 * different stores for no reason. They moved here for `.rcam` v3.
 *
 * Note `postProcessor` is per HEAD TYPE, not a single value: machine type is a
 * property of the design, so one flat post would meet a laser design with a mill
 * controller stored. Two fields, not a profile library.
 */

import { machinePreset } from "../cam/machinePresets";
import { DEFAULT_MILL_POST } from "../cam/postprocessors/controllers";
import type { MachineMotion } from "../cam/timeEstimate";
import type { TuftMachine } from "../cam/tufting/tuftMachine";
import type { OriginDef } from "../model/document";
import { StorageKeys } from "./storageKeys";

const START_KEY = StorageKeys.gcodeCustomStart;
const END_KEY = StorageKeys.gcodeCustomEnd;
const HAS_COOLANT_KEY = StorageKeys.machineHasCoolant;
const GSENDER_URL_KEY = StorageKeys.gsenderUrl;
const NCSENDER_URL_KEY = StorageKeys.ncsenderUrl;
const SENDER_APP_KEY = StorageKeys.senderApp;
const POST_MILL_KEY = StorageKeys.postMill;
const POST_LASER_KEY = StorageKeys.postLaser;
const TOOL_CHANGER_KEY = StorageKeys.hasToolChanger;
const ROTARY_AXIS_WORD_KEY = StorageKeys.rotaryAxisWord;
const ARC_TOLERANCE_KEY = StorageKeys.rotaryArcTolerance;
const BED_KEY = StorageKeys.machineBed;
const MOTION_KEY = StorageKeys.machineMotion;
const CLAMP_CEILING_KEY = StorageKeys.machineClampCeiling;
const THUMBNAILS_KEY = StorageKeys.gcodeEmbedThumbnails;
const SERIAL_BAUD_KEY = StorageKeys.serialBaudRate;
const SERIAL_PROBE_THICKNESS_KEY = StorageKeys.serialProbeThickness;
const SERIAL_PROBE_FEED_KEY = StorageKeys.serialProbeFeed;
const SERIAL_PROBE_MAX_DIST_KEY = StorageKeys.serialProbeMaxDistance;

/** Fallbacks when the profile has never been configured on this computer. */
/** GRBL: the dialect every mill controller here can run. See `DEFAULT_MILL_POST`. */
export const DEFAULT_POST_MILL = DEFAULT_MILL_POST;
export const DEFAULT_POST_LASER = "grbl-dynamic";
export const DEFAULT_SERIAL_BAUD = 115200;
export const DEFAULT_PROBE_THICKNESS = 15.0; // mm
export const DEFAULT_PROBE_FEED = 100; // mm/min
export const DEFAULT_PROBE_MAX_DIST = 25; // mm
/** Chord tolerance (mm) for flattening arcs into a rotary wrap. */
export const DEFAULT_ARC_TOLERANCE = 0.1;

/** Which rotary axis word this machine's 4th axis answers to. */
export type RotaryAxisWord = "A" | "B";

/** The post-processor for a given head. Mill and laser are stored separately. */
export function getPostFor(head: "mill" | "laser"): string {
  try {
    const raw = localStorage.getItem(head === "laser" ? POST_LASER_KEY : POST_MILL_KEY);
    if (raw) return raw;
  } catch {
    /* storage disabled — fall through to the default */
  }
  return head === "laser" ? DEFAULT_POST_LASER : DEFAULT_POST_MILL;
}

export function setPostFor(head: "mill" | "laser", id: string): void {
  try {
    localStorage.setItem(head === "laser" ? POST_LASER_KEY : POST_MILL_KEY, id);
  } catch {
    /* private mode / storage disabled — preference simply doesn't persist */
  }
  // Four places set it (Machine Settings, the first-export question, the export
  // screen, the send check) and the top bar names it: one event, not four callbacks.
  if (typeof window !== "undefined") window.dispatchEvent(new Event(POST_CHANGE_EVENT));
}

/** Dispatched on `window` whenever {@link setPostFor} stores a controller. */
export const POST_CHANGE_EVENT = "rcam:post-change";

/**
 * True until this computer has said which controller runs its `head` machine, when
 * {@link getPostFor}'s answer is a default and not a choice. Saving Machine Settings
 * answers it for the head shown there; so does the question the first export asks.
 * Unreadable storage counts as answered: the question could never be kept, and
 * asking on every export would only be noise.
 */
export function isPostAssumed(head: "mill" | "laser"): boolean {
  try {
    return localStorage.getItem(head === "laser" ? POST_LASER_KEY : POST_MILL_KEY) === null;
  } catch {
    return false;
  }
}

const RUIDA_HOMING_CORNER_KEY = StorageKeys.ruidaHomingCorner;
const RUIDA_MAGIC_BYTE_KEY = StorageKeys.ruidaMagicByte;

export type RuidaHomingCorner = "top-right" | "top-left" | "bottom-left";
export const DEFAULT_RUIDA_HOMING_CORNER: RuidaHomingCorner = "top-right";
export const DEFAULT_RUIDA_MAGIC_BYTE = 0x88;

export function getRuidaHomingCorner(): RuidaHomingCorner {
  try {
    const v = localStorage.getItem(RUIDA_HOMING_CORNER_KEY);
    if (v === "top-left" || v === "bottom-left" || v === "top-right") return v;
  } catch {
    /* storage disabled */
  }
  return DEFAULT_RUIDA_HOMING_CORNER;
}

export function setRuidaHomingCorner(corner: RuidaHomingCorner): void {
  try {
    localStorage.setItem(RUIDA_HOMING_CORNER_KEY, corner);
  } catch {
    /* storage disabled */
  }
}

export function getRuidaMagicByte(): number {
  try {
    const v = localStorage.getItem(RUIDA_MAGIC_BYTE_KEY);
    if (v !== null) {
      const n = parseInt(v, 16);
      if (!Number.isNaN(n) && n >= 0 && n <= 255) return n;
    }
  } catch {
    /* storage disabled */
  }
  return DEFAULT_RUIDA_MAGIC_BYTE;
}

export function setRuidaMagicByte(byte: number): void {
  try {
    localStorage.setItem(RUIDA_MAGIC_BYTE_KEY, byte.toString(16));
  } catch {
    /* storage disabled */
  }
}


/** Whether the machine has an automatic tool changer (emit T/M6 rather than M0). */
export function getHasToolChanger(): boolean {
  try {
    const val = localStorage.getItem(TOOL_CHANGER_KEY);
    return val !== "0"; // default to true if unset or "1"
  } catch {
    return true;
  }
}

/**
 * True until Machine Settings has been saved once, when {@link getHasToolChanger}'s
 * "yes" is a default and not an answer. The distinction matters because the two
 * mistakes are not the same size: a program posted WITHOUT a tool change for a machine
 * that has one cuts with the wrong tool, while one posted WITH it for a machine that
 * has none stops on that line. So the default stays "yes", and export says so.
 */
export function isToolChangerAssumed(): boolean {
  try {
    return localStorage.getItem(TOOL_CHANGER_KEY) === null;
  } catch {
    return true;
  }
}

/**
 * Experimental: run the drawing check (src/cam/drawingCheck) on every mill export.
 * Off by default, and per browser like the other machine preferences.
 */
const DRAWING_CHECK_KEY = StorageKeys.drawingCheck;
export function getDrawingCheck(): boolean {
  try {
    return localStorage.getItem(DRAWING_CHECK_KEY) === "1";
  } catch {
    return false;
  }
}

export function setDrawingCheck(v: boolean): void {
  try {
    localStorage.setItem(DRAWING_CHECK_KEY, v ? "1" : "0");
  } catch {
    /* storage disabled: the preference simply does not persist */
  }
}

export function setHasToolChanger(v: boolean): void {
  try {
    localStorage.setItem(TOOL_CHANGER_KEY, v ? "1" : "0");
  } catch {
    /* private mode / storage disabled — preference simply doesn't persist */
  }
}

/**
 * Whether a manual tool change stops the program with an active M0. On by default:
 * a hobby router has no changer, and a program that never stops for a cutter swap
 * runs the next cutter in the old one's place. Off restores the commented-out M0.
 */
const PAUSE_MANUAL_KEY = StorageKeys.pauseManualToolChange;
export function getPauseAtManualToolChange(): boolean {
  try {
    return localStorage.getItem(PAUSE_MANUAL_KEY) !== "0";
  } catch {
    return true;
  }
}

export function setPauseAtManualToolChange(v: boolean): void {
  try {
    localStorage.setItem(PAUSE_MANUAL_KEY, v ? "1" : "0");
  } catch {
    /* private mode / storage disabled — preference simply doesn't persist */
  }
}

export function getRotaryAxisWord(): RotaryAxisWord {
  try {
    // Validate rather than cast — localStorage is external input.
    return localStorage.getItem(ROTARY_AXIS_WORD_KEY) === "B" ? "B" : "A";
  } catch {
    return "A";
  }
}

export function setRotaryAxisWord(w: RotaryAxisWord): void {
  try {
    if (w === "B") localStorage.setItem(ROTARY_AXIS_WORD_KEY, "B");
    else localStorage.removeItem(ROTARY_AXIS_WORD_KEY);
  } catch {
    /* private mode / storage disabled — preference simply doesn't persist */
  }
}

export function getArcTolerance(): number {
  try {
    const n = Number(localStorage.getItem(ARC_TOLERANCE_KEY));
    // Reject 0, negatives and NaN — a non-positive tolerance would divide badly.
    if (Number.isFinite(n) && n > 0) return n;
  } catch {
    /* storage disabled — fall through to the default */
  }
  return DEFAULT_ARC_TOLERANCE;
}

export function setArcTolerance(mm: number): void {
  try {
    if (Number.isFinite(mm) && mm > 0 && mm !== DEFAULT_ARC_TOLERANCE) {
      localStorage.setItem(ARC_TOLERANCE_KEY, String(mm));
    } else localStorage.removeItem(ARC_TOLERANCE_KEY);
  } catch {
    /* private mode / storage disabled — preference simply doesn't persist */
  }
}

/** Where gSender's server listens for the "Send to gSender" handoff. On the same
 *  machine this is localhost:8000 (gSender's default when Remote/Wireless Control
 *  is enabled); on a shop network it's the LAN address gSender shows you. */
export const DEFAULT_GSENDER_URL = "http://localhost:8000";

/** Where ncSender listens for G-code uploads. */
export const DEFAULT_NCSENDER_URL = "http://localhost:8090";

export type SenderApp = "gSender" | "ncSender" | "WebSerial" | "ask";

export interface CustomGcode {
  /** Lines injected once near the top of the program (after G21/G90/G17). */
  start: string;
  /** Lines injected at the end of the program (after M5, before M30). */
  end: string;
}

export function getCustomGcode(): CustomGcode {
  try {
    return {
      start: localStorage.getItem(START_KEY) ?? "",
      end: localStorage.getItem(END_KEY) ?? "",
    };
  } catch {
    return { start: "", end: "" };
  }
}

/**
 * Whether this machine has coolant. A machine capability (not a per-design
 * setting), so it lives here, not in the .rcam file. Default false — assume no
 * coolant unless the operator says otherwise, so non-coolant machines are never
 * prompted with coolant options. Gates both the coolant UI and G-code emission.
 */
export function getMachineHasCoolant(): boolean {
  try {
    return localStorage.getItem(HAS_COOLANT_KEY) === "1";
  } catch {
    return false;
  }
}

export function setMachineHasCoolant(v: boolean): void {
  try {
    if (v) localStorage.setItem(HAS_COOLANT_KEY, "1");
    else localStorage.removeItem(HAS_COOLANT_KEY);
  } catch {
    /* private mode / storage disabled — preference simply doesn't persist */
  }
}

/** The configured gSender address, or the localhost default when unset. */
export function getGsenderUrl(): string {
  try {
    return localStorage.getItem(GSENDER_URL_KEY) || DEFAULT_GSENDER_URL;
  } catch {
    return DEFAULT_GSENDER_URL;
  }
}

export function setGsenderUrl(url: string): void {
  try {
    const v = url.trim();
    // Store only a non-default override; clearing/matching the default tidies up.
    if (v && v !== DEFAULT_GSENDER_URL) localStorage.setItem(GSENDER_URL_KEY, v);
    else localStorage.removeItem(GSENDER_URL_KEY);
  } catch {
    /* private mode / storage disabled — preference simply doesn't persist */
  }
}

export function getNcsenderUrl(): string {
  try {
    return localStorage.getItem(NCSENDER_URL_KEY) || DEFAULT_NCSENDER_URL;
  } catch {
    return DEFAULT_NCSENDER_URL;
  }
}

export function setNcsenderUrl(url: string): void {
  try {
    const v = url.trim();
    if (v && v !== DEFAULT_NCSENDER_URL) localStorage.setItem(NCSENDER_URL_KEY, v);
    else localStorage.removeItem(NCSENDER_URL_KEY);
  } catch {
    /* private mode / storage disabled — preference simply doesn't persist */
  }
}

export function getSerialBaudRate(): number {
  try {
    const raw = localStorage.getItem(SERIAL_BAUD_KEY);
    const n = Number(raw);
    return n > 0 ? n : DEFAULT_SERIAL_BAUD;
  } catch {
    return DEFAULT_SERIAL_BAUD;
  }
}

export function setSerialBaudRate(baud: number): void {
  try {
    if (baud && baud !== DEFAULT_SERIAL_BAUD) {
      localStorage.setItem(SERIAL_BAUD_KEY, String(baud));
    } else {
      localStorage.removeItem(SERIAL_BAUD_KEY);
    }
  } catch {
    /* private mode / storage disabled */
  }
}

export function getSerialProbeThickness(): number {
  try {
    const raw = localStorage.getItem(SERIAL_PROBE_THICKNESS_KEY);
    const n = Number(raw);
    return n > 0 ? n : DEFAULT_PROBE_THICKNESS;
  } catch {
    return DEFAULT_PROBE_THICKNESS;
  }
}

export function setSerialProbeThickness(thicknessMm: number): void {
  try {
    if (thicknessMm > 0 && thicknessMm !== DEFAULT_PROBE_THICKNESS) {
      localStorage.setItem(SERIAL_PROBE_THICKNESS_KEY, String(thicknessMm));
    } else {
      localStorage.removeItem(SERIAL_PROBE_THICKNESS_KEY);
    }
  } catch {
    /* private mode / storage disabled */
  }
}

export function getSerialProbeFeed(): number {
  try {
    const raw = localStorage.getItem(SERIAL_PROBE_FEED_KEY);
    const n = Number(raw);
    return n > 0 ? n : DEFAULT_PROBE_FEED;
  } catch {
    return DEFAULT_PROBE_FEED;
  }
}

export function setSerialProbeFeed(feedMmMin: number): void {
  try {
    if (feedMmMin > 0 && feedMmMin !== DEFAULT_PROBE_FEED) {
      localStorage.setItem(SERIAL_PROBE_FEED_KEY, String(feedMmMin));
    } else {
      localStorage.removeItem(SERIAL_PROBE_FEED_KEY);
    }
  } catch {
    /* private mode / storage disabled */
  }
}

export function getSerialProbeMaxDistance(): number {
  try {
    const raw = localStorage.getItem(SERIAL_PROBE_MAX_DIST_KEY);
    const n = Number(raw);
    return n > 0 ? n : DEFAULT_PROBE_MAX_DIST;
  } catch {
    return DEFAULT_PROBE_MAX_DIST;
  }
}

export function setSerialProbeMaxDistance(maxDistMm: number): void {
  try {
    if (maxDistMm > 0 && maxDistMm !== DEFAULT_PROBE_MAX_DIST) {
      localStorage.setItem(SERIAL_PROBE_MAX_DIST_KEY, String(maxDistMm));
    } else {
      localStorage.removeItem(SERIAL_PROBE_MAX_DIST_KEY);
    }
  } catch {
    /* private mode / storage disabled */
  }
}

export function getSenderApp(): SenderApp {
  try {
    // Validate rather than blindly cast: localStorage is external input and could
    // hold a stale/garbage value from an older build. Anything unrecognized → "ask".
    const raw = localStorage.getItem(SENDER_APP_KEY);
    return raw === "gSender" || raw === "ncSender" || raw === "WebSerial" ? raw : "ask";
  } catch {
    return "ask";
  }
}

export function setSenderApp(app: SenderApp): void {
  try {
    if (app && app !== "ask") localStorage.setItem(SENDER_APP_KEY, app);
    else localStorage.removeItem(SENDER_APP_KEY);
  } catch {
    /* private mode / storage disabled — preference simply doesn't persist */
  }
}

export function setCustomGcode(g: CustomGcode): void {
  try {
    // Trim surrounding whitespace/newlines so we don't accumulate blank lines, and
    // treat empty as "remove" to keep storage tidy.
    const start = g.start.trim();
    const end = g.end.trim();
    if (start) localStorage.setItem(START_KEY, start);
    else localStorage.removeItem(START_KEY);
    if (end) localStorage.setItem(END_KEY, end);
    else localStorage.removeItem(END_KEY);
  } catch {
    /* private mode / storage disabled — preference simply doesn't persist */
  }
}

/**
 * Whether exported G-code carries an embedded PNG preview for OS file browsers.
 * Default on — the thumbnail is inert comment lines, so a controller or sender
 * that doesn't understand it just skips it.
 */
export function getEmbedGcodeThumbnails(): boolean {
  try {
    return localStorage.getItem(THUMBNAILS_KEY) !== "0";
  } catch {
    return true;
  }
}

export function setEmbedGcodeThumbnails(v: boolean): void {
  try {
    localStorage.setItem(THUMBNAILS_KEY, v ? "1" : "0");
  } catch {
    /* private mode / storage disabled — preference simply doesn't persist */
  }
}

/** The machine's travel envelope in mm, or null when the user hasn't told us. */
export interface MachineBed {
  width: number;
  height: number;
}

/**
 * The configured travel envelope, or **null when unset — which is the default
 * and stays fully usable.** Requiring a bed size before you can draw is exactly
 * the setup friction this app avoids; unset simply means the fit check is not
 * offered. Never guess a size on the user's behalf.
 */
export function getBed(): MachineBed | null {
  try {
    const raw = localStorage.getItem(BED_KEY);
    if (!raw) return null;
    const [w, h] = raw.split("x").map(Number);
    // Reject junk rather than surfacing NaN as a machine dimension.
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) return { width: w, height: h };
  } catch {
    /* storage disabled — treat as unset */
  }
  return null;
}

/** Store the travel envelope; pass null (or a non-positive size) to clear it. */
export function setBed(bed: MachineBed | null): void {
  try {
    if (bed && bed.width > 0 && bed.height > 0) {
      localStorage.setItem(BED_KEY, `${bed.width}x${bed.height}`);
    } else localStorage.removeItem(BED_KEY);
  } catch {
    /* private mode / storage disabled — preference simply doesn't persist */
  }
}

/**
 * Which listed machine the owner picked in Machine Settings, or null. It only
 * lets the dialog show that pick again: the travel it filled in is stored by
 * {@link setBed} like any typed size, and an unknown id reads as null.
 */
export function getMachinePresetId(): string | null {
  try {
    return machinePreset(localStorage.getItem(StorageKeys.machinePreset))?.id ?? null;
  } catch {
    return null;
  }
}

/** Remember the picked machine; null clears it. */
export function setMachinePresetId(id: string | null): void {
  try {
    if (id && machinePreset(id)) localStorage.setItem(StorageKeys.machinePreset, id);
    else localStorage.removeItem(StorageKeys.machinePreset);
  } catch {
    /* private mode / storage disabled — preference simply doesn't persist */
  }
}

/**
 * The largest value any motion field may hold. Not a statement about real
 * machines — it only has to catch a stray digit or the wrong unit (an
 * acceleration typed in mm/min²) before it turns every estimate into nonsense.
 */
const MOTION_MAX = 100_000;

/**
 * Keep only the motion fields that are real numbers in range. A field that
 * fails is dropped rather than repaired, so "not told" never turns into a
 * made-up value; null when nothing usable is left.
 */
function cleanMotion(raw: unknown): MachineMotion | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const out: MachineMotion = {};
  for (const k of ["rapidXY", "rapidZ", "accel"] as const) {
    const v = r[k];
    if (typeof v === "number" && Number.isFinite(v) && v > 0 && v <= MOTION_MAX) out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * How this computer's (mill) machine moves, or **null when unset — the default,
 * which stays fully usable.** Unset just means the run-time estimate stays a
 * constant-feed ballpark. Like the bed, never guess on the user's behalf: these
 * are controller settings only the owner can read off their machine.
 *
 * Machine-wide, not per design (a `.rcam` is a drawing, not a job ticket), and
 * not read for laser programs — a laser is usually a different machine with
 * different speeds, so the profile would be wrong for one of them.
 */
export function getMotion(): MachineMotion | null {
  try {
    const raw = localStorage.getItem(MOTION_KEY);
    if (!raw) return null;
    return cleanMotion(JSON.parse(raw));
  } catch {
    /* storage disabled, or a corrupt value — treat as unset */
  }
  return null;
}

/** The largest clamp ceiling accepted, mm — a stray digit or the wrong unit, not a real machine. */
const CLAMP_CEILING_MAX = 2000;

/**
 * The highest retract (mm above the stock top) the owner allows a toolpath to be
 * raised to so its rapids clear a clamp, or **null when unset — the default, which
 * means the lift is off** and a rapid across a clamp is only ever reported.
 *
 * Never guessed: it depends on the machine's Z travel and the tool's length, which
 * only the owner knows, and raising a retract is motion the program would not
 * otherwise contain. Machine-wide, not per design, and not applied to a laser.
 */
export function getClampCeiling(): number | null {
  try {
    const raw = localStorage.getItem(CLAMP_CEILING_KEY);
    if (!raw) return null;
    const v = Number(raw);
    if (Number.isFinite(v) && v > 0 && v <= CLAMP_CEILING_MAX) return v;
  } catch {
    /* storage disabled, or a corrupt value — treat as unset */
  }
  return null;
}

/** Store the ceiling; null (or anything not a usable height) clears it. */
export function setClampCeiling(mm: number | null): void {
  try {
    if (mm != null && Number.isFinite(mm) && mm > 0 && mm <= CLAMP_CEILING_MAX) {
      localStorage.setItem(CLAMP_CEILING_KEY, String(mm));
    } else localStorage.removeItem(CLAMP_CEILING_KEY);
  } catch {
    /* private mode / storage disabled — preference simply doesn't persist */
  }
}

const ORIGIN_X: readonly unknown[] = ["left", "center", "right"];
const ORIGIN_Y: readonly unknown[] = ["front", "center", "back"];
const ORIGIN_Z: readonly unknown[] = ["top", "bed"];

function asOrigin(o: { x?: unknown; y?: unknown; z?: unknown } | null | undefined): OriginDef | null {
  if (!o || !ORIGIN_X.includes(o.x) || !ORIGIN_Y.includes(o.y) || !ORIGIN_Z.includes(o.z))
    return null;
  return { x: o.x, y: o.y, z: o.z } as OriginDef;
}

/**
 * Where zero starts on a NEW drawing: the blank one the app opens with, and New
 * Project. Never applied to a file, whose zero is where its owner set the machine.
 *
 * Before Machine Settings had this, "Save as default" in New Project kept a zero
 * with the stock size; that one still counts until this is set.
 */
export function getDefaultOrigin(): OriginDef {
  try {
    const [x, y, z] = (localStorage.getItem(StorageKeys.machineDefaultOrigin) ?? "").split("-");
    const set = asOrigin({ x, y, z });
    if (set) return set;
    const saved = JSON.parse(localStorage.getItem(StorageKeys.defaultProjectSettings) ?? "null");
    const old = asOrigin(saved?.origin);
    if (old) return old;
  } catch {
    /* storage disabled, or a corrupt value: treat as unset */
  }
  return { x: "left", y: "front", z: "top" };
}

export function setDefaultOrigin(o: OriginDef): void {
  try {
    localStorage.setItem(StorageKeys.machineDefaultOrigin, `${o.x}-${o.y}-${o.z}`);
  } catch {
    /* private mode / storage disabled: preference simply doesn't persist */
  }
}

/**
 * The tufting machine on this computer — Z positions, gun angles, gun on/off —
 * as stored, or `{}` when it has never been set. NOT sanitized here: `core/`
 * imports `cam/` for types only, so every reader runs it through
 * `sanitizeTuftMachine` (the generator and the pre-flight already do), which
 * also turns `{}` into the defaults.
 */
export function getTuftMachine(): Partial<TuftMachine> {
  try {
    const raw = localStorage.getItem(StorageKeys.machineTufting);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object") {
      // Settings saved before "Turn in place" existed were saved for a gun the
      // program lifted to turn — and the stop mode they chose was labelled
      // "needle out". Keep it that way rather than start turning a needle in
      // the cloth that may not be built for it; the box is there to tick.
      // A fresh profile, with nothing stored, gets the default.
      //
      // The same for "Stop the gun to turn": saved before it existed, the gun
      // ran through every turn on a machine that is already sewing. Stopping it
      // there with a tool in the cloth is its owner's call, not an upgrade's.
      const stored = parsed as Partial<TuftMachine>;
      return {
        ...stored,
        pivotInCloth: "pivotInCloth" in stored ? stored.pivotInCloth : false,
        stopGunToTurn: "stopGunToTurn" in stored ? stored.stopGunToTurn : false,
      };
    }
  } catch {
    /* storage disabled or unreadable — the defaults */
  }
  return {};
}

export function setTuftMachine(m: TuftMachine): void {
  try {
    localStorage.setItem(StorageKeys.machineTufting, JSON.stringify(m));
  } catch {
    /* private mode / storage disabled — preference simply doesn't persist */
  }
}

/** Store the machine's speeds; null (or nothing usable in it) clears them. */
export function setMotion(motion: MachineMotion | null): void {
  try {
    const clean = cleanMotion(motion);
    if (clean) localStorage.setItem(MOTION_KEY, JSON.stringify(clean));
    else localStorage.removeItem(MOTION_KEY);
  } catch {
    /* private mode / storage disabled — preference simply doesn't persist */
  }
}
