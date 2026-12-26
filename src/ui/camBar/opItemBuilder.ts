/**
 * Builds individual operation cards for the toolpaths list in the CAM bar.
 */

import { opFace } from "../../cam/flip";
import { addPreset, newPresetId, presetKindForOpType } from "../../cam/laserPresets";
import { opPatternTargetCount } from "../../cam/patternExpand";
import { shareReliefImage } from "../../cam/reliefOps";
import { formatDuration } from "../../cam/timeEstimate";
import { dragKnifeOffset } from "../../cam/dragKnife";
import { threadName } from "../../cam/threadOp";
import { isTuftOp, tuftFillAngle, tuftRowSpacing } from "../../cam/tuftgcode";
import {
  type CAMOperation,
  type CAMOpType,
  DEFAULTS,
  isKnownOpType,
  resolveOpLaser,
  startDepthOf,
} from "../../cam/types";
import { formatFeed, formatLength } from "../../core/units";
import { t, tPlural } from "../../i18n";
import type { CADDocument } from "../../model/document";
import { promptDialog } from "../modal";
import { getToolTypeLabel } from "../modelLabels";
import { STATE_ICONS } from "../stateIcons";
import { toast } from "../toast";
import { getBeamLayer } from "./dialog/dialogDom";
import { tuftFillDirLabel } from "./tuftLabels";
import { opColor as paletteColor } from "./opColors";
import { comboOf } from "../camBarHelpers";
import { labelFor, OP_TYPE_BY_COMBO } from "./opTypeInfo";
import { type OpEstimateManager, setEstimateLabel } from "./opEstimateManager";

/**
 * The three-letter type badge on a toolpath card.
 *
 * A `Record<CAMOpType, …>` on purpose. This was a nested ternary whose last
 * branch was a bare `: "DRL"` — so every type it did not name fell through to
 * the drill badge. It happened to name nine of the ten, but an eleventh op type
 * would have shipped labelled DRL with nothing red: `adding a CAM op type`
 * already touches a dozen places, and a fall-through is the one shape that
 * cannot be the compiler's problem. A Record of the union is: leave a type out
 * and `tsc` names it.
 *
 * `profile` is the exception, and stays at the call site — it is the one type
 * whose badge depends on a field (`side`), reading IN or OUT.
 */
const OP_BADGE: Record<CAMOpType, string> = {
  profile: "OUT", // overridden per `op.side`; see the call site
  pocket: "PKT",
  engrave: "ENG",
  drill: "DRL",
  chamfer: "CHM",
  vcarve: "VCV",
  inlay: "INL",
  "relief-rough": "RUF",
  score: "SCR",
  face: "FCE",
  "tuft-line": "TLN",
  "tuft-fill": "TFL",
  "drag-knife": "KNF",
  thread: "THR",
};

export interface OpItemCallbacks {
  onHighlightOp: (id: string | null) => void;
  onToggleSelectOp: (id: string, selected: boolean) => void;
  onEditOp: (op: CAMOperation) => void;
  onDeleteOp: (op: CAMOperation) => void;
  /** Delete several operations in one history step (a relief job's two passes). */
  onDeleteOps: (ops: CAMOperation[]) => void;
  onExportOp: (op: CAMOperation, index: number) => void;
  /** Export several operations into ONE program — a relief job's two passes. */
  onExportOps: (ops: CAMOperation[], name: string) => void;
  /** Show/hide this op's cutter path on the 2-D canvas (the eye). */
  onToggleOpVisibility: (id: string) => void;
  /** Show/hide several operations' cutter paths together (a relief job's two passes). */
  onToggleOpsVisibility: (ids: string[]) => void;
  onReorderOps: (
    srcIndex: number,
    srcCount: number,
    destIndex: number,
    destCount: number,
    insertBefore: boolean,
  ) => void;
}

export interface OpItemContext extends OpItemCallbacks {
  doc: CADDocument;
  opsList: HTMLElement;
  selectedOpIds: Set<string>;
  highlightedOpId: string | null;
  dragState: { srcIndex: number | null; srcCount: number };
  estimateManager: OpEstimateManager;
}

/**
 * Warn when relief roughing goes deeper than the shallowest matching finish
 * engrave op.
 *
 * The *final* surface is set by the relief FINISH op (an Engrave on the same
 * image). If roughing removes material deeper than the finish op ever cuts, it
 * gouges the part — there is nothing left for the finish pass to clean up.
 * Returns a warning in that case (null when safe, or when there is no finish op
 * to compare against yet).
 */
export function reliefRoughGougeWarning(op: CAMOperation, doc: CADDocument): string | null {
  if (op.type !== "relief-rough") return null;
  const finishDepths = doc.operations
    .filter((o) => o.type === "engrave" && shareReliefImage(op, o, doc))
    .map((o) => Math.abs(o.depth));
  if (finishDepths.length === 0) return null;
  const roughFloor = Math.abs(op.depth) - Math.max(0, op.finishAllowance ?? 0);
  const finishDepth = Math.min(...finishDepths);
  if (roughFloor <= finishDepth + 1e-6) return null;
  // formatLength, not toFixed: depths are mm internally, and this line prints
  // `doc.displayUnit` next to them. Raw, an inch document read "clears to 5.00
  // in" for a 5mm floor — a warning about gouging the part that misstated the
  // depth by 25.4x, which is worse than no unit at all.
  const u = doc.displayUnit;
  return t("opItem.gougeTip", {
    rough: formatLength(roughFloor, u),
    finish: formatLength(finishDepth, u),
    unit: u,
  });
}

/** Human name for a tool type — one place, so the list and the group card agree. */
export function toolLabelOf(op: CAMOperation): string {
  // Translated through the one tool-type table (cam/types getToolTypeLabel), so
  // the list, the group card and the tool library name a cutter the same way.
  return op.toolType === "v-bit"
    ? `${getToolTypeLabel("v-bit")}(${op.vAngle ?? 60}°)`
    : getToolTypeLabel(op.toolType ?? "end-mill");
}

export function buildOpItem(op: CAMOperation, index: number, ctx: OpItemContext): HTMLElement {
  const {
    doc,
    opsList,
    selectedOpIds,
    highlightedOpId,
    dragState,
    estimateManager,
    onHighlightOp,
    onToggleSelectOp,
    onEditOp,
    onDeleteOp,
    onExportOp,
    onToggleOpVisibility,
    onReorderOps,
  } = ctx;

  const item = document.createElement("div");
  item.className = "tp-op-item";
  item.draggable = true;
  // What clicking the row DOES. The selected state itself is `tp-op-active`,
  // added by `CamBar.renderOps` and styled in the operation's own colour — that
  // already existed. What was missing is anywhere saying what the click changes
  // on the DRAWING, which is not guessable from a highlight that also meant
  // "this row is selected" before any path was drawn.
  //
  // "bring forward", not "show": every toolpath's cutter path is already on the
  // drawing. Promising to show one would be a promise the click does not keep.
  const isHighlighted = highlightedOpId === op.id;
  item.title = isHighlighted ? t("opItem.highlighted") : t("opItem.highlightTip");

  item.addEventListener("dragstart", (e) => {
    dragState.srcIndex = index;
    dragState.srcCount = 1;
    e.dataTransfer!.effectAllowed = "move";
    item.classList.add("tp-dragging");
  });
  item.addEventListener("dragend", () => {
    dragState.srcIndex = null;
    item.classList.remove("tp-dragging");
    opsList.querySelectorAll(".tp-drag-over-top,.tp-drag-over-bottom").forEach((el) => {
      el.classList.remove("tp-drag-over-top", "tp-drag-over-bottom");
    });
  });
  item.addEventListener("dragover", (e) => {
    if (dragState.srcIndex === null) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = "move";
    opsList.querySelectorAll(".tp-drag-over-top,.tp-drag-over-bottom").forEach((el) => {
      el.classList.remove("tp-drag-over-top", "tp-drag-over-bottom");
    });
    const rect = item.getBoundingClientRect();
    item.classList.add(
      e.clientY < rect.top + rect.height / 2 ? "tp-drag-over-top" : "tp-drag-over-bottom",
    );
  });
  item.addEventListener("dragleave", (e) => {
    if (!item.contains(e.relatedTarget as Node))
      item.classList.remove("tp-drag-over-top", "tp-drag-over-bottom");
  });
  item.addEventListener("drop", (e) => {
    e.preventDefault();
    item.classList.remove("tp-drag-over-top", "tp-drag-over-bottom");
    const src = dragState.srcIndex;
    if (src === null || src === index) return;
    const insertBefore =
      e.clientY < item.getBoundingClientRect().top + item.getBoundingClientRect().height / 2;
    onReorderOps(src, dragState.srcCount, index, 1, insertBefore);
  });

  item.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).closest(".tp-icon-btn,.tp-drag-handle")) return;
    onHighlightOp(highlightedOpId === op.id ? null : op.id);
  });

  const opColor = paletteColor(doc, op.id);
  item.style.setProperty("--tp-color", opColor);

  // Two-row card: identity on top (checkbox · handle · swatch · badge · name),
  // tool/params summary + actions below. A single row truncated the name to
  // "Pr…" and wrapped the summary one word per line at the default width.
  const topRow = document.createElement("div");
  topRow.className = "tp-op-top";
  const botRow = document.createElement("div");
  botRow.className = "tp-op-bot";

  const sel = document.createElement("input");
  sel.type = "checkbox";
  sel.className = "tp-select";
  sel.title = t("opItem.selectForExport");
  sel.checked = selectedOpIds.has(op.id);
  sel.addEventListener("click", (e) => e.stopPropagation());
  sel.addEventListener("change", () => {
    onToggleSelectOp(op.id, sel.checked);
  });
  topRow.appendChild(sel);

  const handle = document.createElement("span");
  handle.className = "tp-drag-handle";
  handle.textContent = "⠿";
  handle.title = t("opItem.dragToReorder");
  topRow.appendChild(handle);

  const swatch = document.createElement("span");
  swatch.className = "tp-color-swatch";
  topRow.appendChild(swatch);

  const badge = document.createElement("span");
  badge.className = `tp-badge tp-badge-${op.type}`;
  badge.textContent =
    op.type === "profile"
      ? op.side === "on"
        ? "ON"
        : op.side === "outside"
          ? "OUT"
          : "IN"
      : (OP_BADGE[op.type] ?? "?");
  // The three-letter code asks the reader to know that RUF is relief roughing
  // and KNF a drag knife; the tooltip names the type in full. (A cross-section
  // glyph in the chip was tried: at chip height it was unreadable, and the
  // wider chip wrapped the toolpath's name onto a second line.)
  const combo = comboOf(op, doc);
  badge.title = isKnownOpType(op.type)
    ? labelFor(OP_TYPE_BY_COMBO[combo], doc.isLaser ? "laser" : doc.isTufting ? "tufting" : "mill")
    : t("opItem.unknownType", { type: (op as CAMOperation).type });
  topRow.appendChild(badge);

  // Double-sided: mark bottom-face ops so they're distinguishable in the list.
  if (doc.flip && opFace(op) === "bottom") {
    const face = document.createElement("span");
    face.className = "tp-badge";
    face.textContent = "▽ B";
    face.title = t("opItem.bottomFace");
    face.style.cssText = "background:var(--warn);color:#1a1a1a;";
    topRow.appendChild(face);
  }

  const nameEl = document.createElement("div");
  nameEl.className = "tp-op-name";
  nameEl.textContent = op.name;
  nameEl.title = op.name;
  topRow.appendChild(nameEl);

  const info = document.createElement("div");
  info.className = "tp-op-info";
  const params = document.createElement("div");
  params.className = "tp-op-params";
  const toolLabel = toolLabelOf(op);

  // Laser ops have no tool/Z — summarise by power/passes/feed instead of the
  // mill's ⌀/depth (which read as a meaningless "⌀0mm … -3mm" for a laser).
  // All lengths/feeds shown in the document's unit and rounded (raw internal
  // mm otherwise leaked as "-19.0499999…mm").
  // Summarise the numbers the machine will actually run: when the op's layer
  // carries a beam recipe, those are the layer's, not the op's own fields.
  const beam = doc.isLaser ? resolveOpLaser(op, doc.layers, doc.entities) : op;
  const beamLayer =
    doc.isLaser && beam !== op ? getBeamLayer(doc, op.entityIds, op.laserOverride) : null;
  const lenU = (mm: number) => formatLength(mm, doc.displayUnit);
  const feedU = (mmPerMin: number) =>
    `${formatFeed(mmPerMin, doc.displayUnit)} ${doc.displayUnit}/min`;

  params.textContent = doc.isTufting
    ? // A tufting op is a yarn: its stitch speed, and for a fill how far apart
      // the rows are and which way they run.
      feedU(op.feedrate) +
      (op.type === "tuft-fill"
        ? ` · ${t("opItem.tuftRows", {
            spacing: `${lenU(tuftRowSpacing(op))} ${doc.displayUnit}`,
            dir: tuftFillDirLabel(tuftFillAngle(op)).toLocaleLowerCase(),
          })}`
        : "") +
      // The program never stops before the FIRST toolpath — its yarn is loaded
      // before the job starts — so the card doesn't claim one there.
      (op.tuftPause !== false && doc.operations.findIndex(isTuftOp) !== doc.operations.indexOf(op)
        ? ` · ${t("opItem.tuftYarnChange")}`
        : "")
    : doc.isLaser
    ? `${beam.laserPower ?? DEFAULTS.laserPower}% · ${beam.laserPasses ?? DEFAULTS.laserPasses}× · ${feedU(beam.feedrate)}` +
      (op.laserFill
        ? ` · ${t("opItem.fill")}`
        : op.type === "profile" && (beam.kerfWidth ?? 0) > 0
          ? ` · ${t("opItem.kerf", { kerf: lenU(beam.kerfWidth ?? 0) })}`
          : "") +
      (op.type === "profile" && op.perforate?.enabled ? ` · ${t("opItem.perforated")}` : "") +
      // `beam:` rather than a ⚡ glyph. This line is assembled as textContent
      // alongside `⌀` and `·`, which are typographic marks that render from
      // the UI font; the bolt was the one emoji in it, and it named the layer
      // recipe by a picture nobody can guess from.
      (beamLayer ? ` · ${t("opItem.beamLayer", { layer: beamLayer.name })}` : "")
    : op.type === "drag-knife"
    ? // A knife has no diameter or spindle; its offset is what sets it apart.
      `T${op.toolNumber} ${t("opItem.dragKnife", { offset: `${lenU(dragKnifeOffset(op))} ${doc.displayUnit}` })}  ${lenU(op.depth)}`
    : op.type === "thread"
    ? `T${op.toolNumber} ${toolLabel} · ${threadName(op, doc.displayUnit)}  ${lenU(op.depth)}`
    : `T${op.toolNumber} ⌀${lenU(op.diameter)} ${toolLabel}  ${lenU(op.depth)}` +
      // A cut starting below the surface reads as a RANGE, so the list has to
      // show both ends. Without this the row says "6mm" whether the op removes
      // six millimetres or the three between −3 and −6.
      (startDepthOf(op) < 0 ? ` ${t("opItem.fromDepth", { depth: lenU(startDepthOf(op)) })}` : "");
  if (beamLayer) item.title = t("opItem.beamLayerTip", { layer: beamLayer.name });

  // A laser only cuts/scores/engraves: a milling-only op (pocket/drill/vcarve/
  // chamfer) left in a laser document won't produce a toolpath — flag it here
  // rather than letting it surface only as a "; NOTE:" buried in the G-code.
  if (doc.isLaser && op.type !== "profile" && op.type !== "engrave" && op.type !== "score" && !isTuftOp(op)) {
    params.textContent = t("opItem.noLaserEquivalent");
    params.style.color = "var(--warn)";
    item.title = t("opItem.noLaserEquivalentTip", { name: op.name, type: op.type });
  }
  // A machine-type change leaves the other head's toolpaths behind; each
  // generator skips them, so the card says so rather than a buried NOTE.
  const wrongHead = doc.isTufting !== isTuftOp(op);
  if (wrongHead) {
    params.textContent = t(doc.isTufting ? "opItem.notForTufting" : "opItem.tuftingOnly");
    params.style.color = "var(--warn)";
  }
  info.appendChild(params);

  // Estimated run time
  const cuts = op.type === "face" || (op.regions?.length ?? 0) + (op.entityIds?.length ?? 0) > 0;
  const laserSkips =
    doc.isLaser && op.type !== "profile" && op.type !== "engrave" && op.type !== "score";
  if (cuts && !laserSkips && !wrongHead) {
    const est = document.createElement("div");
    est.className = "tp-op-params tp-op-time";
    est.style.opacity = "0.7";
    const cached = estimateManager.getCached(op);
    setEstimateLabel(est, cached !== undefined ? `~${formatDuration(cached)}` : "…");
    est.title = t(estimateManager.estimateTipKey(op));
    info.appendChild(est);
    estimateManager.registerElement(op.id, est);
  }

  // Gouge warning
  const gouge = reliefRoughGougeWarning(op, doc);
  if (gouge) {
    const warn = document.createElement("div");
    warn.className = "tp-op-params";
    warn.style.color = "var(--warn)";
    warn.textContent = t("opItem.gougeWarning");
    warn.title = gouge;
    info.appendChild(warn);
  }

  // Pattern hint
  const patternN = opPatternTargetCount(op, doc);
  if (patternN > 0 && op.followPattern !== false) {
    const follows = document.createElement("div");
    follows.className = "tp-op-params";
    follows.style.opacity = "0.8";
    follows.textContent = t("opItem.followsPattern", { n: patternN });
    follows.title = t("opItem.followsPatternTip");
    info.appendChild(follows);
  }

  // Geometry binding
  const nRegions = op.regions?.length ?? 0;
  const nEntities = op.entityIds?.length ?? 0;
  // Facing the blank or the bed binds to no geometry by design, so the "cuts
  // nothing" warning would be wrong on the one op where an empty entity list is
  // correct, and it cuts more than anything else in the job. Facing a DRAWN
  // AREA is the exception: it is named by its regions like a pocket, and one
  // with none picked cuts nothing exactly as a pocket would.
  const skimsJobExtent = op.type === "face" && op.faceTarget !== "region";
  if (!skimsJobExtent && nRegions === 0 && nEntities === 0) {
    const warn = document.createElement("div");
    warn.className = "tp-op-params";
    warn.style.color = "var(--warn)";
    warn.textContent = t("opItem.noGeometry");
    warn.title = t("opItem.noGeometryTip");
    info.appendChild(warn);
    item.classList.add("tp-op-empty");
  } else if (patternN <= 0 || op.followPattern === false) {
    // Non-pattern (or pattern opted-out): the pattern line above already states
    // the cut count for pattern ops.
    const n = nRegions || nEntities;
    const bind = document.createElement("div");
    bind.className = "tp-op-params";
    bind.style.opacity = "0.6";
    // Facing binds to no shape: say what it skims instead of "cuts 0 shape".
    bind.textContent = skimsJobExtent
        ? t(op.faceTarget === "bed" ? "opItem.skimsSpoilboard" : "opItem.skimsBlank")
        : nRegions
          ? tPlural("opItem.cutsRegions", n)
          : tPlural("opItem.cutsShapes", n);
    bind.title = skimsJobExtent ? t("opItem.faceTip") : t("opItem.bindTip");
    info.appendChild(bind);
  }
  botRow.appendChild(info);

  // Actions
  const dlBtn = document.createElement("button");
  dlBtn.className = "tp-icon-btn";
  dlBtn.title = t("opItem.exportThis");
  dlBtn.innerHTML = ICON_DOWNLOAD;
  dlBtn.addEventListener("click", () => onExportOp(op, index));

  const editBtn = document.createElement("button");
  editBtn.className = "tp-icon-btn";
  editBtn.title = t("common.edit");
  editBtn.innerHTML =
    `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">` +
    `<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>` +
    `<path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>` +
    `</svg>`;
  editBtn.addEventListener("click", () => onEditOp(op));

  const delBtn = document.createElement("button");
  delBtn.className = "tp-icon-btn tp-icon-del";
  delBtn.title = t("common.delete");
  delBtn.innerHTML =
    `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">` +
    `<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/>` +
    `<path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/>` +
    `</svg>`;
  delBtn.addEventListener("click", () => onDeleteOp(op));

  /**
   * Capture this toolpath's beam settings as a reusable material preset.
   *
   * Closes the Material Test loop. Running one engraves a grid whose squares
   * are labelled with their own power and speed — and each square IS an
   * operation, named to match its label (`P80% F300`). So you burn the grid,
   * look at the board, find the square that worked, and save the card with that
   * name. Without this the last step was reading the numbers off the board and
   * typing them in again, which is exactly the friction a preset exists to
   * remove.
   *
   * Captured from `beam`, not `op`: an operation on a layer that carries a beam
   * recipe is CUT with the layer's numbers, and its own fields are whatever they
   * happened to be. Saving those would record a recipe that was never run.
   */
  const presetBtn = document.createElement("button");
  presetBtn.className = "tp-icon-btn";
  presetBtn.title = t("opItem.savePresetTip");
  presetBtn.innerHTML =
    `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">` +
    `<path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>` +
    `</svg>`;
  presetBtn.addEventListener("click", async () => {
    const name = (
      await promptDialog({
        title: t("opItem.savePresetTitle"),
        label: t("opItem.presetName"),
        initial:
          op.name?.trim() || t("opItem.presetDefaultName", { kind: presetKindForOpType(op.type) }),
      })
    )?.trim();
    if (!name) return;
    addPreset({
      id: newPresetId(),
      name,
      kind: presetKindForOpType(op.type),
      feedrate: beam.feedrate,
      laserPower: beam.laserPower ?? DEFAULTS.laserPower,
      laserPasses: beam.laserPasses ?? DEFAULTS.laserPasses,
      kerfWidth: beam.kerfWidth,
      airAssist: beam.airAssist,
    });
    toast(t("opItem.presetSaved", { name }));
  });

  // Actions live at the right of the summary row.
  const actions = document.createElement("div");
  actions.className = "tp-op-actions";
  // Laser only, and only for the types a beam actually cuts — the same three
  // the beam-settings summary above is written for.
  if (doc.isLaser && (op.type === "profile" || op.type === "engrave" || op.type === "score")) {
    actions.appendChild(presetBtn);
  }
  // Per-op path visibility — an eye, so a dense job can drop the ops it is not
  // studying. The global View ▸ Toolpaths switch still hides everything.
  const eyeBtn = document.createElement("button");
  eyeBtn.className = "tp-icon-btn";
  const hidden = doc.hiddenBackplotOpIds.has(op.id);
  eyeBtn.innerHTML = hidden ? STATE_ICONS.eyeOff : STATE_ICONS.eye;
  eyeBtn.title = hidden ? t("opItem.showPath") : t("opItem.hidePath");
  eyeBtn.addEventListener("click", () => onToggleOpVisibility(op.id));
  actions.appendChild(eyeBtn);
  actions.appendChild(dlBtn);
  actions.appendChild(editBtn);
  actions.appendChild(delBtn);
  botRow.appendChild(actions);

  item.appendChild(topRow);
  item.appendChild(botRow);

  return item;
}

/** The same download glyph the ordinary card's export button draws inline. */
const ICON_DOWNLOAD =
  `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">` +
  `<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>` +
  `<polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>` +
  `</svg>`;
const ICON_EDIT =
  `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">` +
  `<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>` +
  `<path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>` +
  `</svg>`;
const ICON_DELETE =
  `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">` +
  `<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/>` +
  `<path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/>` +
  `</svg>`;

/**
 * Grouped card for a relief job: one parent "3-D Relief" entry wrapping its
 * roughing and finishing passes as child rows. The parent drags as a single
 * unit (srcCount 2); each child row edits the merged dialog and the roughing
 * row can be deleted on its own (the finish then recomputes in place).
 */
export function buildReliefGroupItem(
  rough: CAMOperation,
  finish: CAMOperation,
  index: number,
  ctx: OpItemContext,
): HTMLElement {
  const {
    doc,
    opsList,
    selectedOpIds,
    highlightedOpId,
    dragState,
    estimateManager,
    onHighlightOp,
    onToggleSelectOp,
    onEditOp,
    onToggleOpVisibility,
    onToggleOpsVisibility,
    onDeleteOp,
    onDeleteOps,
    onExportOps,
    onReorderOps,
  } = ctx;

  const item = document.createElement("div");
  item.className = "tp-op-item tp-op-group";
  item.draggable = true;
  item.style.setProperty("--tp-color", paletteColor(doc, finish.id));

  item.addEventListener("dragstart", (e) => {
    dragState.srcIndex = index;
    dragState.srcCount = 2;
    e.dataTransfer!.effectAllowed = "move";
    item.classList.add("tp-dragging");
  });
  item.addEventListener("dragend", () => {
    dragState.srcIndex = null;
    dragState.srcCount = 1;
    item.classList.remove("tp-dragging");
    opsList.querySelectorAll(".tp-drag-over-top,.tp-drag-over-bottom").forEach((el) => {
      el.classList.remove("tp-drag-over-top", "tp-drag-over-bottom");
    });
  });
  item.addEventListener("dragover", (e) => {
    if (dragState.srcIndex === null) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = "move";
    opsList.querySelectorAll(".tp-drag-over-top,.tp-drag-over-bottom").forEach((el) => {
      el.classList.remove("tp-drag-over-top", "tp-drag-over-bottom");
    });
    const rect = item.getBoundingClientRect();
    item.classList.add(
      e.clientY < rect.top + rect.height / 2 ? "tp-drag-over-top" : "tp-drag-over-bottom",
    );
  });
  item.addEventListener("dragleave", (e) => {
    if (!item.contains(e.relatedTarget as Node))
      item.classList.remove("tp-drag-over-top", "tp-drag-over-bottom");
  });
  item.addEventListener("drop", (e) => {
    e.preventDefault();
    item.classList.remove("tp-drag-over-top", "tp-drag-over-bottom");
    const src = dragState.srcIndex;
    if (src === null || src === index) return;
    const insertBefore =
      e.clientY < item.getBoundingClientRect().top + item.getBoundingClientRect().height / 2;
    onReorderOps(src, dragState.srcCount, index, 2, insertBefore);
  });

  // Header: the whole job.
  //
  // It carries what every other card's header carries — a select checkbox, a
  // colour swatch, an export button — because the relief card is the only one
  // that did not, and each omission cost a real capability. Without the
  // checkbox a relief job could not join a combined export at all; without the
  // export button it could not be written to a file from the list; without the
  // swatch it was the one job whose colour you had to find by clicking it.
  const header = document.createElement("div");
  header.className = "tp-op-top";

  // One checkbox for two operations. A relief is roughing AND finishing — a
  // program with only the finish cuts full-depth into un-roughed stock — so
  // this selects the pair or neither, never half a job.
  const sel = document.createElement("input");
  sel.type = "checkbox";
  sel.className = "tp-select";
  sel.title = t("opItem.selectForExportBoth");
  sel.checked = selectedOpIds.has(rough.id) && selectedOpIds.has(finish.id);
  sel.addEventListener("click", (e) => e.stopPropagation());
  sel.addEventListener("change", () => {
    onToggleSelectOp(rough.id, sel.checked);
    onToggleSelectOp(finish.id, sel.checked);
  });
  header.appendChild(sel);

  const handle = document.createElement("span");
  handle.className = "tp-drag-handle";
  handle.textContent = "⠿";
  handle.title = t("opItem.dragToReorder");
  header.appendChild(handle);
  const swatch = document.createElement("span");
  swatch.className = "tp-color-swatch";
  header.appendChild(swatch);
  const badge = document.createElement("span");
  badge.className = "tp-badge tp-badge-relief";
  badge.textContent = "3D";
  header.appendChild(badge);
  const nameEl = document.createElement("div");
  nameEl.className = "tp-op-name";
  nameEl.textContent = finish.name;
  nameEl.title = finish.name;
  header.appendChild(nameEl);
  const actions = document.createElement("div");
  actions.className = "tp-op-actions";
  const groupHidden =
    doc.hiddenBackplotOpIds.has(rough.id) && doc.hiddenBackplotOpIds.has(finish.id);
  actions.appendChild(
    iconButton(
      groupHidden ? t("opItem.showBothPaths") : t("opItem.hideBothPaths"),
      groupHidden ? STATE_ICONS.eyeOff : STATE_ICONS.eye,
      () => onToggleOpsVisibility([rough.id, finish.id]),
    ),
  );
  actions.appendChild(
    iconButton(t("opItem.exportRelief"), ICON_DOWNLOAD, () =>
      onExportOps([rough, finish], `op${index + 1}-${finish.name}`),
    ),
  );
  actions.appendChild(iconButton(t("common.edit"), ICON_EDIT, () => onEditOp(finish)));
  actions.appendChild(
    iconButton(t("opItem.deleteBoth"), ICON_DELETE, () => onDeleteOps([rough, finish])),
  );
  header.appendChild(actions);
  item.appendChild(header);

  item.appendChild(passRow("roughing", rough));
  item.appendChild(passRow("finishing", finish));

  return item;

  /**
   * One pass of the job.
   *
   * Two lines, not one. On a single line the tool label was the flexible
   * element between a fixed stage name, a run time and two buttons, and it lost
   * — measured in the running panel at 225px wide, it had 16 of the 109 pixels
   * its text needed and rendered as "T…". The ordinary card went two-row for
   * exactly this reason; so does this.
   *
   * Both passes carry the same actions. Roughing could be deleted on its own
   * and finishing could not, which read as a rule about reliefs and was really
   * just an omission: deleting the finish leaves a roughing operation, which is
   * a legitimate job on its own and which the list already knows how to draw.
   */
  function passRow(stage: "roughing" | "finishing", op: CAMOperation): HTMLElement {
    const row = document.createElement("div");
    row.className = "tp-op-group-child";
    // Each pass in its OWN colour — they are two operations with two cutter
    // paths on the canvas, and the inset bar has to agree with the path it is
    // about. The card's own `--tp-color` is the finishing pass's.
    row.style.setProperty("--tp-color", paletteColor(doc, op.id));
    // Which PASS is in front. `tp-op-active` marks the group card as a whole
    // (CamBar.renderOps), which cannot say which of the two passes was clicked
    // — and they have different tools, depths and run times. Same class name,
    // one level down, so the panel has one vocabulary for "this is the one in
    // front".
    const rowHighlighted = highlightedOpId === op.id;
    row.classList.toggle("tp-op-active", rowHighlighted);
    row.title = rowHighlighted ? t("opItem.passHighlighted") : t("opItem.passHighlightTip");
    row.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest(".tp-icon-btn")) return;
      onHighlightOp(highlightedOpId === op.id ? null : op.id);
    });

    const top = document.createElement("div");
    top.className = "tp-op-group-child-top";
    const stageEl = document.createElement("span");
    stageEl.className = "tp-op-group-stage";
    stageEl.textContent = t(`opItem.${stage}`);
    top.appendChild(stageEl);
    const est = document.createElement("span");
    est.className = "tp-op-group-est";
    const cached = estimateManager.getCached(op);
    setEstimateLabel(est, cached !== undefined ? `~${formatDuration(cached)}` : "…");
    est.title = t(estimateManager.estimateTipKey(op));
    estimateManager.registerElement(op.id, est);
    top.appendChild(est);
    const rowActions = document.createElement("div");
    rowActions.className = "tp-op-actions";
    const passHidden = doc.hiddenBackplotOpIds.has(op.id);
    rowActions.appendChild(
      iconButton(
        passHidden ? t("opItem.showPassPath") : t("opItem.hidePassPath"),
        passHidden ? STATE_ICONS.eyeOff : STATE_ICONS.eye,
        () => onToggleOpVisibility(op.id),
      ),
    );
    rowActions.appendChild(iconButton(t("common.edit"), ICON_EDIT, () => onEditOp(op)));
    rowActions.appendChild(
      iconButton(
        t(stage === "roughing" ? "opItem.deleteRoughingPass" : "opItem.deleteFinishingPass"),
        ICON_DELETE,
        () => onDeleteOp(op),
      ),
    );
    top.appendChild(rowActions);
    row.appendChild(top);

    const tool = document.createElement("span");
    tool.className = "tp-op-group-tool";
    tool.textContent = `T${op.toolNumber} ⌀${formatLength(op.diameter, doc.displayUnit)} ${toolLabelOf(op)}`;
    tool.title = tool.textContent;
    row.appendChild(tool);
    return row;
  }

  function iconButton(title: string, svg: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.className = "tp-icon-btn";
    btn.title = title;
    btn.innerHTML = svg;
    btn.addEventListener("click", onClick);
    return btn;
  }
}
