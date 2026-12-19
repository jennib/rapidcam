/**
 * The check on what a tool importer plugin (plugin API 3) hands back.
 *
 * A plugin's `read(bytes, file)` runs in the sandbox and returns plain tool
 * records. Nothing about them is trusted: this file is the only way they become
 * tools. Each record is checked on its own, and only the fields below are
 * copied, converted to millimetres here, by RapidCAM, never by the plugin. A record
 * that breaks a rule is skipped with the reason, and the rest import. The
 * whole result is refused when it is not a list, is too long, or has no record
 * that passes.
 *
 * Every rule here is driven by test/toolImportPlugins.test.ts, a mutant per rule.
 */

import type { FusionImportItem } from "../io/fusionToolsImport";
import type { ToolType } from "./types";

/** Hard limits on one import. */
export const TOOL_IMPORT_LIMITS = {
  /** Largest file passed to a plugin. A vendor's whole Vectric database is 1.5 MB. */
  bytes: 20_000_000,
  /** Records in one result. */
  records: 5000,
  /** Characters in any text field. */
  text: 120,
  /** Skipped records reported by reason; the rest are counted. */
  reported: 200,
} as const;

/** The ranges a checked record must fall in, in millimetres, degrees, mm/min and rpm. */
export const TOOL_RANGES = {
  diameter: { min: 0.05, max: 200 },
  vAngle: { min: 1, max: 179 },
  tipAngle: { min: 60, max: 180 },
  feed: { min: 1, max: 50_000 },
  spindle: { min: 0, max: 100_000 },
  number: { min: 1, max: 9999 },
  flutes: { min: 1, max: 20 },
} as const;

/** What a missing feed or speed becomes (the Fusion import's defaults). */
export const TOOL_IMPORT_DEFAULTS = { feedrate: 1000, plungeRate: 300, spindleSpeed: 18000, safeZ: 5 } as const;

const TYPES: readonly ToolType[] = ["end-mill", "ball-nose", "v-bit", "tapered-ball-nose", "drill"];

/** A checked record, ready for the import preview. */
export interface CheckedImportItem extends FusionImportItem {
  /** Fields the file did not give, filled with RapidCAM's defaults: shown in the preview. */
  defaulted: ("feedrate" | "plungeRate" | "spindleSpeed")[];
  /** The plugin's short note, such as which material the feeds are for. */
  note?: string;
}

/** One record that was not imported, and why. `index` counts from 0. */
export interface SkippedRecord {
  index: number;
  name?: string;
  reason: string;
}

export interface ToolImportCheck {
  items: CheckedImportItem[];
  skipped: SkippedRecord[];
  /** Skipped records beyond {@link TOOL_IMPORT_LIMITS.reported}, counted only. */
  moreSkipped: number;
}

/** The whole result was refused. The message is shown to the user. */
export class ToolImportError extends Error {}

class RecordError extends Error {}
const bad = (msg: string): never => {
  throw new RecordError(msg);
};

/** Text a plugin gave, made safe to show: no control characters, trimmed, bounded. */
function cleanText(v: unknown, what: string): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") bad(`${what} must be text`);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: removing them is the point
  const s = (v as string).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").trim();
  if (s.length > TOOL_IMPORT_LIMITS.text) bad(`${what} is longer than ${TOOL_IMPORT_LIMITS.text} characters`);
  return s === "" ? undefined : s;
}

function finite(v: unknown, what: string): number | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v)) bad(`${what} must be a number`);
  return v as number;
}

function inRange(v: number, what: string, r: { min: number; max: number }, unit: string): number {
  if (v < r.min || v > r.max) bad(`${what} ${round(v)}${unit} is outside ${r.min} to ${r.max}${unit}`);
  return v;
}

function whole(v: unknown, what: string, r: { min: number; max: number }): number | undefined {
  const n = finite(v, what);
  if (n === undefined) return undefined;
  if (!Number.isInteger(n)) bad(`${what} must be a whole number`);
  return inRange(n, what, r, "");
}

const round = (v: number): number => Math.round(v * 1000) / 1000;

/** Check one record; throws {@link RecordError} with the reason it is skipped. */
function checkRecord(raw: unknown, index: number): CheckedImportItem {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) bad("a tool must be an object");
  const o = raw as Record<string, unknown>;
  const name = cleanText(o.name, "name") ?? bad("it has no name");
  const type = o.type;
  if (typeof type !== "string" || !(TYPES as readonly string[]).includes(type)) {
    bad(`type ${JSON.stringify(type)} is not one of ${TYPES.join(", ")}`);
  }
  const toolType = type as ToolType;
  if (o.unit !== "mm" && o.unit !== "in") bad(`unit must be "mm" or "in"`);
  const unit = o.unit as "mm" | "in";
  const k = unit === "in" ? 25.4 : 1;
  const u = " mm";

  const dRaw = finite(o.diameter, "diameter") ?? bad("it has no diameter");
  const diameter = inRange(dRaw * k, "diameter", TOOL_RANGES.diameter, u);

  const item: CheckedImportItem = {
    id: `plugin-import-${index}`,
    name,
    toolType,
    diameter,
    feedrate: TOOL_IMPORT_DEFAULTS.feedrate,
    plungeRate: TOOL_IMPORT_DEFAULTS.plungeRate,
    spindleSpeed: TOOL_IMPORT_DEFAULTS.spindleSpeed,
    safeZ: TOOL_IMPORT_DEFAULTS.safeZ,
    unit,
    originalType: toolType,
    defaulted: [],
  };

  if (toolType === "v-bit" || toolType === "tapered-ball-nose") {
    const a = finite(o.vAngle, "vAngle") ?? bad(`a ${toolType} needs vAngle, its included angle`);
    item.vAngle = inRange(a, "vAngle", TOOL_RANGES.vAngle, "°");
    const tip = finite(o.tipDiameter, "tipDiameter");
    if (toolType === "tapered-ball-nose" && tip === undefined) bad("a tapered-ball-nose needs tipDiameter");
    if (tip !== undefined) {
      if (tip * k < 0 || tip * k > diameter) bad(`tipDiameter must be from 0 to the diameter`);
      item.tipDiameter = tip * k;
    } else {
      item.tipDiameter = 0;
    }
  }
  if (toolType === "drill") {
    const a = finite(o.tipAngle, "tipAngle");
    item.tipAngle = a === undefined ? 118 : inRange(a, "tipAngle", TOOL_RANGES.tipAngle, "°");
  }

  const feedrate = finite(o.feedrate, "feedrate");
  if (feedrate === undefined) item.defaulted.push("feedrate");
  else item.feedrate = inRange(feedrate * k, "feedrate", TOOL_RANGES.feed, " mm/min");
  const plunge = finite(o.plungeRate, "plungeRate");
  if (plunge === undefined) item.defaulted.push("plungeRate");
  else item.plungeRate = inRange(plunge * k, "plungeRate", TOOL_RANGES.feed, " mm/min");
  const rpm = finite(o.spindleSpeed, "spindleSpeed");
  if (rpm === undefined) item.defaulted.push("spindleSpeed");
  else item.spindleSpeed = Math.round(inRange(rpm, "spindleSpeed", TOOL_RANGES.spindle, " rpm"));

  const number = whole(o.number, "number", TOOL_RANGES.number);
  if (number !== undefined) item.originalNumber = number;
  const flutes = whole(o.flutes, "flutes", TOOL_RANGES.flutes);
  if (flutes !== undefined) item.flutes = flutes;
  const vendor = cleanText(o.vendor, "vendor");
  if (vendor) item.vendor = vendor;
  const productId = cleanText(o.productId, "productId");
  if (productId) item.productId = productId;
  const note = cleanText(o.note, "note");
  if (note) item.note = note;
  return item;
}

/**
 * Check what a tool importer returned. Throws {@link ToolImportError} when the
 * whole result is refused; otherwise every record either passes or is listed in
 * `skipped` with its reason.
 */
export function checkImportedTools(raw: unknown): ToolImportCheck {
  if (!Array.isArray(raw)) throw new ToolImportError("the importer did not return a list of tools");
  if (raw.length > TOOL_IMPORT_LIMITS.records) {
    throw new ToolImportError(`the importer returned more than ${TOOL_IMPORT_LIMITS.records} tools`);
  }
  if (raw.length === 0) throw new ToolImportError("the file has no tools the importer could read");
  const items: CheckedImportItem[] = [];
  const skipped: SkippedRecord[] = [];
  let moreSkipped = 0;
  raw.forEach((r, i) => {
    try {
      items.push(checkRecord(r, i));
    } catch (e) {
      if (!(e instanceof RecordError)) throw e;
      if (skipped.length >= TOOL_IMPORT_LIMITS.reported) {
        moreSkipped++;
        return;
      }
      let name: string | undefined;
      try {
        name = cleanText((r as Record<string, unknown> | null)?.name, "name");
      } catch {
        name = undefined;
      }
      skipped.push({ index: i, ...(name ? { name } : {}), reason: e.message });
    }
  });
  if (items.length === 0) {
    const first = skipped[0];
    throw new ToolImportError(
      `none of the ${raw.length} tools in the file could be imported; the first: ${first.reason}`,
    );
  }
  return { items, skipped, moreSkipped };
}

/**
 * Library tools a checked record matches: same type, the same name (case and
 * spacing aside) and a diameter within 0.001 mm. The preview shows these
 * "already in your library" and leaves them unticked.
 */
export function isAlreadyInLibrary(
  item: Pick<FusionImportItem, "name" | "toolType" | "diameter">,
  library: readonly { name: string; toolType: ToolType; diameter: number }[],
): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  const n = norm(item.name);
  return library.some(
    (t) => t.toolType === item.toolType && Math.abs(t.diameter - item.diameter) <= 0.001 && norm(t.name) === n,
  );
}

/**
 * The T-number each imported tool gets. With `autoAssign`, the next free numbers
 * in order. Without it, the file's own number where no library tool and no
 * earlier tool in this import has it, else the next free one: an import never
 * makes two tools share a number. A tool the file left unnumbered stays so.
 */
export function assignImportNumbers(
  items: readonly { originalNumber?: number }[],
  library: readonly { number?: number }[],
  autoAssign: boolean,
): (number | undefined)[] {
  const taken = new Set<number>();
  for (const t of library) if (typeof t.number === "number") taken.add(t.number);
  let next = 1;
  const nextFree = (): number => {
    while (taken.has(next)) next++;
    taken.add(next);
    return next;
  };
  return items.map((it) => {
    if (autoAssign) return nextFree();
    const n = it.originalNumber;
    if (n === undefined) return undefined;
    if (!taken.has(n)) {
      taken.add(n);
      return n;
    }
    return nextFree();
  });
}
