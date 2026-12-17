/** Bottom status bar: live cursor coordinates (in WCS), zoom, and snap toggles. */

import type { Vec2 } from "../core/vec2";
import { formatLength, MM_PER_INCH, type Unit } from "../core/units";
import { type CADDocument, resolveOrigin } from "../model/document";
import { editBlockStatus } from "../model/blockLibrary";
import type { SnapEngine } from "../input/snapping";
import type { SolveResult } from "../solver/solver";
import { onLocaleChange, t, tPlural } from "../i18n";
import { withMod } from "../shell/platformKeys";

/** How a solve state should read in the status bar. `null` = show nothing (an
 *  unconstrained sketch has no meaningful "definedness" to report yet). */
export interface SolveStatusLabel {
  html: string;
  /**
   * The same state in a few characters, for places too narrow for `html` — the
   * design tree's Constraints folder. Produced HERE, by the same branch that
   * writes `html`, so the two renderings can differ in wording but can never
   * disagree about which state the sketch is in.
   */
  short: string;
  /** CSS color (token or literal) for the status text. */
  color: string;
  /** Plain-language explanation, shown on hover — the DOF number alone tells a
   *  newcomer nothing about what it means or what to do. */
  tooltip: string;
  /**
   * True when clicking the readout does something: only the under-constrained
   * state has geometry to go and look at. Lives on the label rather than being
   * re-derived at the click site, so what the cursor promises and what the
   * click does come from the same branch.
   */
  actionable?: boolean;
}

/**
 * Translate a solve result into a legible status label. Pure (no DOM) so it is
 * unit-testable; {@link StatusBar.setSolveStatus} just applies it.
 *
 * The under-constrained case is the one that used to read as a bare "DOF 5" —
 * jargon that hides the two things a newcomer needs to know: geometry can still
 * move, and editing one value may shift another. Green = locked, blue = the CAD
 * convention for "not fully defined yet", red = conflicting.
 */
/**
 * @param hasUnderDefined whether any entity is actually drawn under-defined
 *   (blue). Lets the bar agree with the canvas: geometry that is programmatically
 *   controlled (a generator feature, a pattern instance) has free solver DOF but
 *   is NOT loose, so a feature-only sketch reads "Fully constrained" even though
 *   `res.dof > 0`. Defaults to `res.dof > 0` when omitted (pure-DOF callers/tests).
 */
/**
 * What the pattern indicator reads.
 *
 * `blockedCount` patterns are stale AND unfixable: the panel confining them was
 * deleted, so regenerating refuses. Left in the plain "stale" count they would
 * sit there forever beside a shortcut that does nothing — so they are named
 * separately and subtracted from the number Ctrl+Shift+P can actually clear.
 *
 * Pure, so it can be tested without building a StatusBar (see solveStatusLabel).
 */
/**
 * CSS defines one inch as exactly 96 px, whatever the glass underneath is doing.
 * That is what makes "actual size" computable here at all: the viewport works in
 * CSS pixels (see viewport.ts), so this is an exact conversion in CSS terms and
 * only as true physically as the display's real pixel pitch is to 96dpi.
 */
const CSS_PX_PER_INCH = 96;

/** Viewport scale (px per mm) at which the drawing is life size. */
const PX_PER_MM_AT_ACTUAL_SIZE = CSS_PX_PER_INCH / MM_PER_INCH;

/**
 * The zoom readout, as a whole percentage, where **100% is actual size** — a
 * part measures on screen what it measures in the material.
 *
 * This used to be `scale * 10`, which put 100% at 10 px/mm: not actual size, not
 * one pixel per unit, not anything nameable. Its own comment claimed "1px ≈ 1
 * screen unit" (that would be `* 100`) and a test elsewhere read 1.6 px/mm as
 * "~55%" (neither). Three readings of one line, and no test on any of them.
 *
 * Actual size is the reading a percentage can usefully carry in a CAM app, it is
 * what the mm-unit design tools that show a percentage mean by it, and it does
 * not shift when the document switches mm↔inch. AutoCAD and Fusion show no zoom
 * percentage at all, so neither argues against it.
 */
export function zoomPercent(scale: number): number {
  return Math.round((scale / PX_PER_MM_AT_ACTUAL_SIZE) * 100);
}

/** Inverse of {@link zoomPercent} — the scale (px per mm) that reads as `pct`. */
export function scaleForZoomPercent(pct: number): number {
  return (pct / 100) * PX_PER_MM_AT_ACTUAL_SIZE;
}

/**
 * A dimension that lost its anchor, named rather than left to vanish.
 *
 * The symptom without this is silent and total: the dimension stops drawing,
 * stops driving, and the solve still reports "Fully constrained" — so the
 * drawing says the width is locked at 40 and nothing is holding it there.
 *
 * Split into a short label and a tooltip the way {@link solveStatusLabel} is,
 * and for the same reason: the whole sentence in the bar wrapped it to two
 * lines and squeezed "Under-constrained · N free" and the snap toggles either
 * side of it. Driving the app is the only thing that shows that — the DOM says
 * nothing about how wide a flex row renders.
 *
 * Says "detached" rather than naming the mechanism. What the user did was
 * rotate a rectangle; that this replaced a RectEntity with a PolylineEntity and
 * invalidated a `bl` key is the app's business, not theirs. The tooltip carries
 * what they can act on.
 */
export function detachedDimensionLabel(count: number): { text: string; tooltip: string } {
  if (count <= 0) return { text: "", tooltip: "" };
  // Phrased without a pronoun for the measured shape, so one sentence reads
  // correctly at any count. `patternStatusLabel` below says "the panel it
  // fills" and goes plural-blind at two; not a reason to repeat it.
  return {
    // No "Warning ·" prefix here, unlike the panels: the status bar is a single
    // crowded row and this label is capped at 28 characters (see
    // test/detachedDimensions.test.ts, where the cap exists because the first
    // version wrapped to two lines and squashed the readouts either side).
    // "detached" already names the fault, and the item carries the warn colour.
    text: tPlural("statusBar.detachedDimensions", count),
    tooltip: tPlural("statusBar.detachedDimensionsTip", count),
  };
}

export function patternStatusLabel(staleCount: number, blockedCount = 0): string {
  const parts: string[] = [];
  const fixable = Math.max(0, staleCount - blockedCount);
  if (fixable > 0) {
    parts.push(withMod(tPlural("statusBar.patternStale", fixable)));
  }
  if (blockedCount > 0) {
    // Same reason as detachedDimensionLabel above: status-bar row, no prefix.
    parts.push(tPlural("statusBar.patternBlocked", blockedCount));
  }
  return parts.join(" · ");
}

export function solveStatusLabel(
  res: SolveResult | null,
  hasUnderDefined?: boolean,
): SolveStatusLabel | null {
  // Nothing solvable on the canvas (empty, or only fixed geometry) → no status
  // to report. Otherwise ALWAYS report definedness — matching the SolidWorks
  // model where a fresh, unconstrained sketch already reads "under-defined"
  // (and its geometry is drawn blue), not blank until the first constraint.
  if (!res || res.variables === 0) return null;
  const underDefined = hasUnderDefined ?? res.dof > 0;
  if (!res.converged) {
    return {
      html: t("statusBar.solveOverConstrained"),
      short: t("statusBar.solveOverConstrainedShort"),
      color: "var(--danger)",
      tooltip: t("statusBar.solveOverConstrainedTip"),
    };
  }
  if (!underDefined) {
    return {
      html: t("statusBar.solveFullyConstrained"),
      short: "✓",
      color: "#3fb950",
      tooltip: t("statusBar.solveFullyConstrainedTip"),
    };
  }
  const n = res.dof;
  return {
    html: t("statusBar.solveUnderConstrained", { n: String(n), dof: String(n) }),
    short: t("statusBar.solveUnderConstrainedShort", { n: String(n), dof: String(n) }),
    color: "var(--accent)",
    // Names the COLOUR, because the canvas is already saying all of this and
    // nothing connects the two: a newcomer sees blue geometry and a number, and
    // has no way to learn they are the same fact. And says what a click does,
    // since an actionable readout that looks like plain text gets no clicks.
    tooltip: tPlural("statusBar.solveUnderConstrainedTip", n, {
      n: String(n),
      dof: String(n),
    }),
    actionable: true,
  };
}

/**
 * The cursor readout, in **WCS** — the same zero the posted program uses, and
 * the same zero the origin glyph is drawn at.
 *
 * It used to print the raw world point, which is the canvas's own zero and
 * nothing a machine ever sees. With the usual `origin: center` that put the
 * readout 110,100 away from the truth: hovering the origin marker — literally
 * `resolveOrigin`, the point G-code calls X0 Y0 — read "X 110.00 Y 100.00".
 *
 * Subtract in mm and format once. Converting each term separately would round
 * twice, and `formatLength` already owns the per-unit precision that the two
 * `toFixed(u === "in" ? 3 : 2)` calls here used to restate.
 *
 * Pure, so the arithmetic is testable without a DOM; {@link StatusBar.setCursor}
 * just applies it.
 */
export function cursorReadout(
  world: Vec2,
  origin: { ox: number; oy: number },
  unit: Unit,
): { x: string; y: string } {
  return {
    x: noNegativeZero(formatLength(world.x - origin.ox, unit)),
    y: noNegativeZero(formatLength(world.y - origin.oy, unit)),
  };
}

/**
 * "-0.00" → "0.00". A hair to the left of zero formats with a sign that says
 * nothing and reads as a glitch. Tolerable while the readout's zero sat in a
 * corner of the canvas; the WCS zero is usually the middle of the stock, so the
 * cursor crosses it constantly. Done on the string, so it holds for whatever
 * precision the unit asks for.
 */
const noNegativeZero = (s: string): string => (/^-0(\.0+)?$/.test(s) ? s.slice(1) : s);

export class StatusBar {
  private coordEl!: HTMLElement;
  private zoomEl!: HTMLElement;
  private solveEl!: HTMLElement;
  private patternEl!: HTMLElement;
  private detachedEl!: HTMLElement;
  private blockEl!: HTMLElement;
  private flashEl!: HTMLElement;
  private flashTimer: number | null = null;
  private hintEl!: HTMLElement;
  private gridToggle!: HTMLElement;
  private osnapToggle!: HTMLElement;
  /** Whether the solve readout currently has geometry to select (see setSolveStatus). */
  private actionable = false;
  private lastSolveResult: SolveResult | null = null;
  private lastHasUnderDefined?: boolean;
  private lastDetachedCount = 0;

  constructor(
    private host: HTMLElement,
    private doc: CADDocument,
    private snap: SnapEngine,
    private onToggle: () => void,
    /**
     * Select the geometry the solver still considers loose. Optional so the
     * status bar stays constructible by tests and by any host that has nothing
     * to select into.
     */
    private onSelectLoose?: () => void,
  ) {
    this.build();
    this.doc.onChange(() => {
      this.setCursor(this.lastWorld);
      this.refreshEditBlock();
    });
    this.refreshEditBlock();
    onLocaleChange(() => this.relabel());
  }

  private lastWorld: Vec2 | null = null;

  private build(): void {
    this.coordEl = statusItem("X 0.00  Y 0.00");
    this.host.appendChild(this.coordEl);

    this.zoomEl = statusItem("");
    this.host.appendChild(this.zoomEl);

    this.solveEl = statusItem("");
    this.solveEl.addEventListener("click", () => {
      if (this.actionable) this.onSelectLoose?.();
    });
    this.host.appendChild(this.solveEl);

    this.patternEl = statusItem("");
    this.patternEl.style.color = "var(--warn)";
    this.host.appendChild(this.patternEl);

    this.detachedEl = statusItem("");
    this.detachedEl.style.color = "var(--warn)";
    this.host.appendChild(this.detachedEl);

    // The Edit Block breadcrumb. PERSISTENT, not a flash: it answers "am I
    // still inside a block?", which a message that fades cannot.
    this.blockEl = statusItem("");
    this.blockEl.style.color = "var(--accent)";
    this.host.appendChild(this.blockEl);

    this.flashEl = statusItem("");
    this.host.appendChild(this.flashEl);

    this.hintEl = statusItem("");
    this.hintEl.style.opacity = "0.9";
    this.host.appendChild(this.hintEl);

    const spacer = document.createElement("div");
    spacer.className = "status-spacer";
    this.host.appendChild(spacer);

    this.gridToggle = this.toggle(
      SNAP_ICONS.grid,
      t("statusBar.gridSnap"),
      () => {
        this.snap.gridEnabled = !this.snap.gridEnabled;
        this.refreshToggles();
        this.onToggle();
      },
      t("statusBar.gridSnapTip"),
    );
    this.osnapToggle = this.toggle(
      SNAP_ICONS.object,
      t("statusBar.objectSnap"),
      () => {
        this.snap.objectSnapEnabled = !this.snap.objectSnapEnabled;
        this.refreshToggles();
        this.onToggle();
      },
      t("statusBar.objectSnapTip"),
    );
    this.host.appendChild(this.gridToggle);
    this.host.appendChild(this.osnapToggle);
    this.refreshToggles();
  }

  setCursor(world: Vec2 | null): void {
    this.lastWorld = world;
    const u = this.doc.displayUnit;
    if (!world) {
      this.coordEl.innerHTML = `X —  Y —  <b>${u}</b>`;
      return;
    }
    const { x, y } = cursorReadout(world, resolveOrigin(this.doc), u);
    this.coordEl.innerHTML = `X <b>${x}</b>  Y <b>${y}</b>  ${u}`;
  }

  /** Show the Edit Block breadcrumb, or hide it when outside the mode. */
  private refreshEditBlock(): void {
    this.blockEl.textContent = editBlockStatus(this.doc) ?? "";
  }

  /** Persistent usage hint for the active tool ("" hides it). */
  setHint(text: string): void {
    this.hintEl.textContent = text;
  }

  /** Transient message (why an interaction was refused, what a tool did).
   *  Auto-clears after a short delay; a new flash replaces the previous one. */
  flash(msg: string, tone: "warn" | "info" = "warn"): void {
    this.flashEl.textContent = msg;
    this.flashEl.style.color = tone === "warn" ? "var(--warn)" : "";
    if (this.flashTimer !== null) window.clearTimeout(this.flashTimer);
    this.flashTimer = window.setTimeout(() => {
      this.flashEl.textContent = "";
      this.flashTimer = null;
    }, 2500);
  }

  private relabel(): void {
    if (this.gridToggle) {
      this.toggleText(this.gridToggle).textContent = t("statusBar.gridSnap");
      this.gridToggle.title = t("statusBar.gridSnapTip");
    }
    if (this.osnapToggle) {
      this.toggleText(this.osnapToggle).textContent = t("statusBar.objectSnap");
      this.osnapToggle.title = t("statusBar.objectSnapTip");
    }
    if (this.zoomEl) {
      this.zoomEl.title = t("statusBar.zoomActualSizeTip");
    }
    if (this.lastSolveResult) {
      this.setSolveStatus(this.lastSolveResult, this.lastHasUnderDefined);
    }
    if (this.lastDetachedCount > 0) {
      this.setDetachedDimensions(this.lastDetachedCount);
    }
  }

  setZoom(scale: number): void {
    this.zoomEl.innerHTML = `${t("statusBar.zoom")} <b>${zoomPercent(scale)}%</b>`;
    this.zoomEl.title = t("statusBar.zoomActualSizeTip");
  }

  setPatternStatus(staleCount: number, blockedCount = 0): void {
    this.patternEl.textContent = patternStatusLabel(staleCount, blockedCount);
  }

  setDetachedDimensions(count: number): void {
    this.lastDetachedCount = count;
    const { text, tooltip } = detachedDimensionLabel(count);
    this.detachedEl.textContent = text;
    this.detachedEl.title = tooltip;
  }

  setSolveStatus(res: SolveResult | null, hasUnderDefined?: boolean): void {
    this.lastSolveResult = res;
    this.lastHasUnderDefined = hasUnderDefined;
    const label = solveStatusLabel(res, hasUnderDefined);
    if (!label) {
      this.solveEl.textContent = "";
      this.solveEl.style.color = "";
      this.solveEl.title = "";
      this.solveEl.style.cursor = "";
      this.actionable = false;
      return;
    }
    this.solveEl.innerHTML = label.html;
    this.solveEl.style.color = label.color;
    this.solveEl.title = label.tooltip;
    // Only the under-constrained readout has anything to go and look at, so
    // only it gets a pointer. A cursor that promises a click on "Fully
    // constrained ✓" and then does nothing is worse than no cursor.
    this.actionable = label.actionable === true;
    this.solveEl.style.cursor = this.actionable ? "pointer" : "";
  }

  /**
   * A snap toggle: icon + word, drawn as a chip that is FILLED when on.
   *
   * These were two words whose only on/off signal was blue text versus grey —
   * nothing about them said "switch", and "on" and "off" differed by a hue a
   * glance does not catch. The icon (a grid; a magnet, AutoCAD's and Fusion's
   * sign for object snap) says what each one is, and the chip's fill says
   * whether it is on. `role="switch"` + `aria-checked` says the same to a
   * screen reader, which had been told nothing at all.
   */
  private toggle(icon: string, label: string, onClick: () => void, tooltip?: string): HTMLElement {
    const e = document.createElement("div");
    e.className = "status-toggle";
    e.setAttribute("role", "switch");
    const iconEl = document.createElement("span");
    iconEl.className = "status-toggle-icon";
    iconEl.innerHTML = icon;
    const text = document.createElement("span");
    text.className = "status-toggle-text";
    text.textContent = label;
    e.append(iconEl, text);
    if (tooltip) e.title = tooltip;
    e.addEventListener("click", onClick);
    return e;
  }

  private toggleText(toggle: HTMLElement): HTMLElement {
    return toggle.querySelector<HTMLElement>(".status-toggle-text") ?? toggle;
  }

  private refreshToggles(): void {
    for (const [el, on] of [
      [this.gridToggle, this.snap.gridEnabled],
      [this.osnapToggle, this.snap.objectSnapEnabled],
    ] as const) {
      el.classList.toggle("on", on);
      el.setAttribute("aria-checked", String(on));
    }
  }
}

const snapIcon = (inner: string): string =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ` +
  `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;

/** Grid snap: a grid with a point on a crossing. Object snap: a magnet. */
const SNAP_ICONS = {
  grid: snapIcon(
    '<path d="M4 4h16v16H4zM9.3 4v16M14.7 4v16M4 9.3h16M4 14.7h16"/>' +
      '<circle cx="14.7" cy="9.3" r="2" fill="currentColor"/>',
  ),
  object: snapIcon(
    '<path d="M5 4h4.5v8a2.5 2.5 0 0 0 5 0V4H19v8a7 7 0 0 1-14 0z"/><path d="M5 8h4.5M14.5 8H19"/>',
  ),
};

function statusItem(text: string): HTMLElement {
  const e = document.createElement("div");
  e.className = "status-item";
  e.textContent = text;
  return e;
}
