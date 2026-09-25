import { afterEach, describe, expect, it, vi } from "vitest";
import { CADDocument } from "../src/model/document";

/**
 * A worker that never replies and then dies — as one does when its module
 * fails to load, or throws outside its own try/catch. The client used to wait
 * on it forever: "Rendering preview…" stuck, and the fallback never ran.
 */
class DyingWorker extends EventTarget {
  static last: DyingWorker | null = null;
  static created = 0;
  terminated = false;
  constructor() {
    super();
    DyingWorker.last = this;
    DyingWorker.created++;
  }
  postMessage(): void {
    queueMicrotask(() => this.dispatchEvent(new Event("error")));
  }
  terminate(): void {
    this.terminated = true;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  DyingWorker.created = 0;
});

describe("worker clients fail instead of hanging when the worker dies", () => {
  it("3-D preview rasterizer rejects, and the next call gets a fresh worker", async () => {
    vi.stubGlobal("Worker", DyingWorker);
    const { rasterizeStockInWorker } = await import("../src/cam/rasterWorkerClient");
    const doc = new CADDocument({ width: 90, height: 50 });
    await expect(rasterizeStockInWorker(doc, [])).rejects.toThrow(/Preview worker/);
    expect(DyingWorker.last?.terminated).toBe(true);
    await expect(rasterizeStockInWorker(doc, [])).rejects.toThrow(/Preview worker/);
    expect(DyingWorker.created).toBe(2);
  });

  it("G-code generator rejects", async () => {
    vi.stubGlobal("Worker", DyingWorker);
    const { generateGCodeInWorker } = await import("../src/cam/gcodeWorkerClient");
    await expect(generateGCodeInWorker(new CADDocument({ width: 90, height: 50 }), [], {})).rejects.toThrow(
      /G-code worker/,
    );
  });
});
