/**
 * Parametric Linear Pattern and Circular Pattern dialogs.
 *
 * Both dialogs record a PatternDef in the document so that re-opening the
 * dialog (when a pattern entity is selected) shows the original parameters and
 * lets you update them.  Re-applying deletes the previous copies and regenerates
 * them from the current state of the source geometry.
 *
 * Spacing fields accept a length in the document's unit, like every other length
 * box, OR a formula over document variables (e.g. "pitch", "pitch * 2").
 */

import { evalExpr } from "../core/expr";
import { shownFormula, typedFormula, typedLength } from "../core/inchFormula";
import { opTargetEntityIds, regionRefBaseId } from "../cam/types";
import { expandOpPatternTargets } from "../cam/patternExpand";
import { rectInsidePolygon } from "../core/polygon";
import { selectionBounds } from "../core/transform";
import { formatLength, fromMM } from "../core/units";
import type { Vec2 } from "../core/vec2";
import { t } from "../i18n";
import { type CADDocument, formulaNames, resolveOrigin } from "../model/document";
import { CircleEntity, type Entity, type EntityId } from "../model/entities";
import {
  closedOutline,
  createCircularPattern,
  createHexPattern,
  createLinearPattern,
  previewPatternCopies,
  regenerateCircularPattern,
  regenerateHexPattern,
  regenerateLinearPattern,
} from "../model/patternEngine";
import type {
  CircularPatternDef,
  CircularPatternParams,
  HexPatternDef,
  HexPatternParams,
  LinearPatternDef,
  LinearPatternParams,
  PatternDef,
} from "../model/patterns";
import { inPart } from "../tools/placeInPart";
import { entityPreviews } from "../view/entityPreview";
import type { PreviewShape } from "../view/overlay";
import { registerModal } from "./modal";
import { toast } from "./toast";

/**
 * Live ghost sink: called with the shapes the current field values would
 * produce, or null to clear. Optional — without one the dialogs behave exactly
 * as they did, showing counts but no geometry.
 */
export type PreviewSink = (shapes: PreviewShape[] | null, hiddenIds?: ReadonlySet<string>) => void;

/** Backdrop element carrying its own registered close (unregister + remove). */
interface BackdropEl extends HTMLElement {
  close: () => void;
}

// ---------------------------------------------------------------------------
// Public entry points

export function openLinearPatternDialog(
  doc: CADDocument,
  pushHistory: () => void,
  onPreview?: PreviewSink,
): void {
  const existing = findPatternInSelection(doc, "linear");
  if (existing) {
    buildLinearDialog(doc, pushHistory, existing, onPreview);
  } else {
    if (doc.selected.length === 0) {
      toast(t("patterns.selectFirst"));
      return;
    }
    buildLinearDialog(doc, pushHistory, null, onPreview);
  }
}

export function openCircularPatternDialog(
  doc: CADDocument,
  pushHistory: () => void,
  onPreview?: PreviewSink,
): void {
  const existing = findPatternInSelection(doc, "circular");
  if (existing) {
    buildCircularDialog(doc, pushHistory, existing, onPreview);
  } else {
    if (doc.selected.length === 0) {
      toast(t("patterns.selectFirst"));
      return;
    }
    buildCircularDialog(doc, pushHistory, null, onPreview);
  }
}

// ---------------------------------------------------------------------------
// Linear pattern dialog

function buildLinearDialog(
  doc: CADDocument,
  pushHistory: () => void,
  existing: LinearPatternDef | null,
  onPreview?: PreviewSink,
): void {
  const editing = existing !== null;
  const p = existing?.params;

  // close() is the one funnel for Cancel, Apply, Escape and a backdrop click, so
  // clearing the ghost there covers every way out of the dialog.
  const backdrop = makeBackdrop(() => {
    onPreview?.(null);
    // Cancel, Apply, Escape and a backdrop click all land here, so an armed
    // sweep can never outlive the dialog and leave the canvas swallowing clicks.
    doc.regionHoverHandler = null;
    doc.regionPickHandler = null;
  });
  if (onPreview) backdrop.classList.add("tp-backdrop--peek");
  const dialog = makeDialog(
    backdrop,
    editing ? t("patterns.editLinearTitle") : t("patterns.linearTitle"),
  );
  const body = dialog.querySelector(".tp-dialog-body") as HTMLElement;

  const cxInp = addTextField(
    body,
    t("patterns.countX"),
    p?.countXExpr ?? String(p?.countX ?? 3),
    t("patterns.countPlaceholder"),
  );
  const sx = addSpacingField(
    body,
    t("patterns.gapX"),
    { mm: p?.spacingX ?? 0, expr: p?.spacingXExpr },
    doc,
  );
  const cyInp = addTextField(
    body,
    t("patterns.countY"),
    p?.countYExpr ?? String(p?.countY ?? 1),
    t("patterns.countPlaceholder"),
  );
  const sy = addSpacingField(
    body,
    t("patterns.gapY"),
    { mm: p?.spacingY ?? 0, expr: p?.spacingYExpr },
    doc,
  );

  const modeInp = addSelect(body, t("patterns.spacingIs"), [
    ["step", t("patterns.centreToCentre")],
    ["gap", t("patterns.gapBetween")],
  ]);
  // A NEW pattern starts as a seamless tiling: the distance you care about when
  // filling a panel is the space BETWEEN copies, and zero of it is the case that
  // is fiddliest to reach by hand. An EXISTING pattern keeps what it stored, and
  // an absent mode still means centre-to-centre, so no saved file shifts.
  modeInp.value = p?.spacingMode ?? (existing ? "step" : "gap");

  // The field label carries the meaning, so the number is never ambiguous on its
  // own — reading "Gap X 0" tells you what it does; "Spacing X 0" would not.
  const relabelSpacing = () => {
    const gap = modeInp.value === "gap";
    sx.relabel(gap ? t("patterns.gapX") : t("patterns.spacingX"));
    sy.relabel(gap ? t("patterns.gapY") : t("patterns.spacingY"));
  };
  relabelSpacing();
  modeInp.addEventListener("change", relabelSpacing);

  // The arithmetic nobody should have to do by hand: butt the copies up against
  // each other. In centre-to-centre that is the motif's own width and height;
  // in gap terms it is simply zero.
  const seamless = addButton(body, t("patterns.matchItemSize"), () => {
    if (modeInp.value === "gap") {
      sx.set(0);
      sy.set(0);
    } else {
      const b = selectionBounds(sourceEntities());
      if (!b) {
        toast(t("patterns.nothingToMeasure"));
        return;
      }
      sx.set(b.max.x - b.min.x);
      sy.set(b.max.y - b.min.y);
    }
    refresh();
  });
  seamless.title = t("patterns.seamlessTip");

  // Size the grid on the canvas instead of typing counts: sweep out the area you
  // want filled and the counts follow, at whatever spacing is set.
  //
  // Click-move-click, not press-drag-release. It is the gesture CAD uses to pick
  // an extent (AutoCAD asks for the opposite corner), and it rides the existing
  // regionPickHandler / regionHoverHandler seam that the toolpath dialog already
  // uses — so a canvas press while a modal is open needs no new plumbing in the
  // app's pointer path, which is the part that would be easy to break.
  const sizeBtn = addButton(body, t("patterns.sizeOnCanvas"), () => {
    if (sizing) {
      stopSizing();
      return;
    }
    const b = selectionBounds(sourceEntities());
    if (!b) {
      toast(t("patterns.nothingToMeasure"));
      return;
    }
    startSizing(b);
  });
  sizeBtn.title = t("patterns.sweepAreaTip");

  const mirXInp = addCheckbox(body, t("patterns.mirrorCols"), p?.mirrorCols === true);
  const mirYInp = addCheckbox(body, t("patterns.mirrorRows"), p?.mirrorRows === true);
  const bnd = boundaryControls(body, doc, existing);
  const links = patternControls(body, doc, existing, bnd.sourceIds);

  const infoEl = addInfo(body, "");
  const sourceEntities = (): Entity[] =>
    bnd
      .sourceIds()
      .map((id) => doc.entities.find((e) => e.id === id))
      .filter(Boolean) as Entity[];
  // Re-applying replaces the copies that are already there, so the ghost stands
  // in for them rather than being drawn on top of them.
  const replaced = new Set(existing ? existing.instanceIds.flat() : []);
  const refresh = () => {
    const cx = resolveCount(cxInp.value, doc, 1);
    const cy = resolveCount(cyInp.value, doc, 1);
    links.refresh(cx && cy ? cx * cy : 0);
    infoEl.textContent =
      cx === null || cy === null
        ? t("patterns.invalidCount")
        : t("patterns.gridInfo", { n: cx * cy, cx, cy });
    if (!onPreview) return;
    const gapX = sx.read()?.mm ?? null;
    const gapY = sy.read()?.mm ?? null;
    // A half-typed field clears the ghost rather than leaving the last good
    // layout up, which would read as a preview of what is now on screen.
    if (cx === null || cy === null || gapX === null || gapY === null) {
      onPreview(null);
      return;
    }
    onPreview(
      entityPreviews(
        previewPatternCopies(
          doc,
          bnd.sourceIds(),
          {
            kind: "linear",
            params: {
              countX: cx,
              countY: cy,
              spacingX: gapX,
              spacingY: gapY,
              mirrorCols: mirXInp.checked,
              mirrorRows: mirYInp.checked,
              spacingMode: modeInp.value === "gap" ? "gap" : "step",
            },
          },
          bnd.boundaryId(),
          links.preview(),
        ),
      ),
      replaced,
    );
  };
  // --- sizing the grid by sweeping the canvas -------------------------------
  let sizing = false;
  function stopSizing(): void {
    sizing = false;
    doc.regionHoverHandler = null;
    doc.regionPickHandler = null;
    sizeBtn.textContent = t("patterns.sizeOnCanvas");
    sizeBtn.classList.remove("tp-apply-btn");
  }
  function startSizing(b: { min: Vec2; max: Vec2 }): void {
    sizing = true;
    sizeBtn.textContent = t("patterns.sweepingClickToSet");
    sizeBtn.classList.add("tp-apply-btn");
    const w = b.max.x - b.min.x;
    const h = b.max.y - b.min.y;
    doc.regionHoverHandler = (world) => {
      // The step is what a count actually advances by, so gap mode has to be
      // resolved here too — otherwise the grid you sweep out and the grid you
      // get would disagree, which is the one thing the preview must never do.
      const gap = modeInp.value === "gap";
      const gapX = sx.read()?.mm ?? 0;
      const gapY = sy.read()?.mm ?? 0;
      const stepX = gap ? w + gapX : gapX;
      const stepY = gap ? h + gapY : gapY;
      cxInp.value = String(countAcross(world.x - b.min.x, w, stepX));
      cyInp.value = String(countAcross(world.y - b.min.y, h, stepY));
      refresh();
    };
    doc.regionPickHandler = () => {
      stopSizing();
      return true; // consumed: the click sets the size, it does not also select
    };
  }

  for (const inp of [cxInp, sx.inp, cyInp, sy.inp, mirXInp, mirYInp, ...bnd.inputs])
    inp.addEventListener("input", refresh);
  modeInp.addEventListener("change", refresh);
  refresh();

  addFooter(dialog, backdrop, editing ? t("patterns.reapply") : t("patterns.create"), () => {
    const countX = resolveCount(cxInp.value, doc, 1);
    const countY = resolveCount(cyInp.value, doc, 1);
    const readX = sx.read();
    const readY = sy.read();
    if (countX === null || countY === null) {
      toast(t("patterns.invalidCountName"));
      return false;
    }
    if (readX === null || readY === null) {
      toast(t("patterns.invalidSpacing"));
      return false;
    }
    const spacingX = readX.mm;
    const spacingY = readY.mm;
    // A step of zero puts every copy exactly on the original. The drawing looks
    // unchanged — three circles at 30,30 read as one — while the toolpath cuts
    // the same contour once per copy: repeated plunges into the same hole.
    // Refused rather than warned, because the damage is invisible until the
    // machine is running.
    //
    // The test is the STEP, not the number in the box. In gap mode a 0 is the
    // seamless tiling this dialog now opens with, and only a gap as negative as
    // the motif is wide collapses it back onto itself.
    const b = selectionBounds(sourceEntities());
    const gapMode = modeInp.value === "gap";
    const stepX = gapMode ? (b ? b.max.x - b.min.x : 0) + spacingX : spacingX;
    const stepY = gapMode ? (b ? b.max.y - b.min.y : 0) + spacingY : spacingY;
    // A negative STEP is not a collapse: the copies run the other way. A nest
    // that turns a patterned part writes one (a quarter-turned pattern runs one
    // axis backwards), and re-applying that pattern must not be refused. In gap
    // mode the step is width + gap, so ≤ 0 is the gap eating the motif.
    const collapses = (step: number) => (gapMode ? step <= 0 : step === 0);
    if ((countX > 1 && collapses(stepX)) || (countY > 1 && collapses(stepY))) {
      toast(gapMode ? t("patterns.negativeGap") : t("patterns.zeroSpacing"));
      return false;
    }
    if (countX === 1 && countY === 1) {
      // Editing is allowed through: the engine collapses a pattern back to 1x1
      // correctly, removing its copies. Returning here blocked that and said
      // nothing, so winding a pattern back to one looked like a dead button.
      if (!editing) {
        toast(t("patterns.needMoreThanOne"));
        return false;
      }
    }

    const params: LinearPatternParams = {
      countX,
      countY,
      spacingX,
      spacingY,
      mirrorCols: mirXInp.checked,
      mirrorRows: mirYInp.checked,
      spacingMode: modeInp.value === "gap" ? "gap" : "step",
      countXExpr: isPlainNumber(cxInp.value) ? undefined : cxInp.value.trim(),
      countYExpr: isPlainNumber(cyInp.value) ? undefined : cyInp.value.trim(),
      spacingXExpr: readX.expr,
      spacingYExpr: readY.expr,
    };

    pushHistory();

    if (editing) {
      existing!.boundaryId = bnd.boundaryId();
      links.apply(existing!);
      regenerateLinearPattern(doc, existing!, params);
    } else {
      links.apply(createLinearPattern(doc, bnd.sourceIds(), params, bnd.boundaryId()));
    }
    doc.emitChange();
    return true;
  });

  document.body.appendChild(backdrop);
}

// ---------------------------------------------------------------------------
// Circular pattern dialog

function buildCircularDialog(
  doc: CADDocument,
  pushHistory: () => void,
  existing: CircularPatternDef | null,
  onPreview?: PreviewSink,
): void {
  const editing = existing !== null;
  const p = existing?.params;

  // Default centre: centroid of selected (or source) bounds.
  let defCx = 0,
    defCy = 0;
  const refEnts = existing
    ? (existing.sourceIds
        .map((id) => doc.entities.find((e) => e.id === id))
        .filter(Boolean) as Entity[])
    : doc.selected;
  if (refEnts.length > 0) {
    for (const e of refEnts) {
      const b = e.bounds();
      defCx += (b.min.x + b.max.x) / 2;
      defCy += (b.min.y + b.max.y) / 2;
    }
    defCx /= refEnts.length;
    defCy /= refEnts.length;
  }
  // In a part, a ring of holes goes round the middle of the part. Round their own
  // middle, one hole would only be copied on top of itself.
  const at = existing ? null : inPart(doc);
  if (at) {
    defCx = (at.part.min.x + at.part.max.x) / 2;
    defCy = (at.part.min.y + at.part.max.y) / 2;
  }

  const backdrop = makeBackdrop(() => onPreview?.(null));
  if (onPreview) backdrop.classList.add("tp-backdrop--peek");
  const dialog = makeDialog(
    backdrop,
    editing ? t("patterns.editCircularTitle") : t("patterns.circularTitle"),
  );
  const body = dialog.querySelector(".tp-dialog-body") as HTMLElement;

  const cntInp = addTextField(
    body,
    t("patterns.count"),
    p?.countExpr ?? String(p?.count ?? 6),
    t("patterns.countPlaceholder"),
  );
  // Labelled and read in the document's unit, like every other length field —
  // and in WCS, like every other POSITION the app shows. `Pattern.cx/cy` stay
  // world; only this dialog's frame changes, so no saved file moves.
  const cu = doc.displayUnit;
  const { ox: pox, oy: poy } = resolveOrigin(doc);
  const cxInp2 = addTextField(
    body,
    t("patterns.centreX", { unit: cu }),
    formatLength((p?.cx ?? defCx) - pox, cu),
    "",
  );
  const cyInp2 = addTextField(
    body,
    t("patterns.centreY", { unit: cu }),
    formatLength((p?.cy ?? defCy) - poy, cu),
    "",
  );
  /** Field text (WCS, display unit) -> the world mm the pattern stores. */
  const readCentre = (text: string, offset: number): number | null => {
    const v = typedLength(text, cu);
    return v === null ? null : v + offset;
  };
  const angInp = addTextField(
    body,
    t("patterns.totalAngle"),
    String(Math.round(((p?.totalAngle ?? Math.PI * 2) / Math.PI) * 180)),
    "",
  );

  const infoEl = addInfo(body, "");
  const sourceIds = existing ? existing.sourceIds : doc.selected.map((e) => e.id);
  const links = patternControls(body, doc, existing, () => sourceIds);
  const replaced = new Set(existing ? existing.instanceIds.flat() : []);
  const refresh = () => {
    const n = resolveCount(cntInp.value, doc, 2);
    links.refresh(n ?? 0);
    const deg = parseFloat(angInp.value);
    const full = Math.abs(deg - 360) < 0.1;
    infoEl.textContent =
      n === null
        ? t("patterns.invalidCount")
        : full
          ? t("patterns.circularInfoFull", { n })
          : t("patterns.circularInfoArc", { n, deg });
    if (!onPreview) return;
    const ccx = readCentre(cxInp2.value, pox);
    const ccy = readCentre(cyInp2.value, poy);
    if (n === null || ccx === null || ccy === null || !Number.isFinite(deg)) {
      onPreview(null);
      return;
    }
    onPreview(
      entityPreviews(
        previewPatternCopies(
          doc,
          sourceIds,
          {
            kind: "circular",
            params: { count: n, cx: ccx, cy: ccy, totalAngle: deg * (Math.PI / 180) },
          },
          existing?.boundaryId,
          links.preview(),
        ),
      ),
      replaced,
    );
  };
  for (const inp of [cntInp, cxInp2, cyInp2, angInp]) inp.addEventListener("input", refresh);
  refresh();

  addFooter(dialog, backdrop, editing ? t("patterns.reapply") : t("patterns.create"), () => {
    const count = resolveCount(cntInp.value, doc, 2);
    const cx = readCentre(cxInp2.value, pox) ?? Number.NaN;
    const cy = readCentre(cyInp2.value, poy) ?? Number.NaN;
    const totalAngle = (parseFloat(angInp.value) || 360) * (Math.PI / 180);
    if (count === null) {
      toast(t("patterns.invalidCountName"));
      return false;
    }
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(totalAngle)) {
      toast(t("patterns.invalidValues"));
      return false;
    }

    // Turning a circle about ITS OWN centre leaves it where it is, so every copy lands on the
    // original. The drawing looks unchanged (six circles at 70,90 read as one) while a Drill
    // toolpath plunges the same hole six times. And this is what the dialog OPENS with for a
    // single circle, because its default centre is the centroid of the selection. Refused rather
    // than warned, for the reason the linear dialog refuses a step of 0: the damage is invisible
    // until the machine is running. 0.05 mm is a hair either side of the two decimals the field
    // shows; copies that close are the same hole to a cutter.
    const stacked = refEnts.some(
      (e) => e instanceof CircleEntity && Math.hypot(e.center.x - cx, e.center.y - cy) < 0.05,
    );
    if (stacked && count > 1) {
      toast(t("patterns.circleOnCentre"));
      return false;
    }

    const params: CircularPatternParams = {
      count,
      cx,
      cy,
      totalAngle,
      countExpr: isPlainNumber(cntInp.value) ? undefined : cntInp.value.trim(),
    };

    pushHistory();

    if (editing) {
      links.apply(existing!);
      regenerateCircularPattern(doc, existing!, params);
    } else {
      links.apply(
        createCircularPattern(
          doc,
          doc.selected.map((e) => e.id),
          params,
        ),
      );
    }
    doc.emitChange();
    return true;
  });

  document.body.appendChild(backdrop);
}

export function openHexPatternDialog(
  doc: CADDocument,
  pushHistory: () => void,
  onPreview?: PreviewSink,
): void {
  const existing = findPatternInSelection(doc, "hex");
  if (existing) {
    buildHexDialog(doc, pushHistory, existing, onPreview);
  } else {
    if (doc.selected.length === 0) {
      toast(t("patterns.selectFirst"));
      return;
    }
    buildHexDialog(doc, pushHistory, null, onPreview);
  }
}

// ---------------------------------------------------------------------------
// Hexagonal pattern dialog

function buildHexDialog(
  doc: CADDocument,
  pushHistory: () => void,
  existing: HexPatternDef | null,
  onPreview?: PreviewSink,
): void {
  const editing = existing !== null;
  const p = existing?.params;

  const backdrop = makeBackdrop(() => onPreview?.(null));
  if (onPreview) backdrop.classList.add("tp-backdrop--peek");
  const dialog = makeDialog(
    backdrop,
    editing ? t("patterns.editHexTitle") : t("patterns.hexTitle"),
  );
  const body = dialog.querySelector(".tp-dialog-body") as HTMLElement;

  const colsInp = addTextField(
    body,
    t("patterns.columns"),
    p?.colsExpr ?? String(p?.cols ?? 5),
    t("patterns.countPlaceholder"),
  );
  const rowsInp = addTextField(
    body,
    t("patterns.rows"),
    p?.rowsExpr ?? String(p?.rows ?? 5),
    t("patterns.countPlaceholder"),
  );
  // One pitch, not two: the across-stagger spacing is spacing*sqrt(3)/2, and
  // exposing it separately would let you type a lattice that is not hexagonal.
  const pitch = addSpacingField(
    body,
    t("patterns.spacing"),
    { mm: p?.spacing ?? 20, expr: p?.spacingExpr },
    doc,
  );
  const orientInp = addSelect(body, t("patterns.stagger"), [
    ["row", t("patterns.rows")],
    ["column", t("patterns.columns")],
  ]);
  orientInp.value = p?.orientation ?? "row";
  const bnd = boundaryControls(body, doc, existing);

  const infoEl = addInfo(body, "");
  const replaced = new Set(existing ? existing.instanceIds.flat() : []);
  const refresh = () => {
    const cols = resolveCount(colsInp.value, doc, 1);
    const rows = resolveCount(rowsInp.value, doc, 1);
    const spacing = pitch.read()?.mm ?? null;
    infoEl.textContent =
      cols === null || rows === null
        ? t("patterns.invalidCount")
        : t("patterns.hexInfo", { n: cols * rows, cols, rows });
    if (!onPreview) return;
    if (cols === null || rows === null || spacing === null) {
      onPreview(null);
      return;
    }
    onPreview(
      entityPreviews(
        previewPatternCopies(
          doc,
          bnd.sourceIds(),
          {
            kind: "hex",
            params: {
              cols,
              rows,
              spacing,
              orientation: orientInp.value === "column" ? "column" : "row",
            },
          },
          bnd.boundaryId(),
        ),
      ),
      replaced,
    );
  };
  for (const inp of [colsInp, rowsInp, pitch.inp, ...bnd.inputs])
    inp.addEventListener("input", refresh);
  orientInp.addEventListener("change", refresh);
  refresh();

  addFooter(dialog, backdrop, editing ? t("patterns.reapply") : t("patterns.create"), () => {
    const cols = resolveCount(colsInp.value, doc, 1);
    const rows = resolveCount(rowsInp.value, doc, 1);
    const read = pitch.read();
    if (cols === null || rows === null) {
      toast(t("patterns.invalidCountName"));
      return false;
    }
    if (read === null) {
      toast(t("patterns.invalidSpacing"));
      return false;
    }
    const spacing = read.mm;
    // Same refusal as the linear dialog: zero pitch stacks every copy on the
    // original, invisible on screen and cut once per copy on the machine.
    if (cols * rows > 1 && spacing === 0) {
      toast(t("patterns.zeroSpacing"));
      return false;
    }
    if (cols === 1 && rows === 1 && !editing) {
      toast(t("patterns.needMoreThanOne"));
      return false;
    }

    const params: HexPatternParams = {
      cols,
      rows,
      spacing,
      orientation: orientInp.value === "column" ? "column" : "row",
      colsExpr: isPlainNumber(colsInp.value) ? undefined : colsInp.value.trim(),
      rowsExpr: isPlainNumber(rowsInp.value) ? undefined : rowsInp.value.trim(),
      spacingExpr: read.expr,
    };

    pushHistory();
    if (editing) {
      existing!.boundaryId = bnd.boundaryId();
      regenerateHexPattern(doc, existing!, params);
    } else {
      createHexPattern(doc, bnd.sourceIds(), params, bnd.boundaryId());
    }
    return true;
  });

  document.body.appendChild(backdrop);
}

// ---------------------------------------------------------------------------
// Helpers

/**
 * The one selected closed shape that encloses everything else selected — the
 * panel, when you select a panel and a motif together.
 *
 * This is how a boundary is chosen without a modal pick step: you already had to
 * select the motif, so selecting the panel with it says which shape confines it.
 * Ambiguity is refused rather than guessed — two nested rectangles return null,
 * because picking the outer one for you is the kind of quiet decision that gets
 * cut into a part.
 */
function enclosingBoundary(doc: CADDocument): Entity | null {
  const sel = doc.selected;
  if (sel.length < 2) return null;
  const found = sel.filter((c) => {
    const poly = closedOutline(c);
    return poly !== null && sel.every((o) => o === c || rectInsidePolygon(o.bounds(), poly));
  });
  return found.length === 1 ? found[0] : null;
}

/**
 * The selected entities' pattern of the given kind, narrowed to that kind's
 * variant so the dialog reads its params without a cast. Keyed off
 * PatternDef["kind"], so a new kind is accepted here with no edit.
 */
function findPatternInSelection<K extends PatternDef["kind"]>(
  doc: CADDocument,
  kind: K,
): Extract<PatternDef, { kind: K }> | null {
  const selIds = new Set(doc.selected.map((e) => e.id));
  for (const pat of doc.patterns) {
    if (pat.kind !== kind) continue;
    const allIds = new Set([...pat.sourceIds, ...pat.instanceIds.flat()]);
    if ([...selIds].some((id) => allIds.has(id))) return pat as Extract<PatternDef, { kind: K }>;
  }
  return null;
}

/** Resolve a count field value to a whole number ≥ min (expression or literal). */
function resolveCount(raw: string, doc: CADDocument, min: number): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = evalExpr(trimmed, formulaNames(doc).vars) ?? parseFloat(trimmed);
  return Number.isFinite(n) ? Math.max(min, Math.round(n)) : null;
}

/** A spacing as the pattern stores it: mm, and the formula that gives it if there is one. */
interface Spacing {
  mm: number;
  expr?: string;
}

interface SpacingField {
  inp: HTMLInputElement;
  /** Null when the text is neither a length nor a formula. */
  read(): Spacing | null;
  set(mm: number): void;
  relabel(label: string): void;
}

/** A spacing box in the document's unit, which its label names. */
function addSpacingField(
  body: HTMLElement,
  label: string,
  start: Spacing,
  doc: CADDocument,
): SpacingField {
  const unit = doc.displayUnit;
  const named = (text: string) => `${text} (${unit})`;
  const text = ({ mm, expr }: Spacing) =>
    expr === undefined ? trimNumber(fromMM(mm, unit)) : shownFormula(expr, unit, formulaNames(doc));
  // What the box was given, so text nobody touched reads back as exactly that and
  // not as what the display rounds it to.
  let given = { text: text(start), spacing: start };
  const inp = addTextField(body, named(label), given.text, t("patterns.lengthPlaceholder", { unit }));
  return {
    inp,
    read() {
      const raw = inp.value.trim();
      if (raw === given.text) return given.spacing;
      const mm = typedLength(raw, unit);
      if (mm !== null) return { mm };
      const names = formulaNames(doc);
      const expr = typedFormula(raw, unit, names);
      const value = evalExpr(expr, names.vars);
      return value === null ? null : { mm: value, expr };
    },
    set(mm) {
      given = { text: text({ mm }), spacing: { mm } };
      inp.value = given.text;
    },
    relabel(next) {
      const l = inp.parentElement?.querySelector("label");
      if (l) l.textContent = named(next);
    },
  };
}

function isPlainNumber(s: string): boolean {
  return Number.isFinite(parseFloat(s.trim())) && Number.isNaN(Number(s.trim())) === false;
}

// ---------------------------------------------------------------------------
// DOM helpers

function makeBackdrop(onClose?: () => void): BackdropEl {
  let unregister: () => void = () => {};
  const el = Object.assign(document.createElement("div"), {
    close: () => {
      onClose?.();
      unregister();
      el.remove();
    },
  }) as BackdropEl;
  el.className = "tp-backdrop";
  el.addEventListener("click", (e) => {
    if (e.target === el) el.close();
  });
  unregister = registerModal(el, el.close);
  return el;
}

function makeDialog(backdrop: HTMLElement, title: string): HTMLElement {
  const dialog = document.createElement("div");
  dialog.className = "tp-dialog";
  dialog.style.width = "320px";
  dialog.addEventListener("click", (e) => e.stopPropagation());

  const hdr = document.createElement("div");
  hdr.className = "tp-dialog-header";
  const h3 = document.createElement("h3");
  h3.textContent = title;
  hdr.appendChild(h3);
  dialog.appendChild(hdr);

  const body = document.createElement("div");
  body.className = "tp-dialog-body";
  dialog.appendChild(body);

  backdrop.appendChild(dialog);
  return dialog;
}

function addTextField(
  body: HTMLElement,
  label: string,
  value: string,
  placeholder: string,
): HTMLInputElement {
  const g = document.createElement("div");
  g.className = "tp-field";
  const l = document.createElement("label");
  l.textContent = label;
  const inp = document.createElement("input");
  inp.type = "text";
  inp.className = "dim";
  inp.value = value;
  inp.placeholder = placeholder;
  inp.style.width = "120px";
  g.appendChild(l);
  g.appendChild(inp);
  body.appendChild(g);
  return inp;
}

/**
 * The "confine to the enclosing shape" control, plus the two readings the
 * dialogs need from it: which entities are the MOTIF, and which one (if any) is
 * the boundary.
 *
 * Off by default. Selecting a rectangle around your motif and patterning has
 * always meant "pattern both", and silently reinterpreting that as "confine to
 * it" would change what an existing gesture does.
 *
 * Offered for the tiling kinds only. A boundary confines a TILING; a circular
 * pattern is an arrangement about a centre, and "the part of a bolt circle that
 * fits in this panel" is not a thing anyone asks for.
 */
function boundaryControls(
  body: HTMLElement,
  doc: CADDocument,
  existing: { sourceIds: EntityId[]; boundaryId?: EntityId } | null,
): {
  inputs: HTMLInputElement[];
  sourceIds: () => EntityId[];
  boundaryId: () => EntityId | undefined;
} {
  const stored =
    existing?.boundaryId !== undefined
      ? (doc.entities.find((e) => e.id === existing.boundaryId) ?? null)
      : null;
  const candidate = stored ?? (existing ? null : enclosingBoundary(doc));
  if (!candidate) {
    const ids = existing ? existing.sourceIds : doc.selected.map((e) => e.id);
    return { inputs: [], sourceIds: () => ids, boundaryId: () => undefined };
  }

  const label =
    candidate.type === "rectangle" ? t("patterns.fillRectOnly") : t("patterns.fillShapeOnly");
  const inp = addCheckbox(body, label, stored !== null);
  const selected = doc.selected.map((e) => e.id);
  return {
    inputs: [inp],
    sourceIds: () =>
      existing
        ? existing.sourceIds
        : inp.checked
          ? selected.filter((id) => id !== candidate.id)
          : selected,
    boundaryId: () => (inp.checked ? candidate.id : undefined),
  };
}

/** A labelled native select, laid out like the text fields above it. */
function addSelect(
  body: HTMLElement,
  label: string,
  options: ReadonlyArray<readonly [string, string]>,
): HTMLSelectElement {
  const g = document.createElement("div");
  g.className = "tp-field";
  const l = document.createElement("label");
  l.textContent = label;
  const sel = document.createElement("select");
  for (const [value, text] of options) {
    const o = document.createElement("option");
    o.value = value;
    o.textContent = text;
    sel.appendChild(o);
  }
  g.appendChild(l);
  g.appendChild(sel);
  body.appendChild(g);
  return sel;
}

/**
 * How many copies fit across `swept`, given a motif `extent` wide and a `step`
 * between copies.
 *
 * The first copy occupies the motif's own footprint, so one always fits; each
 * further one needs a whole step. A zero or negative step would divide by
 * nothing, and means "no room to advance", so it yields the single copy.
 */
export function countAcross(swept: number, extent: number, step: number): number {
  if (!(step > 0)) return 1;
  // Copy i spans [i*step, i*step + extent], so it fits when i*step + extent <=
  // swept. That largest i, plus the first copy.
  return Math.max(1, Math.floor((Math.abs(swept) - extent) / step) + 1);
}

/** A number as short as it can be written without losing the value. */
function trimNumber(v: number): string {
  return String(Math.round(v * 1e4) / 1e4);
}

/** A full-width action button, laid out like the fields above it. */
function addButton(body: HTMLElement, label: string, onClick: () => void): HTMLButtonElement {
  const g = document.createElement("div");
  g.className = "tp-field";
  const spacer = document.createElement("label");
  spacer.textContent = "";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn";
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  g.appendChild(spacer);
  g.appendChild(btn);
  body.appendChild(g);
  return btn;
}

/** A labelled native checkbox, laid out like the text fields above it. */
function addCheckbox(body: HTMLElement, label: string, checked: boolean): HTMLInputElement {
  const g = document.createElement("div");
  g.className = "tp-field";
  const l = document.createElement("label");
  l.textContent = label;
  const inp = document.createElement("input");
  inp.type = "checkbox";
  inp.setAttribute("aria-label", label);
  inp.checked = checked;
  g.appendChild(l);
  g.appendChild(inp);
  body.appendChild(g);
  return inp;
}

/** Draft only. Cancel must not change an operation or restore a suppressed cut. */
function patternControls(
  body: HTMLElement,
  doc: CADDocument,
  existing: PatternDef | null,
  sourceIds: () => string[],
) {
  const suppressed = new Set(existing?.suppressedKeys);
  for (const key of suppressed) {
    // "row,column" counted from 0, or the number of steps round the circle from the master.
    const [row, col] = key.split(",").map(Number);
    const label =
      col === undefined
        ? t("patterns.restoreStep", { n: row })
        : t("patterns.restoreAt", { row: row + 1, col: col + 1 });
    const restore = addCheckbox(body, label, false);
    restore.addEventListener("input", () => {
      if (restore.checked) suppressed.delete(key);
      else suppressed.add(key);
      body.querySelector("input")?.dispatchEvent(new Event("input"));
    });
  }
  const section = document.createElement("div");
  section.style.cssText = "border-top:1px solid var(--border);padding-top:8px";
  body.appendChild(section);
  const excluded = new Set(existing?.excludedOpIds);
  let order = existing?.machiningOrder ?? "operation";
  let selection = "";
  let summary: HTMLElement | undefined;
  let activeCount = 0;
  let total = 0;
  function summarize() {
    if (summary)
      summary.textContent = t("patterns.linkedSummary", { n: activeCount, total });
  }
  function refresh(n: number) {
    total = n;
    summarize();
    const ids = new Set([...sourceIds(), ...(existing?.instanceIds.flat() ?? [])]);
    const key = JSON.stringify([...ids]);
    if (selection === key) return;
    selection = key;
    section.replaceChildren();
    const relevant = doc.operations.filter((op) =>
      opTargetEntityIds(expandOpPatternTargets(op, doc)).some((id) => ids.has(id)),
    );
    section.hidden = relevant.length === 0;
    if (!relevant.length) return;
    const all = addCheckbox(section, t("patterns.includeToolpaths"), true);
    summary = addInfo(section, "");
    const checks: HTMLInputElement[] = [];
    const update = () => {
      const count = checks.filter((c) => c.checked).length;
      activeCount = count;
      summarize();
      all.checked = count === checks.length && count > 0;
      all.indeterminate = count > 0 && count < checks.length;
      all.disabled = !checks.length;
    };
    for (const op of relevant) {
      const enabled = op.followPattern !== false;
      const box = addCheckbox(section, op.name, enabled && !excluded.has(op.id));
      box.parentElement!.style.paddingLeft = "14px";
      box.disabled = !enabled;
      if (!enabled) {
        addInfo(section, t("patterns.turnOnFollow"));
        continue;
      }
      checks.push(box);
      box.addEventListener("change", () => {
        if (box.checked) excluded.delete(op.id);
        else excluded.add(op.id);
        update();
      });
      const partial = op.regions?.some((r) =>
        r.containingLoops.some((loop) => {
          const inside = loop.filter((id) => ids.has(regionRefBaseId(id)));
          return inside.length && inside.length !== loop.length;
        }),
      );
      if (partial) addInfo(section, t("patterns.incompleteBoundary"));
      else if ([...op.entityIds, ...(op.islandIds ?? [])].some((id) => !ids.has(id)))
        addInfo(section, t("patterns.onlySelectedRepeat"));
    }
    all.addEventListener("change", () => {
      const checked = all.checked;
      for (const box of checks) {
        box.checked = checked;
        box.dispatchEvent(new Event("change"));
      }
    });
    update();
    if (!checks.length) return;
    const options: [string, string][] = [
      ["operation", t("patterns.orderOperation")],
      ["instance", t("patterns.orderInstance")],
    ];
    if (!doc.isLaser && !doc.isTufting) options.push(["tool", t("patterns.orderTool")]);
    const select = addSelect(section, t("patterns.order"), options);
    select.setAttribute("aria-label", t("patterns.order"));
    select.value = order;
    const hint = addInfo(section, "");
    const showOrderHint = () => {
      hint.textContent =
        order === "tool"
          ? t("patterns.orderToolHint")
          : order === "instance"
            ? t("patterns.orderInstanceHint")
            : t("patterns.orderOperationHint");
    };
    select.addEventListener("change", () => {
      order = select.value as typeof order;
      showOrderHint();
    });
    showOrderHint();
  }
  return {
    refresh,
    preview: () => (existing ? { ...existing, suppressedKeys: [...suppressed] } : undefined),
    apply(pat: PatternDef) {
      pat.excludedOpIds = excluded.size ? [...excluded] : undefined;
      pat.suppressedKeys = suppressed.size ? [...suppressed] : undefined;
      pat.machiningOrder = order === "operation" ? undefined : order;
    },
  };
}

function addInfo(body: HTMLElement, text: string): HTMLElement {
  const el = document.createElement("div");
  el.className = "tp-field-info";
  el.style.cssText = "font-size:11px;color:var(--text-dim);padding:2px 0 6px";
  el.textContent = text;
  body.appendChild(el);
  return el;
}

/**
 * `onApply` returns false to keep the dialog open.
 *
 * It used to return nothing and the footer closed regardless, so every one of
 * the validation toasts below fired as the dialog vanished — taking the other
 * three fields with it. Being told what was wrong is not much use once the form
 * that was wrong has gone.
 */
function addFooter(
  dialog: HTMLElement,
  backdrop: BackdropEl,
  applyLabel: string,
  onApply: () => boolean,
): void {
  const ftr = document.createElement("div");
  ftr.className = "tp-dialog-footer";

  const cancelBtn = document.createElement("button");
  cancelBtn.className = "btn";
  cancelBtn.textContent = t("common.cancel");
  cancelBtn.addEventListener("click", () => backdrop.close());

  const applyBtn = document.createElement("button");
  applyBtn.className = "btn tp-apply-btn";
  applyBtn.textContent = applyLabel;
  applyBtn.addEventListener("click", () => {
    if (onApply()) backdrop.close();
  });

  ftr.appendChild(cancelBtn);
  ftr.appendChild(applyBtn);
  dialog.appendChild(ftr);
}
