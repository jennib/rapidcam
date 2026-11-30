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
import {
  estimateOpSeconds,
  generateGCode,
  generateInlayPrograms,
  type GCodeOptions,
} from "./gcode";
import { parseGcodePath } from "./gcodePath";
import { generateRotaryProgram } from "./klein";
import type { CAMOperation } from "./types";

type Kind = "gcode" | "flip" | "inlay" | "rotary" | "estimate" | "backplot";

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

    // Flip and rotary build from the whole document. Given a subset (Send selected),
    // narrow the document to those operations by id so the program is exactly what
    // the whole-job path would post, minus the ops that were not chosen.
    if (ops && (kind === "flip" || kind === "rotary")) {
      const ids = new Set(ops.map((op) => op.id));
      doc.operations = doc.operations.filter((op) => ids.has(op.id));
    }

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
    } else if (kind === "backplot") {
      // The canvas backplot: post each op and walk its program into XY
      // polylines. Parsed HERE rather than on the main thread because the
      // program is the big object — a pocket on examples/clamped-toolplate.rcam
      // posts to 180k path points, and shipping the text back to be parsed
      // there would put both the transfer and the walk on the UI thread.
      //
      // `segments: null` on failure for the same reason `estimate` returns a
      // null time: a half-configured op must leave the canvas as it was, not
      // draw an empty path that reads as "this op cuts nothing".
      result = (ops ?? []).map((op) => {
        try {
          return { id: op.id, segments: parseGcodePath(generateGCode([op], doc, opts)).segments };
        } catch {
          return { id: op.id, segments: null };
        }
      });
    }

    scope.postMessage({ seq, result });
  } catch (err) {
    scope.postMessage({ seq, error: err instanceof Error ? err.message : String(err) });
  }
};
