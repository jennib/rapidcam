import { vi } from "vitest";
import type { CADDocument } from "../../src/model/document";
import { DesignTreePanel } from "../../src/ui/designTree";

/**
 * A Design Tree for `doc`. It redraws once per frame; here a frame is over at once, so a
 * test can look straight after a change. Undo with `vi.unstubAllGlobals()`.
 */
export function mountTree(
  host: HTMLElement,
  doc: CADDocument,
  opts: { pushHistory?: () => void; inColumn?: () => boolean } = {},
): DesignTreePanel {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  });
  return new DesignTreePanel({
    container: host,
    doc,
    inColumn: opts.inColumn,
    onHoverEntity: () => {},
    onHoverDimension: () => {},
    onHoverConstraint: () => {},
    pushHistory: opts.pushHistory ?? (() => {}),
    onDeleteSelection: () => {},
  });
}
