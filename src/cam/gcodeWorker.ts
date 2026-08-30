/**
 * Off-main-thread G-code generation.
 *
 * A relief program can run to tens of seconds and 10s of MB on the main thread;
 * the flip/inlay/rotary routers are routed through here too so every export path
 * stays off the main thread. This worker reconstructs the document (which
 * carries embedded images as base64) plus the exact op list and options,
 * generates the requested program(s), and posts the result back. See
 * gcodeWorkerClient.ts.
 */

import { initBundledFonts } from "../core/fontManager";
import { applyFile, type RcamFile } from "../io/fileio";
import { CADDocument } from "../model/document";
import { generateFlipPrograms } from "./flip";
import { estimateOpSeconds, generateGCode, generateInlayPrograms, type GCodeOptions } from "./gcode";
import { generateRotaryProgram } from "./klein";
import type { CAMOperation } from "./types";

type Kind = "gcode" | "flip" | "inlay" | "rotary" | "estimate";

interface GcodeRequest {
  seq: number;
  kind: Kind;
  file: RcamFile;
  opsJson?: string;
  optsJson: string;
}

interface WorkerScope {
  onmessage: ((e: MessageEvent<GcodeRequest>) => void) | null;
  postMessage(message: unknown): void;
}

const scope = self as unknown as WorkerScope;

let fontsReady: Promise<void> | null = null;
function ensureFonts(): Promise<void> {
  if (!fontsReady) fontsReady = initBundledFonts();
  return fontsReady;
}

scope.onmessage = async (e) => {
  const { seq, kind, file, opsJson, optsJson } = e.data;
  try {
    await ensureFonts();
    const doc = new CADDocument({ width: 1, height: 1 });
    applyFile(doc, file);
    const opts = JSON.parse(optsJson) as GCodeOptions;
    const ops = opsJson ? (JSON.parse(opsJson) as CAMOperation[]) : undefined;

    let result: unknown;
    if (kind === "gcode") result = generateGCode(ops!, doc, opts);
    else if (kind === "flip") result = generateFlipPrograms(doc, opts);
    else if (kind === "inlay") result = generateInlayPrograms(ops!, doc, opts);
    else if (kind === "rotary") result = generateRotaryProgram(doc, opts);
    else if (kind === "estimate") {
      // `seconds: null` on failure, never 0: a generator that threw must leave
      // the card's "⏱ …" placeholder alone. Reporting 0 renders as "⏱ ~0 s",
      // which is a confident claim that the op is free — the one answer worse
      // than no answer on a screen the operator reads before cutting.
      result = (ops ?? []).map((op) => {
        try {
          return { id: op.id, seconds: estimateOpSeconds(op, doc, opts) };
        } catch {
          return { id: op.id, seconds: null };
        }
      });
    }

    scope.postMessage({ seq, result });
  } catch (err) {
    scope.postMessage({ seq, error: err instanceof Error ? err.message : String(err) });
  }
};

