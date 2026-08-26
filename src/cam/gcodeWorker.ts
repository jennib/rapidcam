/**
 * Off-main-thread G-code generation.
 *
 * A relief program can run to tens of seconds and 10s of MB on the main thread.
 * This worker reconstructs the document (which carries embedded images as
 * base64) plus the exact op list and options, generates the program, and posts
 * the resulting text back. See gcodeWorkerClient.ts.
 */

import { applyFile, type RcamFile } from "../io/fileio";
import { CADDocument } from "../model/document";
import { generateGCode, type GCodeOptions } from "./gcode";
import type { CAMOperation } from "./types";

interface GcodeRequest {
  seq: number;
  file: RcamFile;
  opsJson: string;
  optsJson: string;
}

interface WorkerScope {
  onmessage: ((e: MessageEvent<GcodeRequest>) => void) | null;
  postMessage(message: unknown): void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (e) => {
  const { seq, file, opsJson, optsJson } = e.data;
  try {
    const doc = new CADDocument({ width: 1, height: 1 });
    applyFile(doc, file);
    const ops = JSON.parse(opsJson) as CAMOperation[];
    const opts = JSON.parse(optsJson) as GCodeOptions;
    const gcode = generateGCode(ops, doc, opts);
    scope.postMessage({ seq, gcode });
  } catch (err) {
    scope.postMessage({ seq, error: err instanceof Error ? err.message : String(err) });
  }
};
