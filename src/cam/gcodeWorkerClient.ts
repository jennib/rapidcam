/**
 * Main-thread client for the G-code generation worker. See gcodeWorker.ts.
 */

import { serializeDoc } from "../io/fileio";
import type { CADDocument } from "../model/document";
import type { GCodeOptions } from "./gcode";
import type { CAMOperation } from "./types";

interface GcodeResponse {
  seq: number;
  gcode?: string;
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

/**
 * Generate the program for `ops` against `doc` in a worker. The document and
 * options cross the thread boundary as plain JSON; the program text is posted
 * back as a string.
 */
export function generateGCodeInWorker(
  doc: CADDocument,
  ops: CAMOperation[],
  opts: GCodeOptions,
): Promise<string> {
  const file = serializeDoc(doc, "export");
  const opsJson = JSON.stringify(ops);
  const optsJson = JSON.stringify(opts);
  const seq = ++nextSeq;
  const w = getWorker();

  return new Promise<string>((resolve, reject) => {
    const onMessage = (e: MessageEvent<GcodeResponse>): void => {
      if (e.data.seq !== seq) return;
      w.removeEventListener("message", onMessage);
      if (e.data.error) {
        reject(new Error(e.data.error));
        return;
      }
      resolve(e.data.gcode!);
    };
    w.addEventListener("message", onMessage);
    w.postMessage({ seq, file, opsJson, optsJson });
  });
}
