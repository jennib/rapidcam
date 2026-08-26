/**
 * Main-thread client for the 3-D preview rasterization worker. See rasterWorker.ts.
 */

import { serializeDoc } from "../io/fileio";
import type { CADDocument } from "../model/document";
import type { HeightMap } from "./stockRasterizer";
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
      resolve({
        data: new Float32Array(e.data.data!),
        gridW: e.data.gridW!,
        gridH: e.data.gridH!,
        stockW: e.data.stockW!,
        stockH: e.data.stockH!,
        stockT: e.data.stockT!,
        laser: e.data.laser,
        cellMM: e.data.cellMM,
      });
    };
    w.addEventListener("message", onMessage);
    w.postMessage({ seq, file, opsJson });
  });
}
