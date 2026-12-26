/**
 * Main-thread client for the worker that works out what a job cuts. See rasterWorker.ts.
 */

import { serializeDoc } from "../io/fileio";
import type { CADDocument } from "../model/document";
import type { HeightMap, RasterEventSpec } from "./stockRasterizer";
import type { CAMOperation } from "./types";

/** What a job leaves of its stock, and every cut that made it so, in order. */
export interface RasterTimeline {
  hm: HeightMap;
  specs: RasterEventSpec[];
}

type RasterResponse = { seq: number } & (
  | { error: string }
  | ({ error?: undefined; data: ArrayBuffer; specs?: RasterEventSpec[] } & Omit<HeightMap, "data">)
);

let worker: Worker | null = null;
let nextSeq = 0;
/** Rejecters for requests still in flight, so a dead worker fails them all. */
const pending = new Set<(err: Error) => void>();

function getWorker(): Worker {
  if (!worker) {
    const w = new Worker(new URL("./rasterWorker.ts", import.meta.url), { type: "module" });
    // A worker that fails to load, or throws outside its own try/catch, posts
    // no reply. Without this every caller's promise hung forever — the
    // "Rendering preview…" label stuck and the synchronous fallback never ran.
    const fail = (ev: Event): void => {
      if (worker === w) worker = null; // the next request gets a fresh worker
      w.terminate();
      const msg = (ev as ErrorEvent).message || "worker failed"; // no ErrorEvent global in every host
      const err = new Error(`Preview worker: ${msg}`);
      for (const reject of [...pending]) reject(err);
    };
    w.addEventListener("error", fail);
    w.addEventListener("messageerror", fail);
    worker = w;
  }
  return worker;
}

/**
 * Rasterize `ops` against `doc` in the worker, transferring the height-field buffer
 * back. The worker reconstructs the document from its serialized form, so the
 * document itself never crosses the thread boundary as live objects.
 */
function ask(doc: CADDocument, ops: CAMOperation[], record: boolean): Promise<RasterTimeline> {
  const file = serializeDoc(doc, "preview");
  const opsJson = JSON.stringify(ops);
  const seq = ++nextSeq;
  const w = getWorker();

  return new Promise((resolve, reject) => {
    const settle = (): void => {
      w.removeEventListener("message", onMessage);
      pending.delete(onFail);
    };
    const onFail = (err: Error): void => {
      settle();
      reject(err);
    };
    const onMessage = (e: MessageEvent<RasterResponse>): void => {
      if (e.data.seq !== seq) return;
      settle();
      if (e.data.error !== undefined) {
        reject(new Error(e.data.error));
        return;
      }
      const { seq: _, error: __, data, specs = [], ...rest } = e.data;
      resolve({ hm: { ...rest, data: new Float32Array(data) }, specs });
    };
    w.addEventListener("message", onMessage);
    pending.add(onFail);
    w.postMessage({ seq, file, opsJson, record });
  });
}

/** What `ops` leave of the stock. */
export async function rasterizeStockInWorker(
  doc: CADDocument,
  ops: CAMOperation[],
): Promise<HeightMap> {
  return (await ask(doc, ops, false)).hm;
}

/** The same with every cut, for playing the job (cutPlayback.ts). */
export function recordCutsInWorker(
  doc: CADDocument,
  ops: CAMOperation[],
): Promise<RasterTimeline> {
  return ask(doc, ops, true);
}
