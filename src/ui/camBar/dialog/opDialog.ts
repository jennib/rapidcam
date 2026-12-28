/**
 * The Add/Edit Toolpath form.
 * Assembles header, name/type controls, tool, cut, laser, tabs, lead, and geometry sections.
 *
 * It takes the place of the list in the Toolpaths panel, wherever that panel is docked, so
 * the drawing it asks for shapes from is never behind it. Escape, and a new document,
 * close it as they do a dialog.
 */

import { collectClosedLoops } from "../../../cam/loops";
import { insertIndexForNewOp } from "../../../cam/lint";
import { regionAtPoint } from "../../../cam/regions";
import { loadLibrary } from "../../../cam/toolLibrary";
import { findReliefPair } from "../../../cam/reliefOps";
import { type CAMOperation, OP_HONOURS_START_DEPTH } from "../../../cam/types";
import { type CADDocument, headOf } from "../../../model/document";
import { RasterImageEntity } from "../../../model/entities";
import { uniqueId } from "../../../model/ids";
import {
  AUTO_NAME_RE,
  autoName,
  checkOpSelection,
  type OpCombo,
  OP_SHAPE_OF_COMBO,
  refsFromSeeds,
} from "../../camBarHelpers";
import { registerModal } from "../../modal";
import { toast } from "../../toast";
import { t } from "../../../i18n";
import { opTypeDiagram } from "../opTypeDiagram";
import { buildOpTypePicker } from "./opTypePicker";
import { blurbFor, labelFor, OP_TYPE_BY_COMBO, opTypesFor } from "../opTypeInfo";
import { buildFormShell, dField, dStackedField } from "./dialogDom";
import {
  createInitialOpState,
  OpDialogEvents,
  type OpState,
  usesRegionPick,
} from "./opDialogState";
import { buildCutSection } from "./sections/cutSection";
import { buildDragKnifeSection } from "./sections/dragKnifeSection";
import { buildThreadSection } from "./sections/threadSection";
import { buildGeometrySection } from "./sections/geometrySection";
import { buildInlaySection } from "./sections/inlaySection";
import { buildLaserSection } from "./sections/laserSection";
import { buildLeadSection } from "./sections/leadSection";
import { buildPerforateSection } from "./sections/perforateSection";
import { buildReliefRoughSection } from "./sections/reliefRoughSection";
import { buildTabsSection } from "./sections/tabsSection";
import { buildToolSection } from "./sections/toolSection";
import { buildTuftSection } from "./sections/tuftSection";
import { ToolReloads } from "./toolReloads";
import { openImageTuftDialog } from "../../imageTuftDialog";

export interface OpDialogOptions {
  doc: CADDocument;
  existing: CAMOperation | null;
  /** The Toolpaths panel, which has the class `form-open` while the form is in it. */
  panel: HTMLElement;
  pushHistory?: () => void;
  renderOps?: () => void;
  highlightOp?: (op: CAMOperation | null) => void;
  /** The form is gone. `opId` is the toolpath it was about: none for an Add that was cancelled. */
  onClosed?: (opId: string | null) => void;
  /** Clicks in the drawing are to pick shapes for it. */
  onPicking?: () => void;
}

/** What the user does to the drawing or to the form arrives as one of these. */
const INPUT = ["pointerdown", "keydown"] as const;

/** Closes the toolpath form that is up, if one is. */
let closeOpenDialog: (() => void) | null = null;

export function openOpDialog(options: OpDialogOptions): void {
  const { doc, existing, panel, pushHistory, renderOps, highlightOp } = options;
  // Opening a second one is a Cancel of the first, with everything a Cancel puts back.
  closeOpenDialog?.();
  highlightOp?.(null);

  const isNew = existing === null;
  // A laser document has no spindle/Z: the dialog hides the tool + cut/Z
  // sections and shows a laser section (power/passes/feed) instead, and the
  // op-type list narrows to the two that map to a beam (cut + engrave).
  const isLaser = doc.isLaser;
  // A tufting gun has no tool, no depth and no beam: one short section of its
  // own replaces all of them, and the type list narrows to its two types.
  const isTufting = doc.isTufting;
  const preSelectedEnts = doc.entities.filter((e) => e.selected && !e.isConstruction);

  // A new toolpath starts with a tool you have (opDialogState `startingTool`);
  // editing one never reads the library.
  const state: OpState = createInitialOpState(
    existing,
    doc,
    preSelectedEnts,
    isNew && !isLaser && !isTufting ? loadLibrary() : undefined,
  );

  const events = new OpDialogEvents();
  const pair = existing ? findReliefPair(existing, doc) : null;
  const reloads = new ToolReloads(doc, new Set([existing, pair].flatMap((o) => (o ? [o.id] : []))));
  let geomCleanup: () => void = () => {};
  let unregisterModal: () => void = () => {};
  let opId = existing?.id ?? null;

  const closeDialog = () => {
    seen?.disconnect();
    for (const type of INPUT) window.removeEventListener(type, lookNow, true);
    if (closeOpenDialog === closeDialog) closeOpenDialog = null;
    // Nothing left to put back once applied: `keep` has settled it.
    reloads.putBack();
    geomCleanup();
    doc.regionPickHandler = null;
    doc.regionHoverHandler = null;
    doc.regionPickFills = null;
    doc.regionPickHoverFill = null;
    doc.toolpathHighlightIds = null;
    doc.emitViewChange();
    unregisterModal();
    form.remove();
    panel.classList.remove("form-open");
    options.onClosed?.(opId);
  };

  closeOpenDialog = closeDialog;

  const { form, body } = buildFormShell(isNew, closeDialog);
  // Behind the Design tab, or in a folded panel, it is not in the way of anything: the
  // keyboard is the drawing's again, and a click there picks nothing for it.
  let shown = true;
  let wasPicking = false;
  const look = () => {
    const now = form.offsetHeight > 0;
    if (now === shown) return;
    shown = now;
    if (!now) {
      wasPicking = getPickActive();
      if (wasPicking) stopPickMode();
    } else if (wasPicking) {
      // What was selected meanwhile was not for this, and picking starts from the selection.
      for (const e of doc.entities) if (!state.entityIds.has(e.id)) e.selected = false;
      startPickMode();
      doc.emitChange();
    }
  };
  let observed = false;
  const seen =
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(() => {
          observed = true;
          look();
        });
  // The observer reports with the next frame. A click or a key that comes before it must not
  // be taken by a form that is already gone, so those look for themselves, before anything
  // else hears them.
  const lookNow = () => {
    if (observed) look();
  };
  for (const type of INPUT) window.addEventListener(type, lookNow, true);
  unregisterModal = registerModal(form, closeDialog, { inUse: () => shown });

  // Name
  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.className = "dim tp-name-input";
  nameInput.value = state.name;
  nameInput.addEventListener("input", () => {
    state.name = nameInput.value;
  });
  body.appendChild(dField(t("toolpath.name"), nameInput));

  // Type
  //
  // A custom listbox rather than a `<select>`, so each type's cross-section can
  // sit beside its name while you are still CHOOSING — see opTypePicker.ts for
  // the two native routes that were measured and rejected, and why. A real
  // `<select>` still backs it and still carries `data-testid="op-type-select"`,
  // so every existing consumer and spec drives the same element as before.
  const machine = headOf(doc.machineKind);
  const combos = opTypesFor(machine);
  const typePicker = buildOpTypePicker({
    testId: "op-type-select",
    value: state.combo,
    items: combos.map((info) => {
      // The blurb explains what the type does; the pairing line says what it
      // needs NEXT. Both reach the row as its tooltip, so the explanation is
      // available without leaving the menu.
      const blurb = blurbFor(info, machine);
      return {
        value: info.combo,
        label: labelFor(info, machine),
        title: info.pairsWith
          ? `${blurb}

Pairs with ${info.pairsWith}`
          : blurb,
      };
    }),
  });
  const typeSelect = typePicker.select;
  body.appendChild(dStackedField(t("toolpath.type"), typePicker.root));

  // A caption for the type, because the type is the one field in this dialog you
  // cannot sanity-check by reading it back: every other row is a number you can
  // compare against the part, while this one is a concept you either know or
  // don't. The pairing line is the reason this exists — Relief Roughing leaves a
  // staircase and needs an Engrave pass to become a surface, which used to be
  // written only in a doc comment.
  const typeHint = document.createElement("div");
  typeHint.className = "tp-type-hint";
  // Diagram left, words right. The drawing carries "what does this remove"
  // faster than the sentence does — a pocket next to a profile is one glance.
  const typeArt = document.createElement("div");
  typeArt.className = "tp-type-art";
  const typeText = document.createElement("div");
  const typeBlurb = document.createElement("div");
  const typePairs = document.createElement("div");
  typePairs.className = "tp-type-pairs";
  typeText.append(typeBlurb, typePairs);
  typeHint.append(typeArt, typeText);
  body.appendChild(typeHint);

  const updateTypeHint = (): void => {
    const info = OP_TYPE_BY_COMBO[state.combo];
    typeArt.replaceChildren(opTypeDiagram(state.combo));
    typeBlurb.textContent = blurbFor(info, machine);
    typePairs.textContent = info.pairsWith ? `Pairs with ${info.pairsWith}` : "";
    typePairs.style.display = info.pairsWith ? "" : "none";
  };
  updateTypeHint();

  // --- sections ---
  //
  // BUILD order and DOM order are deliberately separate below. The sections talk
  // to each other through `events` at construction time — the geometry section
  // emits a beam-layer refresh the laser section listens for — so reordering the
  // constructor calls would change who is subscribed when. Build in the original
  // order, append in the order the user decides things.

  // Tool section (collapsible — starts collapsed, showing a one-line summary).
  // Hidden for a laser (no spindle/Z/tool-library concept); the laser section
  // below carries the feed instead.
  const toolSec = buildToolSection(doc, state, events, reloads);
  if (isLaser || isTufting) toolSec.style.display = "none";

  const cut = buildCutSection(doc, state, events);
  if (isTufting) cut.root.style.display = "none";
  // V-carve inlay fit — the four numbers that make a plug seat in a pocket.
  const inlay = buildInlaySection(doc, state, events);
  // Roughing stage — a 3-D Relief's second tool + stepdown/stepover/allowance.
  const rough = buildReliefRoughSection(doc, state, reloads);
  const laser = buildLaserSection(doc, state, events);
  if (!isLaser) laser.root.style.display = "none";
  const tabs = buildTabsSection(doc, state, events);
  if (isLaser) tabs.root.style.display = "none";
  // Perforate is the laser mirror of tabs — a beam has no Z to lift over a
  // bridge, so it gets gaps instead of a height, and each machine kind sees
  // only the section that means something on it.
  const perforate = buildPerforateSection(doc, state, events);
  if (!isLaser) perforate.root.style.display = "none";
  const lead = buildLeadSection(doc, state);
  if (isLaser) lead.root.style.display = "none";
  const tuft = buildTuftSection(doc, state);
  if (!isTufting) tuft.root.style.display = "none";
  // A drag knife swaps its own section in for Tool and Cut (see
  // updateAllSections); it is a mill type, so a laser or tufting job never shows it.
  const knife = buildDragKnifeSection(doc, state);
  knife.root.style.display = "none";
  const thread = buildThreadSection(doc, state, events);
  thread.root.style.display = "none";
  // Every other section decides its own visibility in `update()` from the op
  // type, which a tufting job never calls (see updateAllSections) — so a section
  // that happens to start visible stayed visible. The inlay fit did: a tufting
  // background showed "Pocket depth" and "Glue gap". Hide them all outright.
  if (isTufting)
    for (const s of [cut.root, inlay.root, rough.root, laser.root, tabs.root, perforate.root, lead.root])
      s.style.display = "none";
  // A new tufting toolpath on an empty drawing can start from a picture instead:
  // this dialog closes and Image to Tufting builds the toolpaths itself.
  const geom = buildGeometrySection(
    doc,
    state,
    events,
    isTufting && isNew
      ? () => {
          closeDialog();
          openImageTuftDialog({ doc, pushHistory, onDone: () => renderOps?.() });
        }
      : undefined,
    options.onPicking,
  );

  // Geometry FIRST, above the tool and the numbers.
  //
  // "What am I cutting" is the first thing decided and the only one with no
  // usable default — every other section opens on a value that will post valid
  // G-code, while an op with no geometry cuts nothing. It sat last, under ~15
  // rows of feeds and depths, so on nine of the ten op types you had to scroll
  // past every number in the dialog to reach the one question you actually came
  // to answer. Fusion, Vectric and LightBurn all put the selection first.
  body.appendChild(geom.root);
  body.appendChild(toolSec);
  body.appendChild(cut.root);
  // Where Tool and Cut stand — a knife shows it instead of them.
  body.appendChild(knife.root);
  body.appendChild(thread.root);
  body.appendChild(inlay.root);
  body.appendChild(rough.root);
  body.appendChild(laser.root);
  body.appendChild(tabs.root);
  body.appendChild(perforate.root);
  body.appendChild(lead.root);
  body.appendChild(tuft.root);

  const { renderEntities, startPickMode, stopPickMode, getPickActive } = geom;
  geomCleanup = geom.cleanup;

  /**
   * Pick mode starts on when the toolpath has nothing to cut yet.
   *
   * A dialog that opens with an empty geometry list and an inert canvas gives no
   * clue that the canvas is the thing to click; "press Pick first" is a step
   * whose only purpose was to arm a mode the user already wanted. A pocket
   * always armed it — this is that behaviour generalised to the condition that
   * actually justified it, which is having nothing picked rather than being a
   * pocket.
   *
   * An op opened for EDITING normally has geometry, so this leaves it alone and
   * the canvas keeps its ordinary selection behaviour.
   */
  const armPickIfEmpty = (): void => {
    // Asked of the mode that is actually on. A pocket used to arm pick
    // unconditionally, which was right for the empty one it was written for and
    // wrong for every other: EDITING a pocket that already cuts something opened
    // with the canvas armed, so a stray click added a shape to a finished
    // toolpath. Region mode counts seeds and entity mode counts shapes, because
    // in each the other set is the one the mode ignores.
    const regionMode = usesRegionPick(state);
    const nothingToCut = regionMode ? state.regionSeeds.length === 0 : state.entityIds.size === 0;
    if (nothingToCut) startPickMode();
  };

  // Follow pattern
  const touchesPattern = [...state.entityIds].some((id) =>
    doc.patterns.some((p) => p.sourceIds.includes(id) || p.instanceIds.flat().includes(id)),
  );
  if (touchesPattern) {
    const followChk = document.createElement("input");
    followChk.type = "checkbox";
    followChk.className = "settings-checkbox";
    followChk.checked = state.followPattern;
    followChk.addEventListener("change", () => {
      state.followPattern = followChk.checked;
    });
    body.appendChild(dField(t("toolpath.followPattern"), followChk));
  }

  // Face (Two-sided)
  if (doc.flip && !isLaser && !isTufting) {
    const faceSel = document.createElement("select");
    for (const [v, label] of [
      ["top", t("toolpath.faceTop")],
      ["bottom", t("toolpath.faceBottom")],
    ] as const) {
      const o = document.createElement("option");
      o.value = v;
      o.textContent = label;
      if (v === state.face) o.selected = true;
      faceSel.appendChild(o);
    }
    faceSel.addEventListener("change", () => {
      state.face = faceSel.value as "top" | "bottom";
    });
    body.appendChild(dField(t("toolpath.faceTwoSided"), faceSel));
  }

  const updateAllSections = () => {
    if (isTufting) {
      tuft.update();
      geom.updateModeVisibility();
      return;
    }
    cut.update();
    inlay.update();
    rough.update();
    if (isLaser) {
      laser.update();
      perforate.update();
    }
    if (!isLaser) {
      tabs.update();
      lead.update();
      // After cut.update(), which shows its section for every mill type: a knife
      // has no tool or cut rows of a cutter's, only its own.
      const isKnife = state.combo === "drag-knife";
      toolSec.style.display = isKnife ? "none" : "";
      if (isKnife) cut.root.style.display = "none";
      knife.root.style.display = isKnife ? "" : "none";
      if (isKnife) knife.update();
      // A thread keeps the tool and swaps only Cut for its own rows.
      const isThread = state.combo === "thread";
      if (isThread) cut.root.style.display = "none";
      thread.root.style.display = isThread ? "" : "none";
      if (isThread) thread.update();
    }
    geom.updateModeVisibility();
  };

  typeSelect.addEventListener("change", () => {
    state.combo = typeSelect.value as OpCombo;
    // A relief job includes its roughing pass by default. `includeRough` is only
    // derived at open, so switching the type TO relief via this dropdown would
    // otherwise leave it false (and the roughing rows hidden) even though the
    // rough stage itself is always populated.
    if (state.combo === "relief") state.includeRough = true;
    // If the name is still an untouched auto-generated default, rename it
    // to match the newly chosen type.
    if (AUTO_NAME_RE.test(state.name.trim())) {
      state.name = autoName(state.combo, doc);
      nameInput.value = state.name;
    }
    updateTypeHint();
    if (getPickActive()) stopPickMode();
    updateAllSections();
    armPickIfEmpty();
    renderEntities();
  });

  updateAllSections();
  armPickIfEmpty();
  renderEntities();

  const opTargetsImage = (ids: Set<string>): boolean => {
    for (const id of ids) {
      if (doc.entities.find((e) => e.id === id) instanceof RasterImageEntity) return true;
    }
    return false;
  };

  // Footer
  const footer = document.createElement("div");
  footer.className = "tp-dialog-footer";

  const cancelBtn = document.createElement("button");
  cancelBtn.className = "btn";
  cancelBtn.textContent = t("common.cancel");
  cancelBtn.addEventListener("click", () => closeDialog());

  const applyBtn = document.createElement("button");
  applyBtn.className = "btn tp-apply-btn";
  applyBtn.textContent = t("toolpath.apply");
  applyBtn.addEventListener("click", () => {
    let ids = [...state.entityIds];

    const regionBased = usesRegionPick(state);
    if (regionBased) {
      const loops = collectClosedLoops(doc.entities);
      const hl = new Set<string>();
      for (const seed of state.regionSeeds) {
        const region = regionAtPoint(seed, loops);
        if (region) for (const id of region.loopIds) hl.add(id);
      }
      ids = [...hl];
    } else {
      // Keep only the selection valid for this op type; a specific message when
      // none are (e.g. an image selected for a Cut → "can only be engraved").
      const check = checkOpSelection(doc.entities, state.entityIds, state.combo);
      if (check.error) {
        // Toast, not alert(): the dialog stays open and keyboard-usable so the
        // refusal can be acted on directly. A native alert() blocks the page —
        // clicks landing during it are swallowed, which reads as a dead button
        // and is what the "Apply hang" turned out to be (see raster engrave).
        toast(check.error);
        return;
      }
      ids = check.validIds;
    }

    // The undo step has to hold the tools as they were before this dialog.
    reloads.putBack();
    pushHistory?.();

    // One table, both directions: `comboOf` reads it back. See OP_SHAPE_OF_COMBO.
    const { type, side } = OP_SHAPE_OF_COMBO[state.combo];

    const isProfile = type === "profile";
    // Image engrave: laser raster OR mill relief — both carry the same raster
    // resolution fields (rasterLineInterval/DotPitch/Invert).
    const imageEngrave = type === "engrave" && opTargetsImage(state.entityIds);
    const raster = isLaser && imageEngrave;
    const rasterFields = imageEngrave;
    // Invert / tone curve apply to the mill relief finish.
    const reliefImageFields = imageEngrave;

    // A relief edits two ops; `existing` may be either one. Track the pair so the
    // finish updates in place and the rough is added/updated/removed.
    const existingFinish: CAMOperation | null =
      state.combo === "relief" && existing
        ? existing.type === "engrave"
          ? existing
          : findReliefPair(existing, doc)
        : existing;
    const existingRough: CAMOperation | null =
      state.combo === "relief" && existing
        ? existing.type === "relief-rough"
          ? existing
          : findReliefPair(existing, doc)
        : null;

    const op: CAMOperation = {
      id: existingFinish?.id ?? uniqueId("cam"),
      name: state.name || autoName(state.combo, doc),
      type,
      side,
      entityIds: ids,
      // Still waiting for the shapes of the part it was made for.
      emptiedFrom: ids.length === 0 ? existingFinish?.emptiedFrom : undefined,
      followPattern: state.followPattern ? undefined : false,
      // Double-sided: persist "bottom" only; "top" is the default, so omit it.
      face: doc.flip && state.face === "bottom" ? "bottom" : undefined,
      // A knife is not a library cutter: a tool link would overwrite its feeds.
      toolId: type === "drag-knife" ? undefined : state.toolId,
      toolType: state.toolType,
      toolNumber: state.toolNumber,
      diameter: state.diameter,
      vAngle:
        state.toolType === "v-bit" || state.toolType === "tapered-ball-nose"
          ? state.vAngle
          : undefined,
      tipDiameter: state.toolType === "tapered-ball-nose" ? state.tipDiameter : undefined,
      tipAngle: state.toolType === "drill" ? state.tipAngle : undefined,
      ...(state.toolType === "thread-mill"
        ? {
            tipFlat: state.tipFlat,
            neckDiameter: state.neckDiameter || undefined,
            reach: state.reach || undefined,
          }
        : {}),
      feedrate: state.feedrate,
      plungeRate: state.plungeRate,
      spindleSpeed: state.spindleSpeed,
      safeZ: state.safeZ,
      depth:
        type === "inlay"
          ? -Math.abs(state.pocketDepth)
          : type === "drag-knife"
            ? -Math.abs(state.dragKnifeDepth)
            : type === "thread"
              ? -Math.abs(state.threadDepth)
              : state.depth,
      // Omitted unless it is doing something, so a saved file gains the field
      // only where it changes the cut — and so an op type that ignores it (or a
      // laser job) cannot carry a number that looks like it works. `cam/lint.ts`
      // reports one that arrives anyway from a hand-authored file.
      startDepth:
        OP_HONOURS_START_DEPTH[type] &&
        !isLaser &&
        !(type === "face" && state.faceTarget === "region") &&
        state.startDepth < 0
          ? state.startDepth
          : undefined,
      stepdown: state.stepdown,
      stepover: state.stepover,
      peckDepth: type === "drill" && state.peckDepth > 0 ? state.peckDepth : undefined,
      // Only with a drill bit: an end mill has no point to send through.
      drillTipThrough:
        type === "drill" && state.toolType === "drill" && state.drillTipThrough ? true : undefined,
      finishPass: (type === "profile" || type === "pocket") && state.finishPass ? true : undefined,
      // Outside profiles on a mill only: the emitter ignores it anywhere else, and
      // a field that does nothing must not be saved looking like it does.
      skipStockEdges:
        state.combo === "profile-outside" && !isLaser && state.skipStockEdges ? true : undefined,
      // Dog-bone corner relief applies to female corners (inside pocket, or concave corners on outside profile).
      cornerStyle:
        ((state.combo.startsWith("profile") && state.combo !== "profile-on") ||
          state.combo === "pocket") &&
        (state.cornerStyle === "dogbone" || state.cornerStyle === "tbone")
          ? state.cornerStyle
          : undefined,
      // Plunge ramp angle override — only for ops that ramp (a mill's pocket or
      // profile; a relief's ramp lives on its roughing op, written below). It was
      // pocket only, so opening a profile that arrived with an angle and pressing
      // Apply threw the angle away.
      rampAngle: (type === "pocket" || type === "profile") && !isLaser ? state.rampAngle : undefined,
      // Cut direction — mill profile contours only (a laser cut has no climb/conventional).
      cutDirection: type === "profile" && !isLaser ? state.cutDirection : undefined,
      // A finishing lap leaves a wall skin for the finish pass.
      finishAllowance:
        (type === "profile" || type === "pocket") && state.finishPass
          ? state.finishAllowance
          : undefined,
      chamferWidth: type === "chamfer" ? state.chamferWidth : undefined,
      chamferSide: type === "chamfer" ? state.chamferSide : undefined,
      sharpenCorners: type === "chamfer" && state.sharpenCorners ? true : undefined,
      vStep: type === "vcarve" ? state.vStep : undefined,
      vHopClearance: type === "vcarve" && state.vHopClearance > 0 ? state.vHopClearance : undefined,
      pocketDepth: type === "inlay" ? state.pocketDepth : undefined,
      glueGap: type === "inlay" ? state.glueGap : undefined,
      sawAllowance: type === "inlay" ? state.sawAllowance : undefined,
      inlayMargin: type === "inlay" ? state.inlayMargin : undefined,
      coolant: state.coolant !== "off" && type !== "drag-knife" ? state.coolant : undefined,
      pocketStrategy: type === "pocket" ? state.pocketStrategy : undefined,
      faceTarget: type === "face" ? state.faceTarget : undefined,
      faceOverhang: type === "face" && state.faceOverhang > 0 ? state.faceOverhang : undefined,
      faceDirection: type === "face" ? state.faceDirection : undefined,
      // A drawn area's own fields, saved only for it: on the blank or the bed
      // they would be numbers in the file that nothing reads.
      faceTop: type === "face" && state.faceTarget === "region" ? state.faceTop : undefined,
      faceStayInside:
        type === "face" && state.faceTarget === "region" && state.faceStayInside ? true : undefined,
      restToolDiameter:
        type === "pocket" && state.restToolDiameter > 0 ? state.restToolDiameter : undefined,
      regions: regionBased ? refsFromSeeds(doc, state.regionSeeds) : undefined,
      tabs: isProfile
        ? {
            enabled: state.tabsEnabled,
            strategy: state.tabStrategy !== "count" ? state.tabStrategy : undefined,
            count: state.tabCount,
            spacing: state.tabStrategy === "spacing" ? state.tabSpacing : undefined,
            width: state.tabWidth,
            height: state.tabHeight,
            // Written only when on: a file that never asked for it stays as it was.
            removePass: state.tabRemovePass ? true : undefined,
          }
        : undefined,
      leadIn:
        isProfile && state.leadInType !== "none"
          ? { type: state.leadInType, length: state.leadInLen }
          : undefined,
      leadOut:
        isProfile && state.leadOutType !== "none"
          ? { type: state.leadOutType, length: state.leadOutLen }
          : undefined,
      laserPower: isLaser ? state.laserPower : undefined,
      laserPasses: isLaser ? state.laserPasses : undefined,
      laserOverride: isLaser && state.laserOverride ? true : undefined,
      kerfWidth: isLaser && isProfile ? state.kerfWidth : undefined,
      perforate:
        isLaser && isProfile && state.perforateEnabled
          ? {
              enabled: true,
              strategy: state.perforateStrategy !== "count" ? state.perforateStrategy : undefined,
              count: state.perforateCount,
              spacing: state.perforateStrategy === "spacing" ? state.perforateSpacing : undefined,
              gapWidth: state.perforateGapWidth,
            }
          : undefined,
      laserFill: isLaser && type === "engrave" && !raster && state.laserFill ? true : undefined,
      laserFillSpacing:
        isLaser && type === "engrave" && !raster && state.laserFill
          ? state.laserFillSpacing
          : undefined,
      // Overscan serves both vector fill and raster rows.
      laserOverscan:
        isLaser && type === "engrave" && (raster || state.laserFill) && state.laserOverscan > 0
          ? state.laserOverscan
          : undefined,
      airAssist: isLaser && state.airAssist ? true : undefined,
      // A halftone DERIVES its row pitch, so writing this field would leave a
      // number in the file that describes nothing the program does.
      rasterLineInterval:
        rasterFields && !(imageEngrave && state.toolType === "v-bit" && state.halftone)
          ? Math.max(0.001, state.rasterLineInterval)
          : undefined,
      rasterDotPitch: rasterFields && state.rasterDotPitch > 0 ? state.rasterDotPitch : undefined,
      rasterMinPower:
        raster && state.rasterDither === "none" && state.rasterMinPower > 0
          ? state.rasterMinPower
          : undefined,
      // Dithering is laser-only (a mill relief carves graded depth, not 1-bit dots).
      rasterDither: raster && state.rasterDither !== "none" ? state.rasterDither : undefined,
      rasterInvert: reliefImageFields && state.rasterInvert ? true : undefined,
      // Tone curve is a mill-relief control (a laser raster uses min/max power instead).
      reliefGamma:
        !isLaser && reliefImageFields && state.reliefGamma > 0 && state.reliefGamma !== 1
          ? state.reliefGamma
          : undefined,
      // V-carve halftone: the relief FINISH pass only (roughing clears bulk with
      // a flat tool — there is no groove to widen), and only with a V-bit.
      halftone:
        !isLaser && imageEngrave && state.toolType === "v-bit" && state.halftone ? true : undefined,
      halftoneLand:
        !isLaser && imageEngrave && state.halftone && state.halftoneLand > 0
          ? state.halftoneLand
          : undefined,
      // The steep pass belongs to the mill relief FINISH: roughing already cuts
      // in flat Z-planes, and a halftone has no surface for a contour to mean
      // anything on.
      reliefSteepPass:
        !isLaser && imageEngrave && !state.halftone && state.reliefSteepPass ? true : undefined,
      // Photo relief: white = background, skipped rather than air-cut. A heightmap
      // ignores this (reliefEncoding forces the height-map threshold).
      reliefWhiteThreshold:
        !isLaser && reliefImageFields && state.reliefWhiteThreshold !== 0.96
          ? state.reliefWhiteThreshold
          : undefined,
      // Carve region: clip the raster to these closed loops (Vectric's machining
      // boundary). Shared with the roughing stage so the two cannot disagree.
      reliefBoundaryIds:
        !isLaser && reliefImageFields && state.reliefBoundaryIds.size > 0
          ? [...state.reliefBoundaryIds]
          : undefined,
      reliefBoundaryOffset:
        !isLaser && reliefImageFields && state.reliefBoundaryOffset !== 0
          ? state.reliefBoundaryOffset
          : undefined,
      // Tufting: written only for the types that read them, and the two
      // default-on switches only when switched off (see CAMOperation).
      tuftRowSpacing: type === "tuft-fill" ? state.tuftRowSpacing : undefined,
      tuftFillAngle: type === "tuft-fill" ? state.tuftFillAngle : undefined,
      tuftOutline: type === "tuft-fill" && !state.tuftOutline ? false : undefined,
      tuftPause: (type === "tuft-fill" || type === "tuft-line") && !state.tuftPause ? false : undefined,
      dragKnifeOffset: type === "drag-knife" ? state.dragKnifeOffset : undefined,
      dragKnifeAngle: type === "drag-knife" ? state.dragKnifeAngle : undefined,
      dragKnifeSwivelDepth: type === "drag-knife" ? state.dragKnifeSwivelDepth : undefined,
      ...(type === "thread"
        ? {
            threadDiameter: state.threadDiameter,
            threadPitch: state.threadPitch,
            threadHand: state.threadHand === "left" ? ("left" as const) : undefined,
            threadLarger: state.threadLarger !== 0 ? state.threadLarger : undefined,
            threadPasses: state.threadPasses,
            threadSpringPass: state.threadSpringPass ? undefined : false,
          }
        : {}),
      paramExprs: Object.keys(state.paramExprs).length > 0 ? { ...state.paramExprs } : undefined,
    };

    // Shown after the dialog closes, so it is not lost behind it.
    let placedNote: string | undefined;
    opId = op.id;
    if (existingFinish) {
      const idx = doc.operations.findIndex((o) => o.id === existingFinish.id);
      if (idx >= 0) doc.operations[idx] = op;
    } else {
      // Before the outline that would cut its part free, not after it: a hole
      // added once the outline exists would otherwise run on a loose part. The
      // place is pre-flight's own `cut-free-before-finish` test, so the two
      // agree. An edit keeps its place: the user may have set it.
      const at = insertIndexForNewOp(doc, op);
      if (at < doc.operations.length) {
        const next = doc.operations[at];
        placedNote =
          next.type === "thread"
            ? t("toolpath.placedBeforeThread", { thread: next.name })
            : t("toolpath.placedBeforeOutline", { outline: next.name });
      }
      doc.operations.splice(at, 0, op);
    }

    // The merged relief also writes (or removes) its roughing pass, sharing the
    // one model (depth / invert / tone curve) so the two passes cannot drift.
    if (state.combo === "relief") {
      const rr = state.reliefRough;
      const roughOp: CAMOperation | null =
        state.includeRough && rr
          ? {
              id: existingRough?.id ?? uniqueId("cam"),
              name: `${state.name || autoName(state.combo, doc)} Rough`,
              type: "relief-rough",
              side: "outside",
              entityIds: ids,
              toolId: rr.toolId,
              toolType: rr.toolType,
              toolNumber: rr.toolNumber,
              diameter: rr.diameter,
              vAngle:
                rr.toolType === "v-bit" || rr.toolType === "tapered-ball-nose"
                  ? rr.vAngle
                  : undefined,
              tipDiameter: rr.toolType === "tapered-ball-nose" ? rr.tipDiameter : undefined,
              tipAngle: rr.toolType === "drill" ? rr.tipAngle : undefined,
              feedrate: rr.feedrate,
              plungeRate: rr.plungeRate,
              spindleSpeed: rr.spindleSpeed,
              safeZ: rr.safeZ,
              depth: state.depth,
              stepdown: rr.stepdown,
              stepover: rr.stepover,
              finishAllowance: rr.finishAllowance,
              rampAngle: rr.rampAngle,
              rasterInvert: state.rasterInvert ? true : undefined,
              reliefGamma:
                state.reliefGamma > 0 && state.reliefGamma !== 1 ? state.reliefGamma : undefined,
              reliefWhiteThreshold:
                state.reliefWhiteThreshold !== 0.96 ? state.reliefWhiteThreshold : undefined,
              reliefBoundaryIds:
                state.reliefBoundaryIds.size > 0 ? [...state.reliefBoundaryIds] : undefined,
              reliefBoundaryOffset:
                state.reliefBoundaryOffset !== 0 ? state.reliefBoundaryOffset : undefined,
              paramExprs: (() => {
                const out: Record<string, string> = { ...rr.paramExprs };
                if (state.paramExprs.depth) out.depth = state.paramExprs.depth; // shared model
                return Object.keys(out).length > 0 ? out : undefined;
              })(),
            }
          : null;

      if (roughOp) {
        const ridx = existingRough
          ? doc.operations.findIndex((o) => o.id === existingRough.id)
          : -1;
        if (ridx >= 0) {
          doc.operations[ridx] = roughOp;
        } else {
          // Insert the rough immediately before the finish so it cuts first.
          const fidx = doc.operations.findIndex((o) => o.id === op.id);
          doc.operations.splice(fidx >= 0 ? fidx : doc.operations.length, 0, roughOp);
        }
      } else if (existingRough) {
        doc.operations = doc.operations.filter((o) => o.id !== existingRough.id);
      }
    }
    const applied = [op.id, findReliefPair(op, doc)?.id];
    reloads.keep(new Set(doc.operations.filter((o) => applied.includes(o.id)).map((o) => o.toolId)));
    doc.emitChange();
    renderOps?.();
    closeDialog();
    if (placedNote) toast(placedNote, 4000);
  });

  footer.appendChild(cancelBtn);
  footer.appendChild(applyBtn);
  form.appendChild(footer);

  panel.classList.add("form-open");
  panel.appendChild(form);
  seen?.observe(form);
  // Synchronously — a deferred focus steals typed input (see ui/modal.ts).
  nameInput.select();
}
