/**
 * Routers someone can pick in Machine Settings so the bed travel fills itself in.
 *
 * The bed travel stays something the OWNER tells us (core/prefs.ts `getBed`):
 * picking a machine is that telling, and the two numbers it fills stay editable
 * and are saved only when the dialog is. The list itself is the maintainer's
 * (cnc_routers_work_areas_v2.csv, 2026-12-19), copied here by script, not by hand.
 *
 * X and Y are the machine's own axes, in the order its maker lists them, NOT
 * "short side first": the pre-flight check compares a job's X span with X and its
 * Y span with Y (cam/lint.ts `checkBedTravel`), so swapping them would call a job
 * that fits "impossible on this machine". Makers differ on which axis is the long
 * one, which is why both orders appear below.
 *
 * Checked against makers' pages 2026-12-19: Shapeoko 5 Pro 4x4 (48.7 × 48.7 in)
 * and AltMill 4x8 (1265 × 2640 mm) agree. The Onefinity Elite Foreman row was
 * 49 × 49⅛ in in the list, LARGER than Onefinity's published 48⅛ × 48½ in, which
 * is the unsafe direction for a fit check, so it carries Onefinity's figures. The
 * rest are as listed; the dialog says to check them against the machine.
 *
 * `zMM` and `note` are not read yet. They are kept because they came with the
 * list and a Z-clearance check would want them.
 */

/** Groups shown in the picker, smallest machines first. */
export const MACHINE_PRESET_CATEGORIES = [
  "tabletop",
  "benchtop",
  "prosumer",
  "fullSheet",
  "commercial",
] as const;
export type MachinePresetCategory = (typeof MACHINE_PRESET_CATEGORIES)[number];

export interface MachinePreset {
  /** Stable: it is what Machine Settings remembers. Never renumber or rename. */
  id: string;
  category: MachinePresetCategory;
  make: string;
  model: string;
  /** Travel in the machine's X, mm. */
  xMM: number;
  /** Travel in the machine's Y, mm. */
  yMM: number;
  /** Z travel or gantry clearance, mm, where the list gave one (see `note`). */
  zMM?: number;
  note?: string;
}

export const MACHINE_PRESETS: readonly MachinePreset[] = [
  {
    id: "twotrees-ttc3018-pro",
    category: "tabletop",
    make: "TwoTrees",
    model: "TTC3018 Pro",
    xMM: 300,
    yMM: 180,
    zMM: 45,
  },
  {
    id: "sainsmart-genmitsu-3018-prover-v2",
    category: "tabletop",
    make: "SainSmart",
    model: "Genmitsu 3018-PROVer V2",
    xMM: 284,
    yMM: 180,
    zMM: 40,
  },
  {
    id: "vevor-300w-3-axis",
    category: "tabletop",
    make: "VEVOR",
    model: "300W 3-Axis",
    xMM: 400,
    yMM: 400,
    zMM: 60,
  },
  {
    id: "vevor-100w-3-axis",
    category: "tabletop",
    make: "VEVOR",
    model: "100W 3-Axis",
    xMM: 400,
    yMM: 400,
    zMM: 95,
  },
  {
    id: "sainsmart-genmitsu-4040-pro",
    category: "tabletop",
    make: "SainSmart",
    model: "Genmitsu 4040-PRO",
    xMM: 400,
    yMM: 400,
    zMM: 84,
  },
  {
    id: "sainsmart-genmitsu-proverxl-4030",
    category: "tabletop",
    make: "SainSmart",
    model: "Genmitsu PROVerXL 4030",
    xMM: 400,
    yMM: 300,
    zMM: 110,
  },
  {
    id: "wattsan-0404-mini",
    category: "tabletop",
    make: "Wattsan",
    model: "0404 mini",
    xMM: 400,
    yMM: 400,
    zMM: 100,
    note: "Z is gantry clearance",
  },
  {
    id: "wattsan-0609-mini",
    category: "benchtop",
    make: "Wattsan",
    model: "0609 mini",
    xMM: 900,
    yMM: 600,
    zMM: 100,
    note: "Z is gantry clearance",
  },
  {
    id: "itech-k6090t",
    category: "benchtop",
    make: "iTECH",
    model: "K6090T",
    xMM: 600,
    yMM: 900,
    zMM: 150,
  },
  {
    id: "itech-k6090z-high-z",
    category: "benchtop",
    make: "iTECH",
    model: "K6090Z (High Z)",
    xMM: 600,
    yMM: 900,
    zMM: 250,
  },
  {
    id: "itech-k60120z",
    category: "benchtop",
    make: "iTECH",
    model: "K60120Z",
    xMM: 600,
    yMM: 1245,
    zMM: 250,
  },
  {
    id: "sainsmart-proverxl-4x4",
    category: "benchtop",
    make: "SainSmart",
    model: "PROVerXL 4x4",
    xMM: 1300,
    yMM: 1300,
  },
  {
    id: "itech-k30mt-q-series",
    category: "benchtop",
    make: "iTECH",
    model: "K30MT Q Series",
    xMM: 1200,
    yMM: 1200,
    zMM: 200,
  },
  {
    id: "quick-cnc-kk-1325",
    category: "fullSheet",
    make: "Quick CNC",
    model: "KK-1325",
    xMM: 1300,
    yMM: 2500,
  },
  {
    id: "tigertec-tr408-4x8",
    category: "fullSheet",
    make: "TigerTec",
    model: "TR408 (4x8)",
    xMM: 1300,
    yMM: 2500,
    zMM: 200,
  },
  {
    id: "elephmax-1325-atc",
    category: "fullSheet",
    make: "Elephmax",
    model: "1325 ATC",
    xMM: 1300,
    yMM: 2500,
  },
  {
    id: "senyo-sym1325-4r",
    category: "fullSheet",
    make: "SENYO",
    model: "SYM1325-4R",
    xMM: 1300,
    yMM: 2500,
    zMM: 200,
  },
  {
    id: "tigertec-tr510-5x10",
    category: "fullSheet",
    make: "TigerTec",
    model: "TR510 (5x10)",
    xMM: 1550,
    yMM: 3050,
    zMM: 200,
  },
  {
    id: "sienci-labs-altmill-mk2-2x4",
    category: "prosumer",
    make: "Sienci Labs",
    model: "AltMill MK2 2x4",
    xMM: 635,
    yMM: 1245,
    zMM: 140,
  },
  {
    id: "sienci-labs-altmill-mk2-4x4",
    category: "prosumer",
    make: "Sienci Labs",
    model: "AltMill MK2 4x4",
    xMM: 1245,
    yMM: 1245,
    zMM: 140,
  },
  {
    id: "sienci-labs-altmill-4x8",
    category: "prosumer",
    make: "Sienci Labs",
    model: "AltMill 4x8",
    xMM: 1265,
    yMM: 2640,
    zMM: 210,
  },
  {
    id: "onefinity-gen-2-elite-woodworker",
    category: "prosumer",
    make: "Onefinity",
    model: "Gen 2 Elite Woodworker",
    xMM: 838,
    yMM: 838,
    zMM: 165,
    note: "Z-20 travel",
  },
  {
    id: "onefinity-gen-2-elite-journeyman",
    category: "prosumer",
    make: "Onefinity",
    model: "Gen 2 Elite Journeyman",
    xMM: 1245,
    yMM: 838,
    zMM: 165,
    note: "Z-20 travel",
  },
  {
    id: "onefinity-gen-2-elite-foreman",
    category: "prosumer",
    make: "Onefinity",
    model: "Gen 2 Elite Foreman",
    xMM: 1222,
    yMM: 1232,
    zMM: 165,
    note: "Z-20 travel",
  },
  {
    id: "carbide-3d-shapeoko-5-1-pro-2x2",
    category: "prosumer",
    make: "Carbide 3D",
    model: "Shapeoko 5.1 Pro (2x2)",
    xMM: 623,
    yMM: 623,
    zMM: 155,
    note: "4 in clearance w/ hybrid table",
  },
  {
    id: "carbide-3d-shapeoko-5-1-pro-4x2",
    category: "prosumer",
    make: "Carbide 3D",
    model: "Shapeoko 5.1 Pro (4x2)",
    xMM: 1237,
    yMM: 623,
    zMM: 155,
    note: "4 in clearance w/ hybrid table",
  },
  {
    id: "carbide-3d-shapeoko-5-1-pro-4x4",
    category: "prosumer",
    make: "Carbide 3D",
    model: "Shapeoko 5.1 Pro (4x4)",
    xMM: 1237,
    yMM: 1237,
    zMM: 155,
    note: "4 in clearance w/ hybrid table",
  },
  {
    id: "carbide-3d-shapeoko-3-standard",
    category: "prosumer",
    make: "Carbide 3D",
    model: "Shapeoko 3 Standard",
    xMM: 406,
    yMM: 406,
  },
  {
    id: "carbide-3d-shapeoko-3-xl",
    category: "prosumer",
    make: "Carbide 3D",
    model: "Shapeoko 3 XL",
    xMM: 406,
    yMM: 838,
  },
  {
    id: "carbide-3d-shapeoko-3-xxl",
    category: "prosumer",
    make: "Carbide 3D",
    model: "Shapeoko 3 XXL",
    xMM: 838,
    yMM: 838,
  },
  {
    id: "foxalien-xe-pro",
    category: "prosumer",
    make: "FoxAlien",
    model: "XE-PRO",
    xMM: 400,
    yMM: 400,
    zMM: 95,
  },
  {
    id: "foxalien-xe-ultra",
    category: "prosumer",
    make: "FoxAlien",
    model: "XE-Ultra",
    xMM: 840,
    yMM: 840,
    zMM: 120,
  },
  {
    id: "avid-cnc-pro4896-4x8",
    category: "commercial",
    make: "Avid CNC",
    model: "PRO4896 (4x8)",
    xMM: 1257,
    yMM: 2508,
    zMM: 203,
    note: "12 in Z travel option available",
  },
  {
    id: "shopbot-prs5-alpha-48-48-4x4",
    category: "commercial",
    make: "ShopBot",
    model: "PRS5 Alpha 48-48 (4x4)",
    xMM: 1420,
    yMM: 1245,
    zMM: 200,
    note: "8, 14, or 26 in Z travel options",
  },
  {
    id: "shopbot-prs5-alpha-96-48-4x8",
    category: "commercial",
    make: "ShopBot",
    model: "PRS5 Alpha 96-48 (4x8)",
    xMM: 2616,
    yMM: 1245,
    zMM: 200,
    note: "8, 14, or 26 in Z travel options",
  },
  {
    id: "shopbot-prs5-alpha-96-60-5x8",
    category: "commercial",
    make: "ShopBot",
    model: "PRS5 Alpha 96-60 (5x8)",
    xMM: 2616,
    yMM: 1550,
    zMM: 200,
    note: "8, 14, or 26 in Z travel options",
  },
  {
    id: "shopbot-prs5-alpha-120-60-5x10",
    category: "commercial",
    make: "ShopBot",
    model: "PRS5 Alpha 120-60 (5x10)",
    xMM: 3225,
    yMM: 1550,
    zMM: 200,
    note: "8, 14, or 26 in Z travel options",
  },
  {
    id: "shopbot-prs5-alpha-144-60-5x12",
    category: "commercial",
    make: "ShopBot",
    model: "PRS5 Alpha 144-60 (5x12)",
    xMM: 3835,
    yMM: 1550,
    zMM: 200,
    note: "8, 14, or 26 in Z travel options",
  },
  {
    id: "shopsabre-pro-404-4x4",
    category: "commercial",
    make: "ShopSabre",
    model: "PRO 404 (4x4)",
    xMM: 1524,
    yMM: 1270,
    zMM: 305,
    note: "12 in clearance / 16 in Z travel",
  },
  {
    id: "shopsabre-pro-510-5x10",
    category: "commercial",
    make: "ShopSabre",
    model: "PRO 510 (5x10)",
    xMM: 1829,
    yMM: 3175,
    zMM: 305,
    note: "12 in clearance / 16 in Z travel",
  },
  {
    id: "laguna-smartshop-i-maker-4x8",
    category: "commercial",
    make: "Laguna",
    model: "SmartShop i Maker (4x8)",
    xMM: 1245,
    yMM: 2464,
    zMM: 305,
    note: "12 in gantry clearance",
  },
  {
    id: "tekkaform-tekkcut-1325-4x8",
    category: "commercial",
    make: "Tekkaform",
    model: "Tekkcut 1325 (4x8)",
    xMM: 2500,
    yMM: 1300,
    zMM: 200,
  },
  {
    id: "cancam-c2-48lt-4x8",
    category: "commercial",
    make: "CanCam",
    model: "C2-48LT (4x8)",
    xMM: 1220,
    yMM: 2440,
    note: "Modular 4x8 working envelope",
  },
  {
    id: "cancam-c2-510atc-5x10",
    category: "commercial",
    make: "CanCam",
    model: "C2-510ATC (5x10)",
    xMM: 1524,
    yMM: 3048,
    note: "5x10 working envelope with ATC",
  },
  {
    id: "cwi-cabinetmaker-q4-9-4x9",
    category: "commercial",
    make: "CWI",
    model: "CabinetMaker Q4.9 (4x9)",
    xMM: 1220,
    yMM: 2743,
    note: "4x8, 4x9, 5x10 versions available",
  },
  {
    id: "cwi-cabinetmaker-hd-5x10",
    category: "commercial",
    make: "CWI",
    model: "CabinetMaker HD (5x10)",
    xMM: 1524,
    yMM: 3048,
    note: "9-spindle drill head, rotary ATC",
  },
  {
    id: "biesse-rover-industrial",
    category: "commercial",
    make: "Biesse",
    model: "Rover (Industrial)",
    xMM: 2700,
    yMM: 1250,
    zMM: 100,
    note: "100 mm workable thickness",
  },
];

/** The preset with this id, or null. */
export function machinePreset(id: string | null | undefined): MachinePreset | null {
  if (!id) return null;
  return MACHINE_PRESETS.find((p) => p.id === id) ?? null;
}

/** What the picker shows for a preset: "Make Model". */
export function machinePresetLabel(p: MachinePreset): string {
  return `${p.make} ${p.model}`;
}
