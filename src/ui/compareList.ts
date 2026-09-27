/**
 * The change list: what changed, by how much, in a column beside the canvas.
 *
 * The canvas says WHERE. It cannot say by how much — a whole array nudged
 * 0.2 mm is forty amber circles that are honest and tell you nothing, and that
 * frame is what this panel exists for. Clicking a row goes and looks at it.
 *
 * Rows are built by `buildChangeRows`, already collapsed: forty identical
 * changes are one row with a count, because forty identical sentences are no
 * more readable than the forty circles they describe.
 */

import { t } from "../i18n";
import type { ChangeRow } from "../shell/compareChanges";
import { COLORS } from "../view/colors";

export interface CompareListCallbacks {
  /** Go and look at row `index`. */
  onPick(index: number): void;
}

const DOT: Record<ChangeRow["cls"], keyof typeof COLORS> = {
  added: "diffAdded",
  removed: "diffRemoved",
  changed: "diffChanged",
};

export class CompareList {
  private rowEls: HTMLElement[] = [];

  constructor(
    private readonly host: HTMLElement,
    private readonly cb: CompareListCallbacks,
  ) {
    this.host.hidden = true;
  }

  hide(): void {
    this.host.hidden = true;
    this.host.innerHTML = "";
    this.rowEls = [];
  }

  show(rows: readonly ChangeRow[], otherName: string): void {
    this.host.hidden = false;
    this.host.innerHTML = "";
    this.rowEls = [];

    const head = document.createElement("div");
    head.className = "cmpl-head";
    head.innerHTML =
      `<span class="cmpl-title">${escapeHtml(t("compare.changes"))}</span>` +
      `<span class="cmpl-sub">${escapeHtml(t("compare.since", { name: otherName }))}</span>`;
    this.host.append(head);

    if (rows.length === 0) {
      const empty = document.createElement("p");
      empty.className = "cmpl-empty";
      empty.textContent = t("compare.noDifferences");
      this.host.append(empty);
      return;
    }

    const list = document.createElement("div");
    list.className = "cmpl-rows";
    list.setAttribute("role", "list");
    this.host.append(list);

    let inOffCanvas = false;
    rows.forEach((r, i) => {
      // The changes with no geometry are listed apart and under a heading, so
      // "Toolpath depth 3 → 6 mm" is never mistaken for something on the canvas
      // that the reader simply cannot find.
      if (r.offCanvas && !inOffCanvas) {
        inOffCanvas = true;
        const sep = document.createElement("div");
        sep.className = "cmpl-section";
        sep.textContent = t("compare.notOnCanvasHeader");
        list.append(sep);
      }
      const el = document.createElement("button");
      el.type = "button";
      el.className = `cmpl-row${r.offCanvas ? " off" : ""}`;
      el.setAttribute("role", "listitem");
      const count = r.ids.length > 1 ? `<span class="cmpl-count">×${r.ids.length}</span>` : "";
      el.innerHTML =
        `<span class="cmpl-dot" style="background:${COLORS[DOT[r.cls]]}"></span>` +
        `<span class="cmpl-text"><span class="cmpl-label">${escapeHtml(r.label)}</span>` +
        `<span class="cmpl-detail">${escapeHtml(r.detail)}</span></span>${count}`;
      el.setAttribute(
        "aria-label",
        `${r.label} ${r.detail}${r.ids.length > 1 ? `, ${r.ids.length} of them` : ""}`,
      );
      // A row with nowhere to go is still readable, just not clickable — saying
      // so beats a button that silently does nothing.
      if (r.bounds === null) {
        el.disabled = true;
        el.title = t("compare.noGeometry");
      } else {
        el.addEventListener("click", () => this.cb.onPick(i));
      }
      list.append(el);
      this.rowEls[i] = el;
    });
  }

  /** Mark row `index` as the one being looked at, and scroll it into view. */
  setFocus(index: number): void {
    this.rowEls.forEach((el, i) => {
      const on = i === index;
      el.classList.toggle("current", on);
      if (on) el.scrollIntoView({ block: "nearest" });
    });
  }
}

function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string,
  );
}
