import type { ToolDef, ToolType } from "../cam/types";
import type { Unit } from "../core/units";

export interface FusionImportItem {
  id: string;
  name: string;
  toolType: ToolType;
  diameter: number; // mm
  vAngle?: number;
  tipDiameter?: number; // mm
  tipAngle?: number;
  feedrate: number; // mm/min
  plungeRate: number; // mm/min
  spindleSpeed: number; // rpm
  safeZ: number; // mm
  unit: Unit;
  flutes?: number;
  originalType: string;
  productId?: string;
  vendor?: string;
  originalNumber?: number;
}

/**
 * Decompress a deflate-raw byte buffer using standard Web Streams DecompressionStream.
 */
async function decompressDeflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream !== "undefined") {
    const ds = new DecompressionStream("deflate-raw");
    const writer = ds.writable.getWriter();
    // In some environments, passing a detached or shared ArrayBuffer can throw, so copy if necessary.
    const slice = bytes.slice();
    writer.write(slice);
    writer.close();
    const chunks: Uint8Array[] = [];
    const reader = ds.readable.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) chunks.push(value);
    }
    const total = chunks.reduce((acc, c) => acc + c.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }
  throw new Error("DecompressionStream is not supported in this environment");
}

/**
 * Extract text files from a ZIP archive buffer.
 */
export async function unzipTextArchive(
  buffer: ArrayBuffer | Uint8Array,
): Promise<Record<string, string>> {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const files: Record<string, string> = {};
  const decoder = new TextDecoder("utf-8");

  let p = 0;
  while (p + 30 <= bytes.length) {
    const sig = view.getUint32(p, true);
    if (sig === 0x04034b50) {
      // Local file header
      const compMethod = view.getUint16(p + 8, true);
      const compSize = view.getUint32(p + 18, true);
      const fnLen = view.getUint16(p + 26, true);
      const extraLen = view.getUint16(p + 28, true);

      const fnStart = p + 30;
      const fnEnd = fnStart + fnLen;
      if (fnEnd > bytes.length) break;

      const filename = decoder.decode(bytes.subarray(fnStart, fnEnd));
      const dataStart = fnEnd + extraLen;
      const dataEnd = dataStart + compSize;
      if (dataEnd > bytes.length) break;

      const compData = bytes.subarray(dataStart, dataEnd);
      if (compMethod === 0) {
        files[filename] = decoder.decode(compData);
      } else if (compMethod === 8) {
        const uncompressed = await decompressDeflateRaw(compData);
        files[filename] = decoder.decode(uncompressed);
      }

      p = dataEnd;
    } else if (sig === 0x02014b50 || sig === 0x06054b50) {
      // Reached Central Directory or EOCD
      break;
    } else {
      p++;
    }
  }

  return files;
}

/**
 * Parse raw Fusion 360 tool geometry and properties into a normalized FusionImportItem.
 */
export function convertFusionTool(raw: any, index: number): FusionImportItem | null {
  if (!raw || typeof raw !== "object") return null;

  const g = raw.geometry || {};
  const rawUnit = String(raw.unit || "").toLowerCase();
  const isInch = rawUnit === "inches" || rawUnit === "in" || rawUnit === "inch";
  const unitScale = isInch ? 25.4 : 1.0;
  const toolUnit: Unit = isInch ? "in" : "mm";

  const rawType = String(raw.type || "").toLowerCase();
  let toolType: ToolType = "end-mill";
  let vAngle: number | undefined;
  let tipDiameter: number | undefined;
  let tipAngle: number | undefined;

  if (rawType.includes("ball end mill") || rawType === "ball-nose") {
    toolType = "ball-nose";
  } else if (
    rawType.includes("chamfer") ||
    rawType.includes("engrav") ||
    rawType.includes("v-bit") ||
    rawType.includes("counter sink")
  ) {
    toolType = "v-bit";
    const ta = typeof g.TA === "number" && g.TA > 0 ? g.TA * 2 : undefined;
    vAngle = ta ?? (typeof g.SIG === "number" && g.SIG > 0 ? g.SIG : 90);
    const tipD = (g["tip-diameter"] ?? g.tipDiameter ?? 0) as number;
    tipDiameter = tipD > 0 ? tipD * unitScale : 0;
  } else if (rawType.includes("tapered")) {
    if (typeof g.RE === "number" && g.RE > 0) {
      toolType = "tapered-ball-nose";
      tipDiameter = g.RE * 2 * unitScale;
      vAngle = typeof g.TA === "number" ? g.TA * 2 : 0;
    } else if (typeof g.TA === "number" && g.TA > 0) {
      toolType = "v-bit";
      vAngle = g.TA * 2;
      const tipD = (g["tip-diameter"] ?? g.tipDiameter ?? 0) as number;
      tipDiameter = tipD > 0 ? tipD * unitScale : 0;
    } else {
      toolType = "end-mill";
    }
  } else if (rawType.includes("drill")) {
    toolType = "drill";
    tipAngle = typeof g.SIG === "number" && g.SIG > 0 ? g.SIG : 118;
  } else {
    // Other types: radius mill, dovetail mill, slot mill, flat end mill, form mill
    if (
      typeof g.RE === "number" &&
      typeof g.DC === "number" &&
      g.RE > 0 &&
      g.RE >= g.DC / 2 - 1e-4
    ) {
      toolType = "ball-nose";
    } else {
      toolType = "end-mill";
    }
  }

  const rawDiameter = typeof g.DC === "number" ? g.DC : 0;
  const diameter = rawDiameter > 0 ? rawDiameter * unitScale : 3.175;

  // Feeds and speeds from cutting-data preset (if available)
  let feedrate = 1000;
  let plungeRate = 300;
  let spindleSpeed = 18000;

  if (Array.isArray(raw["cutting-data"]) && raw["cutting-data"].length > 0) {
    const cd =
      raw["cutting-data"].find(
        (c: any) =>
          c && (c["cutting-feedrate"] > 0 || c["spindle-speed"] > 0 || c["plunge-feedrate"] > 0),
      ) || raw["cutting-data"][0];

    if (cd) {
      if (typeof cd["spindle-speed"] === "number" && cd["spindle-speed"] > 0) {
        spindleSpeed = Math.round(cd["spindle-speed"]);
      }
      if (typeof cd["cutting-feedrate"] === "number" && cd["cutting-feedrate"] > 0) {
        feedrate = cd["cutting-feedrate"] * (isInch ? 25.4 : 1.0);
      }
      if (typeof cd["plunge-feedrate"] === "number" && cd["plunge-feedrate"] > 0) {
        plungeRate = cd["plunge-feedrate"] * (isInch ? 25.4 : 1.0);
      }
    }
  }

  const rawDesc = String(raw.description || "").trim();
  const vendor = raw.vendor ? String(raw.vendor).trim() : undefined;
  const productId = raw["product-id"] ? String(raw["product-id"]).trim() : undefined;

  let name = rawDesc;
  if (!name) {
    const dimStr = isInch ? `${rawDiameter}"` : `${diameter.toFixed(2).replace(/\.?0+$/, "")}mm`;
    name = [vendor, productId, dimStr, rawType || "Tool"].filter(Boolean).join(" ");
  }

  const originalNumber =
    raw["post-process"] &&
    typeof raw["post-process"].number === "number" &&
    raw["post-process"].number > 0
      ? raw["post-process"].number
      : undefined;

  return {
    id: `fusion-import-${Date.now()}-${index}`,
    name,
    toolType,
    diameter,
    vAngle,
    tipDiameter,
    tipAngle,
    feedrate,
    plungeRate,
    spindleSpeed,
    safeZ: 5,
    unit: toolUnit,
    flutes: typeof g.NOF === "number" ? g.NOF : undefined,
    originalType: rawType || "unknown",
    productId,
    vendor,
    originalNumber,
  };
}

/**
 * Parse a Fusion 360 tool library from a binary buffer (.tools ZIP) or JSON string.
 */
export async function parseFusionTools(
  data: ArrayBuffer | Uint8Array | string,
): Promise<FusionImportItem[]> {
  let jsonString = "";

  if (typeof data === "string") {
    jsonString = data;
  } else {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    // Check if it starts with ZIP local header "PK\x03\x04"
    if (
      bytes.length >= 4 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x4b &&
      bytes[2] === 0x03 &&
      bytes[3] === 0x04
    ) {
      const files = await unzipTextArchive(bytes);
      const targetFile = files["tools.json"] || Object.keys(files).find((k) => k.endsWith(".json"));
      if (!targetFile) {
        throw new Error("No tools.json found in the .tools archive");
      }
      jsonString = targetFile;
    } else {
      // Assume raw JSON text in buffer
      jsonString = new TextDecoder("utf-8").decode(bytes);
    }
  }

  const parsed = JSON.parse(jsonString);
  const rawList: any[] = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.data)
      ? parsed.data
      : [];

  const items: FusionImportItem[] = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = convertFusionTool(rawList[i], i);
    if (item) items.push(item);
  }

  return items;
}

/**
 * Convert a selected FusionImportItem into a final ToolDef for the library.
 */
export function createToolDefFromImport(item: FusionImportItem, assignedNumber?: number): ToolDef {
  const def: ToolDef = {
    id: `tool-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: item.name,
    toolType: item.toolType,
    diameter: item.diameter,
    feedrate: Math.round(item.feedrate),
    plungeRate: Math.round(item.plungeRate),
    spindleSpeed: item.spindleSpeed,
    safeZ: item.safeZ,
    unit: item.unit,
  };

  if (assignedNumber !== undefined) {
    def.number = assignedNumber;
  } else if (item.originalNumber !== undefined) {
    def.number = item.originalNumber;
  }

  if (item.toolType === "v-bit" || item.toolType === "tapered-ball-nose") {
    if (item.vAngle !== undefined) def.vAngle = item.vAngle;
    if (item.tipDiameter !== undefined) def.tipDiameter = item.tipDiameter;
  }
  if (item.toolType === "drill" && item.tipAngle !== undefined) {
    def.tipAngle = item.tipAngle;
  }

  return def;
}
