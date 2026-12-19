/**
 * Main-thread client for the G-code generation worker. See gcodeWorker.ts.
 */

import type { FlipPrograms } from "./flip";
import { estimateNeedsImagePixels, type GCodeOptions } from "./gcode";
import type { ToolpathSegment } from "./gcodePath";
import type { RotaryProgram } from "./klein";
import { serializeDoc } from "../io/fileio";
import type { CADDocument } from "../model/document";
import type { CAMOperation } from "./types";

type Kind = "gcode" | "flip" | "inlay" | "rotary" | "estimate" | "backplot";

interface GcodeResponse {
  seq: number;
  result?: unknown;
  error?: string;
}

let worker: Worker | null = null;
let nextSeq = 0;
/** Rejecters for requests still in flight, so a dead worker fails them all. */
const pending = new Set<(err: Error) => void>();

function getWorker(): Worker {
  if (!worker) {
    const w = new Worker(new URL("./gcodeWorker.ts", import.meta.url), { type: "module" });
    // A worker that fails to load, or throws outside its own try/catch, posts
    // no reply; without this the caller's promise never settled. Same as
    // rasterWorkerClient.
    const fail = (ev: Event): void => {
      if (worker === w) worker = null; // the next request gets a fresh worker
      w.terminate();
      const msg = (ev as ErrorEvent).message || "worker failed"; // no ErrorEvent global in every host
      const err = new Error(`G-code worker: ${msg}`);
      for (const reject of [...pending]) reject(err);
    };
    w.addEventListener("error", fail);
    w.addEventListener("messageerror", fail);
    worker = w;
  }
  return worker;
}

function request(
  kind: Kind,
  doc: CADDocument,
  opts: GCodeOptions,
  ops?: CAMOperation[],
): Promise<unknown> {
  // Every export kind gets the faithful document. The estimate kind is the
  // exception, and it is the one that runs unprompted: it fires on a debounce
  // after ops change, so its serialization cost is paid during editing rather
  // than when the user asked for a program. Base64-ing the images dominates
  // that cost — a relief document measured 159ms here at 2000x2000 and 324ms at
  // 3000x3000, against 0.0ms without them (before the encode was cached; 20 ms
  // at 3000x3000 since) — and a mill relief past the card's budget, the
  // commonest reason a document HAS a big image, is quoted from a formula that
  // never reads them. See estimateNeedsImagePixels; a false negative costs a missing time,
  // not a wrong one.
  const embedImages =
    kind !== "estimate" || (ops ?? []).some((op) => estimateNeedsImagePixels(op, doc));
  const file = serializeDoc(doc, "export", { embedImages });
  const optsJson = JSON.stringify(opts);
  const opsJson = ops ? JSON.stringify(ops) : undefined;
  const seq = ++nextSeq;
  const w = getWorker();

  return new Promise<unknown>((resolve, reject) => {
    const settle = (): void => {
      w.removeEventListener("message", onMessage);
      pending.delete(onFail);
    };
    const onFail = (err: Error): void => {
      settle();
      reject(err);
    };
    const onMessage = (e: MessageEvent<GcodeResponse>): void => {
      if (e.data.seq !== seq) return;
      settle();
      if (e.data.error) {
        reject(new Error(e.data.error));
        return;
      }
      resolve(e.data.result);
    };
    w.addEventListener("message", onMessage);
    pending.add(onFail);
    w.postMessage({ seq, kind, file, opsJson, optsJson });
  });
}

export function generateGCodeInWorker(
  doc: CADDocument,
  ops: CAMOperation[],
  opts: GCodeOptions,
): Promise<string> {
  return request("gcode", doc, opts, ops) as Promise<string>;
}

export function generateFlipProgramsInWorker(
  doc: CADDocument,
  opts: GCodeOptions,
  /** Only these operations (by id); the whole document's when absent. */
  ops?: CAMOperation[],
): Promise<FlipPrograms> {
  return request("flip", doc, opts, ops) as Promise<FlipPrograms>;
}

export function generateInlayProgramsInWorker(
  doc: CADDocument,
  ops: CAMOperation[],
  opts: GCodeOptions,
): Promise<{ female: string; male: string }> {
  return request("inlay", doc, opts, ops) as Promise<{ female: string; male: string }>;
}

export function generateRotaryProgramInWorker(
  doc: CADDocument,
  opts: GCodeOptions,
  /** Only these operations (by id); the whole document's when absent. */
  ops?: CAMOperation[],
): Promise<RotaryProgram> {
  return request("rotary", doc, opts, ops) as Promise<RotaryProgram>;
}

export interface OpEstimateResult {
  id: string;
  /** Seconds, or null when that op's generator threw — see gcodeWorker.ts. */
  seconds: number | null;
}

/** Estimate a batch of ops' run times in the worker (which generates their G-code). */
export function estimateOpsInWorker(
  doc: CADDocument,
  ops: CAMOperation[],
  opts: GCodeOptions,
): Promise<OpEstimateResult[]> {
  return request("estimate", doc, opts, ops) as Promise<OpEstimateResult[]>;
}

export interface OpBackplotResult {
  id: string;
  /** G-code-frame XY polylines, or null when that op's generator threw — see gcodeWorker.ts. */
  segments: ToolpathSegment[] | null;
}

/**
 * Backplot a batch of ops for the 2-D canvas: the worker posts each program and
 * walks it into rapid/cut polylines.
 *
 * Note these come back in the G-CODE frame. The caller shifts them by
 * `resolveOrigin` — see `camBackplotManager.ts`, which is the only caller and
 * carries the reasoning.
 */
export function backplotOpsInWorker(
  doc: CADDocument,
  ops: CAMOperation[],
  opts: GCodeOptions,
): Promise<OpBackplotResult[]> {
  return request("backplot", doc, opts, ops) as Promise<OpBackplotResult[]>;
}
