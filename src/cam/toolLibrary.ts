import type { ToolDef } from "./types";
import { StorageKeys } from "../core/storageKeys";

const STORAGE_KEY = StorageKeys.toolLibrary;

// Stable IDs so saved toolpaths survive a localStorage clear / re-seed.
const BUILTIN_DEFAULTS: ToolDef[] = [
  {
    id: "builtin-em-3175",
    number: 1,
    name: '1/8" End Mill',
    unit: "in",
    toolType: "end-mill",
    diameter: 3.175,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
  },
  {
    id: "builtin-em-635",
    number: 2,
    name: '1/4" End Mill',
    unit: "in",
    toolType: "end-mill",
    diameter: 6.35,
    feedrate: 1500,
    plungeRate: 400,
    spindleSpeed: 18000,
    safeZ: 5,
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

export function loadLibrary(): ToolDef[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return seedDefaults();
    const parsed = JSON.parse(raw) as ToolDef[];
    if (!Array.isArray(parsed)) return seedDefaults();
    // Merge any builtins that are missing (e.g. after a new builtin is added).
    let changed = false;
    for (const def of BUILTIN_DEFAULTS) {
      if (!parsed.find((t) => t.id === def.id)) {
        parsed.unshift(def);
        changed = true;
      }
    }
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
      if (t.number === undefined) {
        const seeded = BUILTIN_DEFAULTS.find((b) => b.id === t.id)?.number;
        if (seeded !== undefined) {
          t.number = seeded;
          changed = true;
        }
      }
    }
    if (changed) saveLibrary(parsed);
    return parsed;
  } catch {
    localStorage.removeItem(STORAGE_KEY);
    return seedDefaults();
  }
}

function seedDefaults(): ToolDef[] {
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

export function removeTool(id: string): void {
  saveLibrary(loadLibrary().filter((t) => t.id !== id));
}
