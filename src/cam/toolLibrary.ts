import type { ToolDef } from "./types";
import { StorageKeys } from "../core/storageKeys";

const STORAGE_KEY = StorageKeys.toolLibrary;
const REMOVED_BUILTINS_KEY = StorageKeys.toolLibraryRemovedBuiltins;

/** Built-in ids the user deleted. Never put back by `loadLibrary`. */
function removedBuiltins(): Set<string> {
  try {
    const raw = localStorage.getItem(REMOVED_BUILTINS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

// Stable IDs so saved toolpaths survive a localStorage clear / re-seed.
const BUILTIN_DEFAULTS: ToolDef[] = [
  {
    id: "builtin-em-3175",
    number: 1,
    name: '1/8" End Mill',
    unit: "in",
    toolType: "end-mill",
    diameter: 3.175,
    // 40 and 12 in/min, 0.2in: round in the tool's own unit (see INCH_ROUNDED).
    feedrate: 1016,
    plungeRate: 304.8,
    spindleSpeed: 18000,
    safeZ: 5.08,
  },
  {
    id: "builtin-em-635",
    number: 2,
    name: '1/4" End Mill',
    unit: "in",
    toolType: "end-mill",
    diameter: 6.35,
    // 60 and 16 in/min, 0.2in: round in the tool's own unit (see INCH_ROUNDED).
    feedrate: 1524,
    plungeRate: 406.4,
    spindleSpeed: 18000,
    safeZ: 5.08,
  },
  {
    id: "builtin-vbit-60",
    number: 3,
    name: "60° V-Bit",
    unit: "mm",
    toolType: "v-bit",
    diameter: 0.1,
    vAngle: 60,
    feedrate: 800,
    plungeRate: 200,
    spindleSpeed: 18000,
    safeZ: 5,
  },
  {
    id: "builtin-vbit-90",
    number: 4,
    name: "90° V-Bit",
    unit: "mm",
    toolType: "v-bit",
    diameter: 0.1,
    vAngle: 90,
    feedrate: 800,
    plungeRate: 200,
    spindleSpeed: 18000,
    safeZ: 5,
  },
  {
    id: "builtin-bn-3",
    number: 5,
    name: "3mm Ball Nose",
    unit: "mm",
    toolType: "ball-nose",
    diameter: 3,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
  },
  {
    id: "builtin-tbn-1",
    number: 6,
    name: "1mm Tapered Ball Nose",
    unit: "mm",
    toolType: "tapered-ball-nose",
    diameter: 6.35,
    tipDiameter: 1,
    vAngle: 6,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
  },
  {
    id: "builtin-drill-3",
    number: 7,
    name: "3mm Drill Bit",
    unit: "mm",
    toolType: "drill",
    diameter: 3,
    tipAngle: 118,
    feedrate: 600,
    plungeRate: 200,
    spindleSpeed: 3000,
    safeZ: 5,
  },
];

/**
 * The two inch built-ins were seeded with round METRIC numbers: 1000 mm/min,
 * 300, a 5 mm safe Z. A tool's rows read in its own unit, so the 1/8" end mill
 * showed 39.37 in/min and a 0.197in clearance, the converted-metric look the
 * inch seeding was written to end. It mattered little while only a hand-loaded
 * tool showed them; it is the first thing every new toolpath shows now that one
 * starts on a library tool. Rounded in inches, each moves under 2%.
 *
 * Migrated once (`toolLibraryInchFeedsRounded`), and only where the stored tool
 * still holds exactly the old seed: a feed someone typed is theirs.
 */
const INCH_ROUNDED: Record<string, { was: Pick<ToolDef, "feedrate" | "plungeRate" | "safeZ"> }> = {
  "builtin-em-3175": { was: { feedrate: 1000, plungeRate: 300, safeZ: 5 } },
  "builtin-em-635": { was: { feedrate: 1500, plungeRate: 400, safeZ: 5 } },
};

function roundInchBuiltins(tools: ToolDef[]): boolean {
  let changed = false;
  for (const t of tools) {
    const r = INCH_ROUNDED[t.id];
    const seed = BUILTIN_DEFAULTS.find((b) => b.id === t.id);
    if (!r || !seed) continue;
    if (t.feedrate !== r.was.feedrate || t.plungeRate !== r.was.plungeRate || t.safeZ !== r.was.safeZ) continue;
    t.feedrate = seed.feedrate;
    t.plungeRate = seed.plungeRate;
    t.safeZ = seed.safeZ;
    changed = true;
  }
  return changed;
}

export function loadLibrary(): ToolDef[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return seedDefaults();
    const parsed = JSON.parse(raw) as ToolDef[];
    if (!Array.isArray(parsed)) return seedDefaults();
    // Merge any builtins that are missing (e.g. after a new builtin is added).
    let changed = false;
    const removed = removedBuiltins();
    for (const def of BUILTIN_DEFAULTS) {
      if (!removed.has(def.id) && !parsed.find((t) => t.id === def.id)) {
        parsed.unshift(def);
        changed = true;
      }
    }
    // The T-number backfill below is a MIGRATION, run once: after it, a built-in
    // with no number is one the user cleared on purpose.
    const backfillNumbers = localStorage.getItem(StorageKeys.toolLibraryNumbersBackfilled) === null;
    // Backfill each tool's native unit: a builtin id inherits its seeded unit
    // (so the two imperial end mills stay imperial), anything else defaults to mm.
    for (const t of parsed) {
      if (!t.unit) {
        t.unit = BUILTIN_DEFAULTS.find((b) => b.id === t.id)?.unit ?? "mm";
        changed = true;
      }
      // Same rule for the T-number, and for the same reason: a builtin id gets
      // the number it was seeded with, so an existing library ends up coherent
      // out of the box. Tools the USER created stay unnumbered on purpose — the
      // app does not know which pocket their bits live in, and inventing an
      // answer is how two cutters end up sharing one number.
      if (backfillNumbers && t.number === undefined) {
        const seeded = BUILTIN_DEFAULTS.find((b) => b.id === t.id)?.number;
        if (seeded !== undefined) {
          t.number = seeded;
          changed = true;
        }
      }
    }
    const roundInch = localStorage.getItem(StorageKeys.toolLibraryInchFeedsRounded) === null;
    if (roundInch && roundInchBuiltins(parsed)) changed = true;
    if (changed) saveLibrary(parsed);
    if (backfillNumbers) localStorage.setItem(StorageKeys.toolLibraryNumbersBackfilled, "1");
    if (roundInch) localStorage.setItem(StorageKeys.toolLibraryInchFeedsRounded, "1");
    return parsed;
  } catch {
    localStorage.removeItem(STORAGE_KEY);
    return seedDefaults();
  }
}

function seedDefaults(): ToolDef[] {
  // A fresh library is seeded already numbered; there is nothing to backfill.
  localStorage.setItem(StorageKeys.toolLibraryNumbersBackfilled, "1");
  localStorage.setItem(StorageKeys.toolLibraryInchFeedsRounded, "1");
  saveLibrary(BUILTIN_DEFAULTS);
  return [...BUILTIN_DEFAULTS];
}

export function saveLibrary(tools: ToolDef[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(tools));
}

export function addTool(def: ToolDef): void {
  const tools = loadLibrary();
  const idx = tools.findIndex((t) => t.id === def.id);
  if (idx >= 0) tools[idx] = def;
  else tools.push(def);
  saveLibrary(tools);
}

/**
 * The lowest T-number no tool in `tools` already claims.
 *
 * Numbering from 1 and filling gaps is how a carousel is actually reloaded:
 * delete the tool in pocket 3 and pocket 3 is what falls free, so that is where
 * the next one goes. Seeding a new tool with this is the cheapest place to stop
 * a duplicate — before it is a job, before it is a program.
 */
export function nextFreeToolNumber(tools: ToolDef[]): number {
  const taken = new Set<number>();
  for (const t of tools) if (typeof t.number === "number") taken.add(t.number);
  let n = 1;
  while (taken.has(n)) n++;
  return n;
}

/**
 * T-numbers claimed by more than one tool, ascending.
 *
 * A T-number is a claim about which physical cutter is in the spindle: the post
 * emits `T... M6` (or the manual-change pause) only where the number CHANGES,
 * so two tools sharing one is an ambiguity the program has no way to express.
 * Caught here it is a rename; caught by `checkToolNumberCollision` it is
 * already a job that would run one cutter's pass with the other one fitted.
 *
 * Unnumbered tools are not duplicates of each other — `undefined` is "no slot
 * assigned yet", not a value two tools can collide on.
 */
export function duplicateToolNumbers(tools: ToolDef[]): number[] {
  const counts = new Map<number, number>();
  for (const t of tools) {
    if (typeof t.number !== "number") continue;
    counts.set(t.number, (counts.get(t.number) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, c]) => c > 1)
    .map(([n]) => n)
    .sort((a, b) => a - b);
}

/**
 * Delete tools by id. A built-in among them is remembered as deleted, so the
 * next `loadLibrary` does not put it back. Toolpaths are unaffected: an
 * operation keeps its own copy of the tool it was given.
 */
export function removeTools(ids: Iterable<string>): void {
  const gone = new Set(ids);
  const removed = removedBuiltins();
  for (const def of BUILTIN_DEFAULTS) if (gone.has(def.id)) removed.add(def.id);
  localStorage.setItem(REMOVED_BUILTINS_KEY, JSON.stringify([...removed]));
  saveLibrary(loadLibrary().filter((t) => !gone.has(t.id)));
}

export function removeTool(id: string): void {
  removeTools([id]);
}

/**
 * `tools` with every tool in `ids` moved, together and in their list order,
 * to just before the tool `beforeId` (`null` = the end). Dropping onto one of
 * the moved tools is a no-op. Pure: returns a new array.
 */
export function moveTools(tools: ToolDef[], ids: Iterable<string>, beforeId: string | null): ToolDef[] {
  const moving = new Set(ids);
  if (beforeId !== null && moving.has(beforeId)) return [...tools];
  const moved = tools.filter((t) => moving.has(t.id));
  const rest = tools.filter((t) => !moving.has(t.id));
  const at = beforeId === null ? rest.length : rest.findIndex((t) => t.id === beforeId);
  if (at < 0) return [...tools];
  return [...rest.slice(0, at), ...moved, ...rest.slice(at)];
}
