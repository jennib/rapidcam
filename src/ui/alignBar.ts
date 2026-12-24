/**
 * Align toolbar. A small strip of centring actions that operate on the current
 * selection (the item(s) to move + the shape to centre them in). Shown only when
 * the selection qualifies, like the constraint buttons beside it. Each fires the
 * app's centre command, which adds a live directional `center` constraint (see
 * centerCommand).
 */

import type { CADDocument } from "../model/document";
import type { CenterAxis } from "../tools/centerCommand";
import { canCenter } from "../tools/centerCommand";
import { onLocaleChange, t } from "../i18n";

/**
 * Stroke icons for the three centring actions, matching ui/constraintIcons.ts.
 *
 * Each draws ONE object sitting on the centreline between the container's
 * edges — the align-centre picture every layout tool uses, and the picture of
 * what these buttons actually do.
 *
 * They used to draw two boxes placed symmetrically EITHER SIDE of a dashed
 * axis, which is the mirror/symmetry picture, not the centring one. That was
 * wrong twice over: it showed the object off the centreline, the opposite of
 * the result; and `centerH` came out pixel-for-pixel the same drawing as the
 * Symmetric constraint eight buttons to its left (dashed vertical axis, a
 * rounded box either side, differing only by 2 units of rect height). Two
 * different commands, one picture, in one bar.
 *
 * `centerBoth` marks its axes as four dashed stubs rather than a full cross:
 * drawn with container edges on all four sides it became a box inside a box,
 * which is the Offset tool's icon.
 */
const wrap = (inner: string): string =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;

/** The object being centred — the same 7×7 box in all three. */
const SUBJECT = `<rect x="8.5" y="8.5" width="7" height="7" rx="1.5"/>`;

/** Exported so test/iconSemantics.ts can check them against the constraint set. */
export const ALIGN_ICONS = {
  centerH: wrap(
    `<path d="M3.5 4v16M20.5 4v16"/><path d="M12 5v14" stroke-dasharray="3 3"/>${SUBJECT}`,
  ),
  centerV: wrap(
    `<path d="M4 3.5h16M4 20.5h16"/><path d="M5 12h14" stroke-dasharray="3 3"/>${SUBJECT}`,
  ),
  centerBoth: wrap(
    `${SUBJECT}<path d="M12 2.5v4M12 17.5v4M2.5 12h4M17.5 12h4" stroke-dasharray="2.2 2.2"/>`,
  ),
} as const;

interface AlignButton {
  ariaLabel: string;
  title: string;
  axis: CenterAxis;
  icon: string;
}

const BUTTONS: AlignButton[] = [
  {
    ariaLabel: "Center horizontally",
    title: "Center horizontally in the selected shape",
    axis: "h",
    icon: ALIGN_ICONS.centerH,
  },
  {
    ariaLabel: "Center vertically",
    title: "Center vertically in the selected shape",
    axis: "v",
    icon: ALIGN_ICONS.centerV,
  },
  {
    ariaLabel: "Center both",
    title: "Center in the selected shape (both axes)",
    axis: "both",
    icon: ALIGN_ICONS.centerBoth,
  },
];

export class AlignBar {
  private buttons: HTMLButtonElement[] = [];
  private labelEl!: HTMLElement;

  constructor(
    private host: HTMLElement,
    private doc: CADDocument,
    private onCenter: (axis: CenterAxis) => void,
  ) {
    this.build();
    this.relabel();
    onLocaleChange(() => this.relabel());
    this.doc.onChange(() => this.refresh());
    this.refresh();
  }

  private build(): void {
    const sep = document.createElement("div");
    sep.className = "cb-sep";
    this.host.appendChild(sep);

    const label = document.createElement("span");
    label.className = "cb-label";
    label.textContent = "Align";
    this.host.appendChild(label);
    this.labelEl = label;

    for (const b of BUTTONS) {
      const btn = document.createElement("button");
      btn.className = "cbtn";
      btn.innerHTML = b.icon;
      btn.title = b.title;
      btn.setAttribute("aria-label", b.ariaLabel);
      btn.addEventListener("click", () => this.onCenter(b.axis));
      this.host.appendChild(btn);
      this.buttons.push(btn);
    }
  }

  relabel(): void {
    if (this.labelEl) {
      this.labelEl.textContent = t("align.title");
    }
    const specs = [
      { axis: "h" as const, title: t("align.centerHTip"), aria: t("align.centerH") },
      { axis: "v" as const, title: t("align.centerVTip"), aria: t("align.centerV") },
      { axis: "both" as const, title: t("align.centerBothTip"), aria: t("align.centerBoth") },
    ];
    for (let i = 0; i < this.buttons.length; i++) {
      const btn = this.buttons[i];
      const spec = specs[i];
      if (btn && spec) {
        btn.title = spec.title;
        btn.setAttribute("aria-label", spec.aria);
      }
    }
  }

  private refresh(): void {
    // The parts are hidden, not the host: Compare hides and shows the host.
    const ok = canCenter(this.doc);
    for (const el of this.host.children) (el as HTMLElement).hidden = !ok;
  }
}
