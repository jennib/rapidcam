/**
 * The TRANSFORM family: bounding box, scale, rotate, flip, align and fit-to-canvas.
 *
 * Seven sections that act on the SELECTION AS A WHOLE rather than on one
 * entity's own properties, which is what makes them a coherent unit. They need
 * nothing from the parametric machinery — no `applyEdit`, no variable binding,
 * no hidden dimensions — only the document, a history entry, a solve, and the
 * shared length codec.
 *
 * ## The `this.content` swap is gone
 *
 * `buildTransformSection` used to redirect its sub-sections by temporarily
 * reassigning the panel's `content` field:
 *
 *     const origContent = this.content;
 *     this.content = body;
 *     this.buildPositionSection(...);   // appends into `this.content`
 *     ...
 *     this.content = origContent;
 *
 * Every section appended to wherever that field happened to point. Carried into
 * a module that captures its host once, the swap silently stops working and all
 * seven sections render at panel root — and happy-dom has no layout engine, so
 * no DOM test would notice. Each section takes its parent as an argument now,
 * which says the same thing without the mutable field.
 */

import {
  applyFlipH,
  applyFlipV,
  applyRotate,
  applyScale,
  selectionBounds,
} from "../../../core/transform";
import { t } from "../../../i18n";
import { type CADDocument, type GroupDef, resolveOrigin } from "../../../model/document";
import type { Bounds, Entity } from "../../../model/entities";
import { STATE_ICONS } from "../../stateIcons";
import { type LengthCodec, lengthCodec } from "../lengthCodec";

/** What the Transform sections need from the panel around them. */
export interface TransformHost {
  readonly doc: CADDocument;
  /** The panel's section wrapper, so these look like every other section. */
  createSection(title: string): HTMLElement;
  pushHistory(): void;
  solve(): void;
}

/**
 * Default breathing room for Fit & Center, in mm.
 *
 * A round number in whichever unit the user is working in — 10mm, or half an
 * inch — rather than one constant converted into an awkward one. Converting a
 * flat 10mm gave an inch document "0.394", which reads like a measurement
 * rather than a default. The arrow-key nudge already picks its step this way
 * (`displayUnit === "in" ? 1.27 : 1`, i.e. 0.05in), so this follows the app's
 * own convention rather than inventing one.
 */
function fitMarginMM(unit: string): number {
  return unit === "in" ? 12.7 : 10; // 0.5 in
}

export class TransformSections {
  /**
   * Aspect lock for the Scale section, and whether the family is folded away.
   *
   * Both live here rather than on the panel: they are this family's own UI
   * state, and the panel rebuilds itself on every document change, so they have
   * to outlive a rebuild. (`scaleLocked` is distinct from an image entity's own
   * `aspectLocked`, which persists on the entity.)
   */
  private scaleLocked = true;
  private collapsed = true;

  constructor(private readonly host: TransformHost) {}

  private codec(unit: string | null, decimals?: number): LengthCodec {
    return lengthCodec(this.host.doc.displayUnit, unit, decimals);
  }

  /** Build the whole family into `parent`. */
  build(parent: HTMLElement, bounds: Bounds, selected: Entity[]): void {
    const x = bounds.min.x,
      y = bounds.min.y;
    const w = bounds.max.x - bounds.min.x,
      h = bounds.max.y - bounds.min.y;
    const cx = x + w / 2,
      cy = y + h / 2;

    const toggle = document.createElement("div");
    toggle.className = "props-transform-toggle";
    const label = document.createElement("span");
    label.textContent = t("properties.transform");
    const chevron = document.createElement("span");
    chevron.className = "props-transform-chevron";
    chevron.textContent = this.collapsed ? "›" : "⌄";
    toggle.append(label, chevron);
    parent.appendChild(toggle);

    const body = document.createElement("div");
    body.className = "props-transform-body";
    body.style.display = this.collapsed ? "none" : "flex";
    parent.appendChild(body);

    toggle.addEventListener("click", () => {
      this.collapsed = !this.collapsed;
      body.style.display = this.collapsed ? "none" : "flex";
      chevron.textContent = this.collapsed ? "›" : "⌄";
    });

    // Each section is told where to go, rather than reading a field the caller
    // swapped out from under it — see the note at the top of this file.
    this.position(body, x, y, w, h);
    this.scale(body, w, h, x, y);
    this.rotate(body, cx, cy);
    this.flip(body, cx, cy);
    // Aligning one thing to itself is a no-op, so the section only appears when
    // there is something to align against.
    if (selected.length >= 2) this.align(body);
    this.fitToCanvas(body);
  }

  // --- bounding box ----------------------------------------------------------

  private position(parent: HTMLElement, x: number, y: number, w: number, h: number): void {
    const sec = this.host.createSection(t("properties.boundingBox"));

    const rowSize = document.createElement("div");
    rowSize.className = "props-row";
    const lblW2 = document.createElement("span");
    lblW2.textContent = "W";
    const fW = this.lengthField(w, { disabled: true });
    const lblH2 = document.createElement("span");
    lblH2.textContent = "H";
    const fH = this.lengthField(h, { disabled: true });
    rowSize.append(lblW2, fW.el, lblH2, fH.el, this.unitLabel());
    sec.appendChild(rowSize);

    const rowPos = document.createElement("div");
    rowPos.className = "props-row";
    // A POSITION, so it reads in WCS like the entity rows above it and like the
    // status bar — not the raw world coordinate. Getting this wrong would put
    // "Cx -23.57" directly above "X 83.68" for the same circle. Only the two
    // position fields shift; W/H a few pixels away are sizes and have no frame.
    const { ox, oy } = resolveOrigin(this.host.doc);
    const lblX = document.createElement("span");
    lblX.textContent = "X";
    const fX = this.lengthField(x - ox);
    const lblY = document.createElement("span");
    lblY.textContent = "Y";
    const fY = this.lengthField(y - oy);
    rowPos.append(lblX, fX.el, lblY, fY.el, this.unitLabel());

    const applyPos = () => {
      const readX = fX.readMM();
      const readY = fY.readMM();
      // Unreadable input puts the field back rather than moving the selection to
      // NaN — the old parseFloat let "" through as NaN and bailed silently,
      // leaving the bad text on screen as though it had been accepted.
      if (readX === null || readY === null) {
        fX.setMM(x - ox);
        fY.setMM(y - oy);
        return;
      }
      const newX = readX + ox;
      const newY = readY + oy;
      const dx = newX - x;
      const dy = newY - y;
      if (dx === 0 && dy === 0) return;
      this.host.pushHistory();
      for (const ent of this.host.doc.selected) ent.translate({ x: dx, y: dy });
      this.host.solve();
      this.host.doc.emitChange();
    };

    fX.el.addEventListener("change", applyPos);
    fY.el.addEventListener("change", applyPos);

    sec.appendChild(rowPos);
    parent.appendChild(sec);
  }

  // --- scale -----------------------------------------------------------------

  private scale(parent: HTMLElement, w: number, h: number, minX: number, minY: number): void {
    const sec = this.host.createSection(t("properties.scale"));
    const row = document.createElement("div");
    row.className = "props-row";

    const lblW = document.createElement("span");
    lblW.textContent = "W";
    const fW = this.lengthField(w, { percentOf: w });
    const btnLock = document.createElement("button");
    btnLock.className = this.scaleLocked ? "btn active" : "btn";
    btnLock.innerHTML = this.scaleLocked ? STATE_ICONS.lock : STATE_ICONS.unlock;
    btnLock.title = t("properties.aspectRatioLock");
    const lblH = document.createElement("span");
    lblH.textContent = "H";
    const fH = this.lengthField(h, { percentOf: h });

    btnLock.addEventListener("click", () => {
      this.scaleLocked = !this.scaleLocked;
      btnLock.innerHTML = this.scaleLocked ? STATE_ICONS.lock : STATE_ICONS.unlock;
      btnLock.className = this.scaleLocked ? "btn active" : "btn";
    });

    // Live aspect mirroring as you type. Deliberately does NOT echo the raw
    // text: typing "50%" into W leaves H showing the resulting LENGTH, because
    // the percentage is of the ORIGINAL size and copying the text across would
    // make it a percentage of the other dimension instead.
    fW.el.addEventListener("input", () => {
      if (!this.scaleLocked) return;
      const newW = fW.readMM();
      if (newW !== null && w !== 0) fH.setMM(newW * (h / w));
    });

    fH.el.addEventListener("input", () => {
      if (!this.scaleLocked) return;
      const newH = fH.readMM();
      if (newH !== null && h !== 0) fW.setMM(newH * (w / h));
    });

    row.append(lblW, fW.el, btnLock, lblH, fH.el, this.unitLabel());
    sec.appendChild(row);

    const btnApply = document.createElement("button");
    btnApply.className = "btn";
    btnApply.textContent = t("properties.applyScale");
    btnApply.addEventListener("click", () => {
      const newW = fW.readMM();
      const newH = fH.readMM();
      if (newW === null || newH === null || newW <= 0 || newH <= 0 || w === 0 || h === 0) return;
      this.host.pushHistory();
      applyScale(this.host.doc.selected, minX, minY, newW / w, newH / h);
      this.host.solve();
      this.host.doc.emitChange();
    });
    sec.appendChild(btnApply);
    parent.appendChild(sec);
  }

  // --- rotate ----------------------------------------------------------------

  private rotate(parent: HTMLElement, cx: number, cy: number): void {
    const sec = this.host.createSection(t("properties.rotate"));
    const row = document.createElement("div");
    row.className = "props-row";

    const lblA = document.createElement("span");
    lblA.textContent = "°";
    const inA = document.createElement("input");
    inA.type = "text";
    inA.value = "0";

    // The quick buttons NUDGE THE FIELD; "Apply Rotation" commits it. Nothing
    // moves until Apply, which is easy to misread — a test that clicked ↺ then
    // ↻ and asserted the geometry was unchanged passed while doing nothing at
    // all. See test/propertiesBarTransformActions.test.ts.
    const btnCCW = document.createElement("button");
    btnCCW.className = "btn";
    btnCCW.textContent = "↺ 90";
    btnCCW.addEventListener("click", () => {
      inA.value = ((parseFloat(inA.value) || 0) + 90).toString();
    });
    const btnCW = document.createElement("button");
    btnCW.className = "btn";
    btnCW.textContent = "↻ 90";
    btnCW.addEventListener("click", () => {
      inA.value = ((parseFloat(inA.value) || 0) - 90).toString();
    });

    row.append(inA, lblA, btnCCW, btnCW);
    sec.appendChild(row);

    const btnApply = document.createElement("button");
    btnApply.className = "btn";
    btnApply.textContent = t("properties.applyRotation");
    btnApply.addEventListener("click", () => {
      const angle = (parseFloat(inA.value) * Math.PI) / 180;
      if (Number.isNaN(angle) || angle === 0) return;
      this.host.pushHistory();
      // The replacement callback is load-bearing: a rectangle rotated OFF-AXIS
      // cannot stay a RectEntity and comes back as a PolylineEntity, which has
      // to be swapped into the document. (A quarter turn keeps it a rectangle —
      // applyRotate checks `angle % (PI/2)` and rotates the corners instead.)
      // Drop this and an off-axis rotation appears to work while leaving the
      // original rectangle behind.
      applyRotate(this.host.doc.selected, cx, cy, angle, (oldE, newE) => {
        const idx = this.host.doc.entities.findIndex((x) => x.id === oldE.id);
        if (idx >= 0) this.host.doc.entities[idx] = newE;
      });
      this.host.solve();
      this.host.doc.emitChange();
    });
    sec.appendChild(btnApply);
    parent.appendChild(sec);
  }

  // --- flip ------------------------------------------------------------------

  private flip(parent: HTMLElement, cx: number, cy: number): void {
    const sec = this.host.createSection(t("properties.flip"));
    const row = document.createElement("div");
    row.className = "props-row";

    // core/transform's flips, which mirror the geometry about the selection's
    // own centre. NOT cam/flip.ts's applyFlipH/V — those are the double-sided
    // machining flip and deliberately exclude text.
    const btnH = document.createElement("button");
    btnH.className = "btn";
    btnH.style.flex = "1";
    btnH.textContent = t("properties.flipH");
    btnH.addEventListener("click", () => {
      this.host.pushHistory();
      applyFlipH(this.host.doc.selected, cx);
      this.host.solve();
      this.host.doc.emitChange();
    });

    const btnV = document.createElement("button");
    btnV.className = "btn";
    btnV.style.flex = "1";
    btnV.textContent = t("properties.flipV");
    btnV.addEventListener("click", () => {
      this.host.pushHistory();
      applyFlipV(this.host.doc.selected, cy);
      this.host.solve();
      this.host.doc.emitChange();
    });

    row.append(btnH, btnV);
    sec.appendChild(row);
    parent.appendChild(sec);
  }

  // --- align -----------------------------------------------------------------

  private align(parent: HTMLElement): void {
    const sec = this.host.createSection(t("properties.align"));
    const row = document.createElement("div");
    row.className = "props-row props-align-row";

    const align = (mode: "left" | "right" | "top" | "bottom" | "centerH" | "centerV") => {
      const bounds = selectionBounds(this.host.doc.selected);
      if (!bounds) return;
      this.host.pushHistory();
      for (const ent of this.host.doc.selected) {
        const eb = ent.bounds();
        let dx = 0,
          dy = 0;
        if (mode === "left") dx = bounds.min.x - eb.min.x;
        if (mode === "right") dx = bounds.max.x - eb.max.x;
        if (mode === "top") dy = bounds.max.y - eb.max.y;
        if (mode === "bottom") dy = bounds.min.y - eb.min.y;
        if (mode === "centerH") dx = (bounds.min.x + bounds.max.x) / 2 - (eb.min.x + eb.max.x) / 2;
        if (mode === "centerV") dy = (bounds.min.y + bounds.max.y) / 2 - (eb.min.y + eb.max.y) / 2;
        if (dx !== 0 || dy !== 0) ent.translate({ x: dx, y: dy });
      }
      this.host.solve();
      this.host.doc.emitChange();
    };

    const makeBtn = (text: string, m: Parameters<typeof align>[0]) => {
      const b = document.createElement("button");
      b.className = "btn";
      b.textContent = text;
      b.title = t(`properties.alignTip_${m}`);
      b.addEventListener("click", () => align(m));
      return b;
    };

    row.append(
      makeBtn("⇤", "left"),
      makeBtn("⇥", "right"),
      makeBtn("⇧", "top"),
      makeBtn("⇩", "bottom"),
      makeBtn("↔", "centerH"),
      makeBtn("↕", "centerV"),
    );
    sec.appendChild(row);

    // "Center inner in outer" — only when exactly two full groups are selected
    const selectedIds = new Set(this.host.doc.selected.map((e) => e.id));
    const twoGroups = this.host.doc.groups.filter(
      (g) => g.entityIds.length > 0 && g.entityIds.every((id) => selectedIds.has(id)),
    );
    if (twoGroups.length === 2) {
      const entsOf = (g: GroupDef) =>
        this.host.doc.entities.filter((e) => g.entityIds.includes(e.id));
      const b0 = selectionBounds(entsOf(twoGroups[0]));
      const b1 = selectionBounds(entsOf(twoGroups[1]));
      if (b0 && b1) {
        const centerInBtn = document.createElement("button");
        centerInBtn.className = "btn";
        centerInBtn.style.marginTop = "4px";
        centerInBtn.style.width = "100%";
        centerInBtn.textContent = t("properties.centerInOuter");
        centerInBtn.title = t("properties.centerInOuterTip");
        centerInBtn.addEventListener("click", () => {
          const area0 = (b0.max.x - b0.min.x) * (b0.max.y - b0.min.y);
          const area1 = (b1.max.x - b1.min.x) * (b1.max.y - b1.min.y);
          const [innerGroup, innerB, outerB] =
            area0 <= area1 ? [twoGroups[0], b0, b1] : [twoGroups[1], b1, b0];
          const dx = (outerB.min.x + outerB.max.x) / 2 - (innerB.min.x + innerB.max.x) / 2;
          const dy = (outerB.min.y + outerB.max.y) / 2 - (innerB.min.y + innerB.max.y) / 2;
          if (dx === 0 && dy === 0) return;
          this.host.pushHistory();
          for (const e of entsOf(innerGroup)) e.translate({ x: dx, y: dy });
          this.host.solve();
          this.host.doc.emitChange();
        });
        sec.appendChild(centerInBtn);
      }
    }

    parent.appendChild(sec);
  }

  // --- fit to canvas ---------------------------------------------------------

  /**
   * Named in full, and do NOT shorten it back to `fit`. Biome's
   * `suspicious/noFocusedTests` reads a call to `fit(…)` as Jasmine's focused
   * test, and it cannot know this is project code — so `this.fit(body)` raised
   * a lint warning here with an "unsafe" autofix attached.
   *
   * That fix is destructive: it rewrites the call to `this.it(body)` (stripping
   * the "f" it thinks marks a focused test), which leaves nothing referencing
   * this method, so the unused-private-member fix then deletes it — 78 lines,
   * the whole FIT TO CANVAS section, plus `fitMarginMM` with it. Measured, not
   * assumed. `tsc` does catch the wreckage (TS2339 on the `this.it` that now
   * points at nothing), so it is loud rather than silent — but the error says
   * "Property 'it' does not exist", which reads like a typo to delete rather
   * than a feature to restore.
   *
   * The rule is right about the NAME and wrong about the file. Renaming is the
   * fix; a suppression comment would leave the next `fit`-named method to
   * rediscover this.
   */
  private fitToCanvas(parent: HTMLElement): void {
    const sec = this.host.createSection(t("properties.fitToCanvas"));
    const row = document.createElement("div");
    row.className = "props-row";

    const lblM = document.createElement("span");
    lblM.textContent = t("properties.margin");
    // Shown in the document's unit. The label used to be a hardcoded "mm" next
    // to a raw parseFloat, so an inch document asked for a margin in
    // millimetres in the middle of a panel quoting inches everywhere else.
    const fM = this.lengthField(fitMarginMM(this.host.doc.displayUnit));

    row.append(lblM, fM.el, this.unitLabel());
    sec.appendChild(row);

    const btnRow = document.createElement("div");
    btnRow.className = "props-row";

    const btnFit = document.createElement("button");
    btnFit.className = "btn";
    btnFit.style.flex = "1";
    btnFit.textContent = t("properties.fitAndCenter");
    btnFit.addEventListener("click", () => {
      const margin = fM.readMM() ?? fitMarginMM(this.host.doc.displayUnit);
      const bounds = selectionBounds(this.host.doc.selected);
      if (!bounds) return;
      const w = bounds.max.x - bounds.min.x;
      const h = bounds.max.y - bounds.min.y;
      if (w === 0 || h === 0) return;

      const availW = this.host.doc.canvas.width - 2 * margin;
      const availH = this.host.doc.canvas.height - 2 * margin;
      if (availW <= 0 || availH <= 0) return;

      const scale = Math.min(availW / w, availH / h);
      this.host.pushHistory();
      applyScale(this.host.doc.selected, bounds.min.x, bounds.min.y, scale, scale);

      const newW = w * scale;
      const newH = h * scale;
      const cx = bounds.min.x + newW / 2;
      const cy = bounds.min.y + newH / 2;
      const dx = this.host.doc.canvas.width / 2 - cx;
      const dy = this.host.doc.canvas.height / 2 - cy;
      for (const ent of this.host.doc.selected) ent.translate({ x: dx, y: dy });

      this.host.solve();
      this.host.doc.emitChange();
    });

    const btnCenter = document.createElement("button");
    btnCenter.className = "btn";
    btnCenter.style.flex = "1";
    btnCenter.textContent = t("properties.center");
    btnCenter.addEventListener("click", () => {
      const bounds = selectionBounds(this.host.doc.selected);
      if (!bounds) return;
      const cx = bounds.min.x + (bounds.max.x - bounds.min.x) / 2;
      const cy = bounds.min.y + (bounds.max.y - bounds.min.y) / 2;
      const dx = this.host.doc.canvas.width / 2 - cx;
      const dy = this.host.doc.canvas.height / 2 - cy;
      if (dx === 0 && dy === 0) return;
      this.host.pushHistory();
      for (const ent of this.host.doc.selected) ent.translate({ x: dx, y: dy });
      this.host.solve();
      this.host.doc.emitChange();
    });

    btnRow.append(btnFit, btnCenter);
    sec.appendChild(btnRow);
    parent.appendChild(sec);
  }

  // --- the family's own field helpers ----------------------------------------

  /**
   * A length input for the hand-built Transform rows: shows the document's
   * display unit and reads back to mm.
   *
   * These sections put TWO fields on one line ("W [..] H [..]"), which is the
   * only reason they cannot use the panel's `numRow`. That is also how they came
   * to hand-roll `value.toFixed(2)` and `parseFloat` — raw millimetres — while
   * the entity rows above went through the unit-aware path, so an inch document
   * read `Cx 1.000 in` and `X 12.70` a few centimetres apart. Same knowledge,
   * shaped to fit the layout instead of a fifth copy of it.
   *
   * `percentOf` keeps the Scale section's `"50%"` input working: a percentage is
   * of the CURRENT size and so is unit-free, which is exactly why it must be
   * handled before the unit parse rather than after.
   */
  private lengthField(
    mm: number,
    opts: { disabled?: boolean; percentOf?: number } = {},
  ): { el: HTMLInputElement; readMM: () => number | null; setMM: (v: number) => void } {
    const len = this.codec("mm");
    const el = document.createElement("input");
    el.type = "text";
    el.value = len.show(mm);
    if (opts.disabled) el.disabled = true;
    return {
      el,
      readMM: () => {
        const raw = el.value.trim();
        if (opts.percentOf !== undefined && raw.endsWith("%")) {
          const pct = parseFloat(raw);
          return Number.isNaN(pct) ? null : opts.percentOf * (pct / 100);
        }
        return len.read(raw);
      },
      setMM: (v: number) => {
        el.value = len.show(v);
      },
    };
  }

  /** The document's unit, as the trailing label on a row of length fields. */
  private unitLabel(): HTMLSpanElement {
    const u = document.createElement("span");
    u.textContent = this.host.doc.displayUnit;
    return u;
  }
}
