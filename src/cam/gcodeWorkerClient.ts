/**
 * Main-thread client for the G-code generation worker. See gcodeWorker.ts.
 */

import type { FlipPrograms } from "./flip";
import type { GCodeOptions } from "./gcode";
import type { RotaryProgram } from "./klein";
import { serializeDoc } from "../io/fileio";
import type { CADDocument } from "../model/document";
import type { CAMOperation } from "./types";

type Kind = "gcode" | "flip" | "inlay" | "rotary";

interface GcodeResponse {
  seq: number;
  result?: unknown;
  error?: string;
}

let worker: Worker | null = null;
let nextSeq = 0;

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./gcodeWorker.ts", import.meta.url), { type: "module" });
  }
  return worker;
}

function request(
  kind: Kind,
  doc: CADDocument,
  opts: GCodeOptions,
  ops?: CAMOperation[],
): Promise<unknown> {
  const file = serializeDoc(doc, "export");
  const optsJson = JSON.stringify(opts);
  const opsJson = ops ? JSON.stringify(ops) : undefined;
  const seq = ++nextSeq;
  const w = getWorker();

  return new Promise<unknown>((resolve, reject) => {
    const onMessage = (e: MessageEvent<GcodeResponse>): void => {
      if (e.data.seq !== seq) return;
      w.removeEventListener("message", onMessage);
      if (e.data.error) {
        reject(new Error(e.data.error));
        return;
      }
      resolve(e.data.result);
    };
    w.addEventListener("message", onMessage);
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

export function generateFlipProgramsInWorker(doc: CADDocument, opts: GCodeOptions): Promise<FlipPrograms> {
  return request("flip", doc, opts) as Promise<FlipPrograms>;
}

export function generateInlayProgramsInWorker(
  doc: CADDocument,
  ops: CAMOperation[],
  opts: GCodeOptions,
): Promise<{ female: string; male: string }> {
  return request("inlay", doc, opts, ops) as Promise<{ female: string; male: string }>;
}

export function generateRotaryProgramInWorker(doc: CADDocument, opts: GCodeOptions): Promise<RotaryProgram> {
  return request("rotary", doc, opts) as Promise<RotaryProgram>;
}

