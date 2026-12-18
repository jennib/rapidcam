// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test } from "vitest";
import * as fs from "node:fs";
import {
  convertFusionTool,
  createToolDefFromImport,
  type FusionImportItem,
  parseFusionTools,
  unzipTextArchive,
} from "../src/io/fusionToolsImport";
import { makeZip } from "./support/makeZip";
import { zipStore } from "../src/io/zip";
import { closeAllModals } from "../src/ui/modal";
import { openToolImportDialog } from "../src/ui/toolImportDialog";
import { openToolLibraryDialog } from "../src/ui/toolLibraryDialog";
import type { ToolDef } from "../src/cam/types";

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
});
afterEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
});

test("converts flat end mill accurately", () => {
  const raw = {
    description: '1/4" Flat End Mill',
    type: "flat end mill",
    unit: "inches",
    geometry: {
      DC: 0.25,
      SFDM: 0.25,
      NOF: 2,
    },
    "post-process": { number: 3 },
    "cutting-data": [
      {
        "spindle-speed": 16000,
        "cutting-feedrate": 100, // in/min
        "plunge-feedrate": 30, // in/min
      },
    ],
  };

  const item = convertFusionTool(raw, 0);
  expect(item).not.toBeNull();
  expect(item!.name).toBe('1/4" Flat End Mill');
  expect(item!.toolType).toBe("end-mill");
  expect(item!.diameter).toBeCloseTo(6.35, 3);
  expect(item!.unit).toBe("in");
  expect(item!.spindleSpeed).toBe(16000);
  expect(item!.feedrate).toBeCloseTo(2540, 1);
  expect(item!.plungeRate).toBeCloseTo(762, 1);
  expect(item!.originalNumber).toBe(3);
});

test("converts chamfer / v-bit with taper angle and tip diameter", () => {
  const raw = {
    description: "60 Deg Engraving Bit",
    type: "chamfer mill",
    unit: "inches",
    geometry: {
      DC: 0.25,
      TA: 30, // 30 deg half-angle = 60 deg included
      "tip-diameter": 0.005,
    },
  };

  const item = convertFusionTool(raw, 0);
  expect(item).not.toBeNull();
  expect(item!.toolType).toBe("v-bit");
  expect(item!.vAngle).toBe(60);
  expect(item!.tipDiameter).toBeCloseTo(0.127, 3);
});

test("converts tapered mill with ball nose radius into tapered-ball-nose", () => {
  const raw = {
    description: "Tapered Carving Bit",
    type: "tapered mill",
    unit: "inches",
    geometry: {
      DC: 0.25,
      TA: 3.1, // half angle -> 6.2 deg included
      RE: 0.0156, // tip radius -> 0.0312 in tip diameter
    },
  };

  const item = convertFusionTool(raw, 0);
  expect(item).not.toBeNull();
  expect(item!.toolType).toBe("tapered-ball-nose");
  expect(item!.vAngle).toBeCloseTo(6.2, 2);
  expect(item!.tipDiameter).toBeCloseTo(0.0156 * 2 * 25.4, 3);
});

test("converts drill bit with tip angle", () => {
  const raw = {
    description: "3mm Drill",
    type: "drill",
    unit: "millimeters",
    geometry: {
      DC: 3,
      SIG: 135,
    },
  };

  const item = convertFusionTool(raw, 0);
  expect(item).not.toBeNull();
  expect(item!.toolType).toBe("drill");
  expect(item!.diameter).toBe(3);
  expect(item!.tipAngle).toBe(135);
  expect(item!.unit).toBe("mm");
});

test("parses JSON string directly", async () => {
  const json = JSON.stringify({
    version: 2,
    data: [
      {
        description: "Test Bit 1",
        type: "flat end mill",
        unit: "millimeters",
        geometry: { DC: 6 },
      },
      {
        description: "Test Bit 2",
        type: "ball end mill",
        unit: "millimeters",
        geometry: { DC: 4 },
      },
    ],
  });

  const items = await parseFusionTools(json);
  expect(items).toHaveLength(2);
  expect(items[0].name).toBe("Test Bit 1");
  expect(items[0].toolType).toBe("end-mill");
  expect(items[1].name).toBe("Test Bit 2");
  expect(items[1].toolType).toBe("ball-nose");
});

test("parses store-compressed ZIP archive with tools.json", async () => {
  const toolsJson = JSON.stringify({
    data: [
      {
        description: "Zipped 1/8 Endmill",
        type: "flat end mill",
        unit: "inches",
        geometry: { DC: 0.125 },
      },
    ],
  });

  const zipBytes = zipStore([{ name: "tools.json", data: toolsJson }]);
  const files = await unzipTextArchive(zipBytes);
  expect(files["tools.json"]).toBe(toolsJson);

  const items = await parseFusionTools(zipBytes);
  expect(items).toHaveLength(1);
  expect(items[0].name).toBe("Zipped 1/8 Endmill");
  expect(items[0].diameter).toBeCloseTo(3.175, 3);
});

test("createToolDefFromImport generates valid ToolDef", () => {
  const raw = {
    description: "V-Carve Bit",
    type: "chamfer mill",
    unit: "inches",
    geometry: { DC: 0.5, TA: 45, "tip-diameter": 0.01 },
  };
  const item = convertFusionTool(raw, 0)!;
  const toolDef = createToolDefFromImport(item, 7);

  expect(toolDef.name).toBe("V-Carve Bit");
  expect(toolDef.toolType).toBe("v-bit");
  expect(toolDef.vAngle).toBe(90);
  expect(toolDef.number).toBe(7);
  expect(toolDef.safeZ).toBe(5);
  expect(toolDef.unit).toBe("in");
});

test("parses real-world Amana Fusion .tools library if file exists on machine", async () => {
  const samplePath = "C:/Users/jenni/Downloads/Amana-Tool-Fusion-Master-02-17-2023.tools";
  if (!fs.existsSync(samplePath)) return;

  const buf = fs.readFileSync(samplePath);
  const items = await parseFusionTools(buf);

  expect(items.length).toBeGreaterThan(400);
  const types = new Set(items.map((i) => i.toolType));
  expect(types.has("end-mill")).toBe(true);
  expect(types.has("v-bit")).toBe(true);
  expect(types.has("ball-nose")).toBe(true);
  expect(types.has("tapered-ball-nose")).toBe(true);
});

test("openToolImportDialog lets user search, select, and import tools", () => {
  const items: FusionImportItem[] = [
    {
      id: "i1",
      name: "1/4 Upcut Endmill",
      toolType: "end-mill",
      diameter: 6.35,
      feedrate: 1500,
      plungeRate: 400,
      spindleSpeed: 18000,
      safeZ: 5,
      unit: "in",
      originalType: "flat end mill",
      productId: "46202",
    },
    {
      id: "i2",
      name: "60 Deg V-Bit",
      toolType: "v-bit",
      diameter: 6.35,
      vAngle: 60,
      tipDiameter: 0.1,
      feedrate: 1000,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: 5,
      unit: "in",
      originalType: "chamfer mill",
      productId: "45624",
    },
  ];

  let imported: ToolDef[] = [];
  openToolImportDialog({
    filename: "test.tools",
    items,
    currentLibrary: [],
    unit: "in",
    onImport: (tools) => {
      imported = tools;
    },
  });

  const dialog = document.querySelector(".tlib-import-dialog");
  expect(dialog).not.toBeNull();

  // Verify rows rendered
  const rows = dialog!.querySelectorAll("tbody tr");
  expect(rows.length).toBe(2);

  // Search filter
  const searchInput = dialog!.querySelector<HTMLInputElement>(".tlib-import-search")!;
  searchInput.value = "46202";
  searchInput.dispatchEvent(new Event("input"));

  const filteredRows = dialog!.querySelectorAll("tbody tr");
  expect(filteredRows.length).toBe(1);
  expect(filteredRows[0].textContent).toContain("1/4 Upcut Endmill");

  // Click import button
  const importBtn = [...dialog!.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.includes("Import"),
  )!;
  importBtn.click();

  expect(imported.length).toBe(2); // both were pre-selected
  expect(imported[0].name).toBe("1/4 Upcut Endmill");
  expect(imported[0].number).toBe(1);
  expect(imported[1].number).toBe(2);
});

test("openToolLibraryDialog filters tools via sidebar search", () => {
  openToolLibraryDialog("mm");
  const sidebar = document.querySelector(".tlib-sidebar");
  expect(sidebar).not.toBeNull();

  const searchInput = sidebar!.querySelector<HTMLInputElement>(".tlib-search-input");
  expect(searchInput).not.toBeNull();

  // Initially has built-in tools
  const initialItems = sidebar!.querySelectorAll(".tlib-list-item");
  expect(initialItems.length).toBeGreaterThan(0);

  // Filter for drill
  searchInput!.value = "drill";
  searchInput!.dispatchEvent(new Event("input"));

  const filteredItems = sidebar!.querySelectorAll(".tlib-list-item");
  expect(filteredItems.length).toBe(1);
  expect(filteredItems[0].textContent).toContain("Drill");
});

// A zip whose sizes come after the data (flag bit 3) has zeros in each local
// header. The old reader walked those headers and read every file as empty.
test("reads a deflated .tools archive written with a data descriptor", async () => {
  const toolsJson = JSON.stringify({
    data: [{ description: "Streamed 6 mm", type: "flat end mill", unit: "millimeters", geometry: { DC: 6 } }],
  });
  const zipBytes = makeZip([{ name: "tools.json", data: toolsJson, deflate: true, descriptor: true }]);
  const items = await parseFusionTools(zipBytes);
  expect(items.map((i) => [i.name, i.diameter])).toEqual([["Streamed 6 mm", 6]]);
});

test("an archive without tools.json uses its .json file's contents, not its name", async () => {
  const toolsJson = JSON.stringify({
    data: [{ description: "Renamed library", type: "flat end mill", unit: "millimeters", geometry: { DC: 3 } }],
  });
  const zipBytes = makeZip([{ name: "My Library.json", data: toolsJson, deflate: true }]);
  const items = await parseFusionTools(zipBytes);
  expect(items.map((i) => i.name)).toEqual(["Renamed library"]);
});

