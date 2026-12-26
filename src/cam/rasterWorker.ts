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
 * thread replays while a job plays).
 */

import { initBundledFonts } from "../core/fontManager";
import { applyFile, type RcamFile } from "../io/fileio";
import { CADDocument } from "../model/document";
import { rasterizeStock, type RasterEventSpec } from "./stockRasterizer";
import type { CAMOperation } from "./types";

interface RasterRequest {
  seq: number;
  file: RcamFile;
  opsJson: string;
  /** Hand back the ordered cuts too, for playing the job. */
  record?: boolean;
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

    const ops = JSON.parse(e.data.opsJson) as CAMOperation[];
    // Data only, so they survive the postMessage; the main thread rebuilds what
    // each one does via materializeEvents.
    const specs: RasterEventSpec[] | undefined = e.data.record ? [] : undefined;
    const { data, ...rest } = rasterizeStock(ops, doc, specs);
    const buffer = data.buffer as ArrayBuffer;
    scope.postMessage({ seq, data: buffer, ...rest, specs }, [buffer]);
  } catch (err) {
    scope.postMessage({ seq, error: err instanceof Error ? err.message : String(err) });
  }
};
