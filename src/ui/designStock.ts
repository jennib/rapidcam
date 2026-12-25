/**
 * The stock, shown where the drawing is.
 *
 * The stock size and thickness are set in Project Settings on the Toolpaths tab,
 * and that section starts collapsed. So someone working on the Design tab had no
 * way to see how big the material is, and no obvious way to change it. This is a
 * read-only line on the Design tab, with a link that opens Project Settings.
 *
 * It reads the document; it does not hold a copy of the numbers, so it cannot
 * drift from the values Project Settings edits.
 */

import { otherBoards } from "../cam/nest/nestSheets";
import { stockFootprint, type CADDocument } from "../model/document";
import { onLocaleChange, t } from "../i18n";

/** Two decimals at most, without trailing zeros. */
function fmt(mm: number): string {
  return String(Math.round(mm * 100) / 100);
}

/**
 * The stock as one line, or null for rotary stock, which Project Settings
 * describes in its own terms (a cylinder has no width and height to show here).
 */
export function stockLine(doc: CADDocument): string | null {
  if (doc.stock.kind === "cylinder") return null;
  const { width, height } = stockFootprint(doc);
  // A frame of cloth has no thickness the job depends on, so none is shown.
  if (doc.isTufting) return t("panels.frameSize", { w: fmt(width), h: fmt(height) });
  return t("panels.stockSize", { w: fmt(width), h: fmt(height), t: fmt(doc.stockThickness) });
}

export class DesignStock {
  private readonly el: HTMLElement;

  /** Placed directly before `anchor` (the Properties panel) in the same column. */
  constructor(
    anchor: HTMLElement,
    private readonly doc: CADDocument,
  ) {
    this.el = document.createElement("div");
    this.el.className = "design-stock";
    anchor.parentElement?.insertBefore(this.el, anchor);
    this.build();
    doc.onChange(() => this.build());
    onLocaleChange(() => this.build());
  }

  private build(): void {
    const title = document.createElement("div");
    title.className = "design-stock-title";
    title.textContent = t(this.doc.isTufting ? "panels.frameTitle" : "panels.stockTitle");

    const size = document.createElement("div");
    size.className = "design-stock-size";
    size.textContent = stockLine(this.doc) ?? t("panels.stockRotary");

    const link = document.createElement("button");
    link.type = "button";
    link.className = "design-stock-link";
    link.textContent = t("panels.stockChange");
    link.addEventListener("click", () => {
      // Unless it was moved out, Project Settings lives on the Toolpaths tab. Switch
      // to it, then ask the settings bar to open (it starts collapsed).
      if (document.querySelector(".rtab-content #settingsbar")) {
        document.querySelector<HTMLButtonElement>('.rtab[data-tab="cam"]')?.click();
      }
      window.dispatchEvent(new Event("rcam:open-project-settings"));
    });

    const others = otherBoards(this.doc).map((b) => {
      const line = document.createElement("div");
      line.className = "design-stock-size";
      line.textContent = t("panels.stockSize", { w: fmt(b.width), h: fmt(b.height), t: fmt(b.thickness) });
      return line;
    });

    this.el.replaceChildren(title, size, ...others, link);
  }
}
