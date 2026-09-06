/**
 * Main-thread client for the 3-D preview rasterization worker. See rasterWorker.ts.
 */

import { serializeDoc } from "../io/fileio";
import type { CADDocument } from "../model/document";
import type { HeightMap, RasterEventSpec } from "./stockRasterizer";
import type { CAMOperation } from "./types";

interface RasterResponse {
  seq: number;
  data?: ArrayBuffer;
  gridW?: number;
  gridH?: number;
  stockW?: number;
  stockH?: number;
  stockT?: number;
  laser?: boolean;
  cellMM?: number;
  offX?: number;
  offY?: number;
  silentOpIds?: string[];
  specs?: RasterEventSpec[];
  baseData?: ArrayBuffer | null;
  error?: string;
}

let worker: Worker | null = null;
let nextSeq = 0;

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./rasterWorker.ts", import.meta.url), { type: "module" });
  }
  return worker;
}

function toHeightMap(e: RasterResponse): HeightMap {
  return {
    data: new Float32Array(e.data!),
    gridW: e.gridW!,
    gridH: e.gridH!,
    stockW: e.stockW!,
    stockH: e.stockH!,
    stockT: e.stockT!,
    laser: e.laser,
    cellMM: e.cellMM,
    offX: e.offX,
    offY: e.offY,
    silentOpIds: e.silentOpIds,
  };
}

/**
 * Rasterize `ops` against `doc` in a worker, transferring the height-field buffer
 * back. The worker reconstructs the document from its serialized form, so the
 * document itself never crosses the thread boundary as live objects.
 */
export function rasterizeStockInWorker(doc: CADDocument, ops: CAMOperation[]): Promise<HeightMap> {
  const file = serializeDoc(doc, "preview");
  const opsJson = JSON.stringify(ops);
  const seq = ++nextSeq;
  const w = getWorker();

  return new Promise<HeightMap>((resolve, reject) => {
    const onMessage = (e: MessageEvent<RasterResponse>): void => {
      if (e.data.seq !== seq) return;
      w.removeEventListener("message", onMessage);
      if (e.data.error) {
        reject(new Error(e.data.error));
        return;
      }
      resolve(toHeightMap(e.data));
    };
    w.addEventListener("message", onMessage);
    w.postMessage({ seq, file, opsJson });
  });
}

/** The simulation timeline: the recorded cuts + the base field for an isolated op. */
export interface RasterTimeline {
  hm: HeightMap;
  specs: RasterEventSpec[];
  offX: number;
  offY: number;
  base: Float32Array | null;
}

/**
 * Record the ordered cut list for `simOps` in the worker (so a relief's
 * contact-field/steep split runs off the main thread), plus the base field for
 * `baseOps` when isolating one toolpath. The returned specs are data-only; call
 * `materializeEvents` to rebuild the closures on the main thread.
 */
export function rasterizeTimelineInWorker(
  doc: CADDocument,
  simOps: CAMOperation[],
  baseOps: CAMOperation[],
): Promise<RasterTimeline> {
  const file = serializeDoc(doc, "preview");
  const simOpsJson = JSON.stringify(simOps);
  const baseOpsJson = JSON.stringify(baseOps);
  const seq = ++nextSeq;
  const w = getWorker();

  return new Promise<RasterTimeline>((resolve, reject) => {
    const onMessage = (e: MessageEvent<RasterResponse>): void => {
      if (e.data.seq !== seq) return;
      w.removeEventListener("message", onMessage);
      if (e.data.error) {
        reject(new Error(e.data.error));
        return;
      }
      resolve({
        hm: toHeightMap(e.data),
        specs: e.data.specs ?? [],
        offX: e.data.offX ?? 0,
        offY: e.data.offY ?? 0,
        base: e.data.baseData ? new Float32Array(e.data.baseData) : null,
      });
    };
    w.addEventListener("message", onMessage);
    w.postMessage({ seq, file, simOpsJson, baseOpsJson });
  });
}
