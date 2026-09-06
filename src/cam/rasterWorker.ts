/**
 * Off-main-thread stock rasterization for the 3-D preview.
 *
 * The relief/steep path (`toolContactField` + `steepSplit`) runs for seconds on a
 * fine relief; doing it here keeps the UI responsive. The main thread serializes
 * the document (which carries embedded images as base64) plus the exact op list,
 * and this worker reconstructs both, rasterizes, and transfers the height-field
 * buffer back (zero-copy).
 *
 * Two requests share the worker: the static preview (height field only) and the
 * toolpath timeline (height field + the ordered, serializable cut list the main
 * thread replays during ▶ Simulate, plus the base field when isolating one op).
 */

import { initBundledFonts } from "../core/fontManager";
import { applyFile, type RcamFile } from "../io/fileio";
import { CADDocument } from "../model/document";
import { rasterizeStock, type RasterEventSpec } from "./stockRasterizer";
import type { CAMOperation } from "./types";

interface RasterRequest {
  seq: number;
  file: RcamFile;
  opsJson?: string;
  simOpsJson?: string;
  baseOpsJson?: string;
}

/** The small slice of the worker scope this module needs (avoids the DOM/webworker lib clash). */
interface WorkerScope {
  onmessage: ((e: MessageEvent<RasterRequest>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;

let fontsReady: Promise<void> | null = null;
function ensureFonts(): Promise<void> {
  if (!fontsReady) fontsReady = initBundledFonts();
  return fontsReady;
}

scope.onmessage = async (e) => {
  const { seq, file } = e.data;
  try {
    await ensureFonts();
    const doc = new CADDocument({ width: 1, height: 1 });
    applyFile(doc, file);

    if (e.data.simOpsJson) {
      // Timeline: record the ordered cuts, and rasterize the base (preceding ops)
      // when isolating one toolpath. The specs are data-only, so they survive the
      // postMessage; the main thread rebuilds the closures via materializeEvents.
      const simOps = JSON.parse(e.data.simOpsJson) as CAMOperation[];
      const baseOps = e.data.baseOpsJson ? (JSON.parse(e.data.baseOpsJson) as CAMOperation[]) : [];
      const specs: RasterEventSpec[] = [];
      const hm = rasterizeStock(simOps, doc, specs);
      const buffers: Transferable[] = [hm.data.buffer as ArrayBuffer];
      let baseData: ArrayBuffer | null = null;
      if (baseOps.length > 0) {
        baseData = rasterizeStock(baseOps, doc).data.buffer as ArrayBuffer;
        buffers.push(baseData);
      }
      scope.postMessage(
        {
          seq,
          data: hm.data.buffer,
          gridW: hm.gridW,
          gridH: hm.gridH,
          stockW: hm.stockW,
          stockH: hm.stockH,
          stockT: hm.stockT,
          laser: hm.laser,
          cellMM: hm.cellMM,
          offX: hm.offX,
          offY: hm.offY,
          silentOpIds: hm.silentOpIds,
          specs,
          baseData,
        },
        buffers,
      );
      return;
    }

    const ops = JSON.parse(e.data.opsJson ?? "[]") as CAMOperation[];
    const hm = rasterizeStock(ops, doc);
    const buffer = hm.data.buffer as ArrayBuffer;
    scope.postMessage(
      {
        seq,
        data: buffer,
        gridW: hm.gridW,
        gridH: hm.gridH,
        stockW: hm.stockW,
        stockH: hm.stockH,
        stockT: hm.stockT,
        laser: hm.laser,
        cellMM: hm.cellMM,
        offX: hm.offX,
        offY: hm.offY,
        silentOpIds: hm.silentOpIds,
      },
      [buffer],
    );
  } catch (err) {
    scope.postMessage({ seq, error: err instanceof Error ? err.message : String(err) });
  }
};
