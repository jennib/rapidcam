/**
 * The Compare With strip: what is being compared, how much changed, and which
 * classes are on screen.
 *
 * It replaces the constraint and align bars rather than sitting beside them,
 * because compare is a MODE — none of those actions mean anything while you are
 * looking at two versions at once, and leaving them enabled invites an edit that
 * silently invalidates the comparison you are reading.
 */

import { t, tPlural } from "../i18n";
import type { RcamDiff } from "../io/rcamDiff";
import { COLORS } from "../view/colors";

export type DiffToggleKey = "added" | "removed" | "changed" | "unchanged";

export interface CompareBarCallbacks {
  onToggle(key: DiffToggleKey, on: boolean): void;
  /** Step to the next (+1) or previous (-1) change and go and look at it. */
  onStep(delta: 1 | -1): void;
  onExit(): void;
}

const TOGGLES: { key: DiffToggleKey; color: keyof typeof COLORS }[] = [
  { key: "added", color: "diffAdded" },
  { key: "removed", color: "diffRemoved" },
  { key: "changed", color: "diffChanged" },
  { key: "unchanged", color: "diffUnchanged" },
];

export class CompareBar {
  private position: HTMLElement | null = null;

  constructor(
    private readonly host: HTMLElement,
    private cb: CompareBarCallbacks,
  ) {
    this.host.hidden = true;
  }

  hide(): void {
    this.host.hidden = true;
    this.host.innerHTML = "";
    this.position = null;
  }

  /**
   * Update the "3 / 17" readout. `index` and `total` count only the changes the
   * navigator can actually reach — see `show`.
   */
  setPosition(index: number, total: number): void {
    if (!this.position) return;
    this.position.textContent = total === 0 ? "" : `${index < 0 ? "–" : index + 1} / ${total}`;
  }

  /**
   * `navigableCount` is the number of changes with geometry to move to, NOT the
   * number of rows. A design whose only difference is its stock thickness has a
   * change list and nothing to fly to, and arrows that do nothing when clicked
   * read as broken.
   */
  show(
    otherName: string,
    diff: RcamDiff,
    navigableCount: number,
    shown: Record<DiffToggleKey, boolean>,
  ): void {
    this.host.hidden = false;
    this.host.innerHTML = "";

    const label = document.createElement("span");
    label.className = "cb-label";
    label.textContent = t("compare.title");
    this.host.append(label);

    const against = document.createElement("span");
    against.className = "cmp-against";
    against.textContent = t("compare.vs", { name: otherName });
    against.title = t("compare.comparingAgainst", { name: otherName });
    this.host.append(against);

    for (const tg of TOGGLES) {
      const label = t(`compare.${tg.key}`);
      // "Unchanged" carries no number: it is a visibility control, and a count
      // of the geometry that did NOT change is not what anyone opened compare
      // to find out.
      const n = tg.key === "unchanged" ? null : diff.counts[tg.key];
      // Rendered from the CURRENT visibility, not hardcoded on: the bar is
      // rebuilt whenever an edit re-runs the compare, and a class the user had
      // hidden must not quietly come back.
      const on = shown[tg.key];
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `cbtn cmp-toggle${on ? " on" : ""}`;
      btn.setAttribute("aria-pressed", String(on));
      btn.setAttribute(
        "aria-label",
        n === null ? t("compare.unchangedAria") : t("compare.countAria", { label, n }),
      );
      btn.title = t(`compare.toggleTip_${tg.key}`);
      btn.innerHTML =
        `<span class="cmp-dot" style="background:${COLORS[tg.color]}"></span>` +
        `<span class="cmp-name">${label}</span>` +
        (n === null ? "" : `<span class="cmp-n">${n}</span>`);
      btn.addEventListener("click", () => {
        const next = btn.classList.toggle("on");
        btn.setAttribute("aria-pressed", String(next));
        this.cb.onToggle(tg.key, next);
      });
      this.host.append(btn);
    }

    // Step through the changes one at a time, the way AutoCAD's DWG Compare
    // walks its change set: finding the next difference by eye is exactly the
    // job the canvas is worst at.
    if (navigableCount > 0) {
      const nav = document.createElement("div");
      nav.className = "cmp-nav";
      const prev = document.createElement("button");
      prev.type = "button";
      prev.className = "cbtn cmp-step";
      prev.textContent = "◀";
      prev.title = t("compare.prevChange");
      prev.setAttribute("aria-label", t("compare.prevChange"));
      prev.addEventListener("click", () => this.cb.onStep(-1));
      this.position = document.createElement("span");
      this.position.className = "cmp-pos";
      const next = document.createElement("button");
      next.type = "button";
      next.className = "cbtn cmp-step";
      next.textContent = "▶";
      next.title = t("compare.nextChange");
      next.setAttribute("aria-label", t("compare.nextChange"));
      next.addEventListener("click", () => this.cb.onStep(1));
      nav.append(prev, this.position, next);
      this.host.append(nav);
      this.setPosition(-1, navigableCount);
    }

    // Changes the canvas cannot draw. A compare that stayed silent about a
    // doubled cut depth would be reporting "no differences" on a design that
    // will machine differently — so this is stated whenever it is non-zero,
    // never folded into the geometry counts.
    if (diff.other.length > 0) {
      const other = document.createElement("span");
      other.className = "cmp-other";
      const kinds = [...new Set(diff.other.map((o) => o.collection))].join(", ");
      other.textContent = tPlural("compare.outsideDrawing", diff.other.length);
      other.title = t("compare.notOnCanvas", { kinds });
      this.host.append(other);
    }

    const exit = document.createElement("button");
    exit.type = "button";
    exit.className = "cbtn cmp-exit";
    exit.textContent = t("compare.exit");
    exit.addEventListener("click", () => this.cb.onExit());
    this.host.append(exit);
  }
}
