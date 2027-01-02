/**
 * Cut / Milling parameters section (depth, stepdown, stepover, peck, v-carve,
 * chamfer, plunge ramp, finishing allowance, coolant, 3D relief).
 */

import { drillPastDepth } from "../../../../cam/drillTip";
import { regionFacePasses } from "../../../../cam/facing";
import { halftonePlan } from "../../../../cam/halftone";
import { opFace } from "../../../../cam/flip";
import { EPS } from "../../../../cam/lint";
import { collectClosedLoops } from "../../../../cam/loops";
import { cuspReadout, FINISH_STEPOVER_BAND, spacingForCusp } from "../../../../cam/scallop";
import type { ToolShape } from "../../../../cam/toolProfile";
import { type OpFloor, opStockFloors } from "../../../../cam/stockRasterizer";
import {
  type CAMOperation,
  type ChamferSide,
  type CoolantMode,
  DEFAULTS,
  OP_HONOURS_START_DEPTH,
} from "../../../../cam/types";
import { type OpCombo, OP_SHAPE_OF_COMBO, refsFromSeeds } from "../../../camBarHelpers";
import { getBed, getMachineHasCoolant } from "../../../../core/prefs";
import { formatFeed, formatLength, toMM } from "../../../../core/units";
import type { CADDocument } from "../../../../model/document";
import { type Entity, RasterImageEntity } from "../../../../model/entities";
import {
  attachDisclosure,
  dField,
  dSection,
  dStackedField,
  lenU,
  markAdvanced,
  paramRow,
  termTip,
} from "../dialogDom";
import { CAM_TERMS } from "../../../../cam/camTerms";
import { reliefToolSupported } from "../../../../cam/reliefEncoding";
import type { OpDialogEvents, OpState } from "../opDialogState";
import { effectiveToolDiameter, usesRegionPick } from "../opDialogState";
import { t, tPlural } from "../../../../i18n";

export interface CutSectionController {
  root: HTMLElement;
  update: () => void;
  updateReliefEstimate: () => void;
}

/**
 * Op types that need no particular cutter, so a tool an earlier type forced is
 * handed back on arrival here.
 *
 * Deliberately a short ALLOW-list rather than "everything except chamfer and
 * v-carve". Engrave, inlay and the two relief stages each run their own tool
 * gate — a relief finish demands a ball-nose unless the steep pass is on, a
 * halftone demands a V-bit — and releasing on the way into one of those would
 * mean two rules writing the same select in the same update, with the order
 * deciding the winner. These five force nothing and never have, which is what
 * makes handing the tool back unambiguous; anything less obvious stays out
 * until it has a test of its own.
 */
const RELEASES_A_FORCED_TOOL = new Set<OpCombo>([
  "profile-outside",
  "profile-inside",
  "profile-on",
  "pocket",
  "drill",
  "face",
]);

export function buildCutSection(
  doc: CADDocument,
  state: OpState,
  events: OpDialogEvents,
): CutSectionController {
  const du = doc.displayUnit;
  const isLaser = doc.isLaser;
  // cut section
  const cutSec = dSection(t("toolpath.cutTitle"));

  const depthRow = paramRow(
    doc,
    state,
    "depth",
    t("toolpath.depth", { unit: du }),
    () => state.depth,
    (v) => {
      state.depth = v;
      events.emitCutGeometryChanged();
      updateReliefEstimate();
    },
    "len",
    {
      onChange: () => {
        events.emitCutGeometryChanged();
        updateReliefEstimate();
      },
    },
  );
  // --- start depth -----------------------------------------------------------
  // Above Depth, because it is the shallower of the pair and the two read as a
  // range. Both are measured down from the top of the stock (the Carbide Create
  // / Fusion convention), so the op removes the slab between them.
  const startRow = paramRow(
    doc,
    state,
    "startDepth",
    t("toolpath.startDepth", { unit: du }),
    () => state.startDepth,
    (v) => {
      state.startDepth = v;
      updateStartHint();
    },
    "len",
    {
      onChange: () => updateStartHint(),
      help: CAM_TERMS.startDepth,
      placeholder: "0",
    },
  );

  /**
   * What the operations ORDERED BEFORE this one have left under its geometry.
   *
   * Measured from the same in-process stock model the 3D preview stamps
   * ({@link opStockFloors}), not from a containment test, so it agrees with the
   * picture the user is looking at. The probe carries only the fields that
   * decide a FOOTPRINT — geometry, tool shape, depth — because that is all the
   * measurement reads. It is not a second op builder, and must not grow into one.
   */
  const floorUnderThisOp = (): OpFloor | null => {
    if (isLaser) return null;
    const { type, side } = OP_SHAPE_OF_COMBO[state.combo];
    if (!OP_HONOURS_START_DEPTH[type]) return null;
    // Of this face only: a pocket in the other one has left nothing out of this one.
    const before = doc.operations.filter(
      (o) => o.id !== state.editingOpId && (!doc.flip || opFace(o) === state.face),
    );
    const probe: CAMOperation = {
      ...DEFAULTS,
      id: "__startDepthProbe__",
      name: "probe",
      type,
      side,
      entityIds: [...state.entityIds],
      islandIds: [...state.islandIds],
      regions: usesRegionPick(state) ? refsFromSeeds(doc, state.regionSeeds) : undefined,
      toolType: state.toolType,
      diameter: state.diameter,
      vAngle: state.vAngle,
      tipDiameter: state.tipDiameter,
      depth: state.depth,
      stepdown: state.stepdown,
      stepover: state.stepover,
      // Deliberately NOT state.startDepth: the question is what is there BEFORE
      // this op runs, and a start depth would change the footprint being asked about.
      startDepth: undefined,
    };
    return opStockFloors([...before, probe], doc).get(probe.id) ?? null;
  };

  const floorBtn = document.createElement("button");
  floorBtn.className = "cbtn";
  floorBtn.textContent = t("toolpath.pocketFloor");
  floorBtn.addEventListener("click", () => {
    const floor = floorUnderThisOp();
    if (!floor || floor.floorDepth > -EPS) return;
    // Writes the NUMBER, not a link. Nothing tracks that pocket afterwards, so
    // what the field says is what gets cut — change the pocket later and this
    // field is stale on purpose, which the pre-flight `air-cut` check reports.
    const v = Math.round(floor.floorDepth * 1000) / 1000;
    startRow.setValue(v);
    state.startDepth = v;
    updateStartHint();
  });
  startRow.el.querySelector(".tp-fx-badge")?.after(floorBtn);
  // Advanced: 0 on every fresh op, and only ever non-zero when sinking into a
  // floor an earlier toolpath already cleared.
  cutSec.appendChild(markAdvanced(startRow.el));

  const startHint = document.createElement("div");
  startHint.style.cssText = "font-size:11px;color:var(--accent);padding:3px 0 4px 0;display:none;";
  cutSec.appendChild(markAdvanced(startHint));

  /**
   * The hint carries the whole affordance. Without it the button is a mystery,
   * and — the actual failure this feature exists for — the user has no way to
   * know a previous operation left a floor here at all. It states the depth and
   * names the op that left it, and confirms rather than nags once they match.
   */
  const updateStartHint = (): void => {
    // Useful whenever Start depth is set to anything, independent of whether a
    // floor was detected under THIS op's footprint — it's about the
    // relationship between Start depth and Depth (both share the stock-top
    // datum; see CAM_TERMS.depth), not about what an earlier op left here.
    pastStartBtn.style.display =
      startRow.el.style.display !== "none" && Math.abs(state.startDepth) > EPS ? "" : "none";
    pastStartBtn.title = t("toolpath.pastStartTip", { depth: lenU(state.startDepth, doc) });

    if (startRow.el.style.display === "none") {
      startHint.style.display = "none";
      return;
    }
    const floor = floorUnderThisOp();
    // > -EPS, not >= 0: the rasterized height field's untouched-stock sentinel
    // round-trips through a Float32Array, so a footprint with no real floor
    // (straddling the edge of what an earlier op cleared, or nothing cleared
    // it at all) does not always come back as an exact 0 — see cam/lint.ts's
    // EPS. Without the tolerance, that residual slips past a bare `>= 0`, the
    // button "succeeds" by rounding it to a no-op 0, and this hint then lies
    // that the op starts on a floor that was never actually found.
    if (!floor || floor.floorDepth > -EPS) {
      floorBtn.style.display = "none";
      // Not the same as "nothing here at all": `deepestDepth` still reports
      // the deepest cell under the footprint even when the SHALLOWEST is
      // untouched stock, so a footprint straddling a pocket's rim shows up
      // here as floorDepth≈0 with deepestDepth well below it. That is a
      // completely silent state otherwise — button gone, hint gone, no way
      // for anyone to learn WHY short of reading this file — even though the
      // app has already worked out exactly what's wrong. Say it instead.
      startHint.style.display = floor && floor.deepestDepth < -EPS ? "" : "none";
      startHint.style.color = "var(--warn)";
      if (floor && floor.deepestDepth < -EPS) {
        startHint.textContent = t("toolpath.straddlesFloor", { depth: lenU(floor.deepestDepth, doc) });
      }
      return;
    }
    const by = floor.cutBy ? `"${floor.cutBy.name}"` : t("toolpath.earlierToolpath");
    floorBtn.style.display = "";
    floorBtn.title = t("toolpath.pocketFloorTip", { by, depth: lenU(floor.floorDepth, doc) });
    startHint.style.display = "";
    startHint.style.color = "var(--accent)";
    startHint.textContent =
      Math.abs(state.startDepth - floor.floorDepth) < 1e-6
        ? t("toolpath.startsOnFloor", { by })
        : t("toolpath.alreadyCleared", { by, depth: lenU(floor.floorDepth, doc) });
  };

  const throughBtn = document.createElement("button");
  throughBtn.className = "cbtn";
  throughBtn.textContent = t("toolpath.stockTop");
  throughBtn.title = t("toolpath.stockTopTip", { depth: lenU(doc.stockThickness, doc) });
  throughBtn.addEventListener("click", () => {
    // Through the board means all of the hole, not only the end of the drill's point.
    if (state.combo === "drill") {
      state.drillTipThrough = true;
      tipChk.checked = true;
    }
    depthRow.setValue("-stock");
    showTip();
  });
  depthRow.el.querySelector(".tp-fx-badge")?.after(throughBtn);

  /**
   * Writes a NUMBER, not a link — same reasoning as {@link floorBtn}: a live
   * formula referencing this op's own Start depth would need a second field to
   * be able to see the first (today's expressions only ever see named
   * variables and `stock`, evaluated the same way for every field), and the
   * one op-to-op link this dialog already has (the floor button) deliberately
   * stops short of that for the same reason — a value that can go stale is
   * supposed to go stale where `air-cut`/`start-depth-past-depth` can see it
   * and say so, not keep silently re-deriving itself off another field that
   * might itself be a formula.
   *
   * Defaults the "how far past start" amount to Stepdown — already the field
   * that means "one reasonable slice of material" — rather than inventing a
   * second number to type. The result lands in Depth as a plain value the
   * user can then edit directly, exactly like every other field here.
   */
  const pastStartBtn = document.createElement("button");
  pastStartBtn.className = "cbtn";
  pastStartBtn.textContent = t("toolpath.pastStart");
  pastStartBtn.addEventListener("click", () => {
    const v = Math.round((state.startDepth - state.stepdown) * 1000) / 1000;
    depthRow.setValue(v);
  });
  throughBtn.after(pastStartBtn);
  cutSec.appendChild(depthRow.el);
  /**
   * A v-carve reads this field as a FLOOR, which is the opposite of what it
   * means everywhere else: the carve deepens with the shape's own width and
   * bottoms out here, and `vcarveParamsForOp` maps 0 to *no* floor at all (peel
   * to the spine). That is Vectric's "Flat Depth", except that ours is always
   * on — `DEFAULTS.depth` is -3mm, so a new v-carve arrives already floored at
   * 3mm and a user who never touches the field is silently getting the clamped
   * cut. One static "Depth (mm)" label could say none of that, and the number
   * that turns the clamp off was not discoverable from anywhere in the UI.
   */
  const depthLabel = depthRow.el.querySelector("label");

  // V-bit effective width hint
  const vbitHint = document.createElement("div");
  vbitHint.style.cssText = "font-size:11px;color:var(--accent);padding:3px 0 4px 0;display:none;";
  cutSec.appendChild(vbitHint);

  const updateVBitHint = () => {
    if (state.toolType !== "v-bit" || state.combo !== "engrave") {
      vbitHint.style.display = "none";
      return;
    }
    const halfAngle = (state.vAngle / 2) * (Math.PI / 180);
    const width = 2 * Math.abs(state.depth) * Math.tan(halfAngle);
    vbitHint.textContent = t("toolpath.effectiveWidth", { width: lenU(width, doc) });
    vbitHint.style.display = "block";
  };

  const stepRow = paramRow(
    doc,
    state,
    "stepdown",
    t("toolpath.stepdown", { unit: du }),
    () => state.stepdown,
    (v) => {
      state.stepdown = v;
      updateReliefEstimate();
    },
    "len",
    {
      onChange: () => updateReliefEstimate(),
      help: CAM_TERMS.stepdown,
    },
  );
  cutSec.appendChild(stepRow.el);
  // A library tool carries a pass depth; loading it sets this op's step down,
  // as Vectric's and Fusion's tool databases do. Not over a formula: a step down
  // bound to an expression is the user's deliberate answer, and `setValue` would
  // drop the binding.
  events.onToolLoaded((def) => {
    if (typeof def.stepdown === "number" && def.stepdown > 0 && !state.paramExprs.stepdown) {
      stepRow.setValue(def.stepdown);
      updateReliefEstimate();
    }
  });

  // Peck depth — drill ops only
  const peckRow = paramRow(
    doc,
    state,
    "peckDepth",
    t("toolpath.peckDepth", { unit: du }),
    () => state.peckDepth,
    (v) => {
      state.peckDepth = v;
    },
    "len",
    { help: CAM_TERMS.peckDepth },
  );
  cutSec.appendChild(peckRow.el);

  // The drill's point (cam/drillTip.ts). Only for a drill bit: nothing else has one.
  const tipChk = document.createElement("input");
  tipChk.type = "checkbox";
  tipChk.className = "settings-checkbox";
  tipChk.checked = state.drillTipThrough;
  tipChk.dataset.testid = "drill-tip-through";
  const tipRow = dField(t("toolpath.drillTipThrough"), tipChk, CAM_TERMS.drillTipThrough);
  cutSec.appendChild(tipRow);
  const tipNote = document.createElement("div");
  tipNote.dataset.testid = "drill-tip-note";
  tipNote.style.cssText = "font-size:11px;padding:3px 0 4px 0;display:none;";
  cutSec.appendChild(tipNote);
  const showTip = (): void => {
    const offered = state.combo === "drill" && state.toolType === "drill";
    tipRow.style.display = offered ? "" : "none";
    const cut = { ...state, type: "drill" as const };
    const point = drillPastDepth({ ...cut, drillTipThrough: true });
    const reaches = Math.abs(state.depth) >= doc.stockThickness - EPS;
    const short = Math.abs(state.depth) - point < doc.stockThickness - EPS;
    const say = !offered || point <= 0 ? "" : state.drillTipThrough ? "on" : reaches && short ? "short" : "";
    tipNote.style.display = say ? "" : "none";
    tipNote.style.color = say === "short" ? "var(--warn)" : "var(--accent)";
    tipNote.textContent =
      say === "on"
        ? t("toolpath.drillTipGoes", { point: lenU(point, doc) })
        : say === "short"
          ? t("toolpath.drillTipShort")
          : "";
  };
  tipChk.addEventListener("change", () => {
    state.drillTipThrough = tipChk.checked;
    showTip();
  });
  events.onCutGeometryChanged(showTip);
  events.onToolTypeChanged(showTip);

  const stepoverRow = paramRow(
    doc,
    state,
    "stepover",
    t("toolpath.stepover", { unit: du }),
    () => state.stepover,
    (v) => {
      state.stepover = v;
    },
    undefined,
    { help: CAM_TERMS.stepover },
  );
  cutSec.appendChild(stepoverRow.el);

  // V-carve pitch
  const vStepRow = paramRow(
    doc,
    state,
    "vStep",
    t("toolpath.vStep", { unit: du }),
    () => state.vStep,
    (v) => {
      state.vStep = v;
    },
    "len",
    { help: CAM_TERMS.vcarvePitch },
  );
  cutSec.appendChild(vStepRow.el);

  // V-carve hop clearance — height (mm above the surface) for rapid hops between
  // contours. 0 = retract to safe Z (safe default); a positive value trades that
  // for speed, and is only safe if no clamp/fixture stands above the stock within
  // the carve. Off unless the user opts in.
  const vHopRow = paramRow(
    doc,
    state,
    "vHopClearance",
    t("toolpath.vHop", { unit: du }),
    () => state.vHopClearance,
    (v) => {
      state.vHopClearance = v;
    },
    "len",
    {
      title: t("toolpath.vHopTip"),
    },
  );
  cutSec.appendChild(vHopRow.el);

  // V-carve halftone: screen the photo as parallel V-grooves whose width carries
  // the tone, instead of carving it as a surface. The row pitch stops being a
  // free parameter (it is the bit's widest groove), so the stepover row below is
  // hidden while this is on rather than left sitting there being ignored.
  const halftoneChk = document.createElement("input");
  halftoneChk.type = "checkbox";
  halftoneChk.className = "settings-checkbox";
  halftoneChk.checked = state.halftone;
  halftoneChk.addEventListener("change", () => {
    state.halftone = halftoneChk.checked;
    // The width law here is the V's. Ticking this with a ball-nose loaded would
    // silently mean nothing, so switch the tool the way the relief rows do.
    if (state.halftone && state.toolType !== "v-bit") events.emitSetToolType("v-bit");
    updateReliefVisibility();
  });
  const halftoneRow = dField(t("toolpath.halftone"), halftoneChk);
  halftoneRow.title = t("toolpath.halftoneTip");
  cutSec.appendChild(halftoneRow);

  const halftoneLandRow = paramRow(
    doc,
    state,
    "halftoneLand",
    t("toolpath.grooveLand", { unit: du }),
    () => state.halftoneLand,
    (v) => {
      state.halftoneLand = v;
      updateReliefVisibility();
    },
    "len",
    {
      title: t("toolpath.grooveLandTip"),
    },
  );
  cutSec.appendChild(halftoneLandRow.el);

  // The screen this bit + depth actually produces. These numbers are geometry,
  // not preference — no adjustment to the image widens the tonal range — so they
  // belong in front of the user before the cut, not in a G-code comment after it.
  const halftoneInfoRow = document.createElement("div");
  halftoneInfoRow.className = "props-row";
  const halftoneInfoSpan = document.createElement("span");
  halftoneInfoSpan.style.cssText = "opacity:0.7;font-size:11px;";
  halftoneInfoRow.appendChild(halftoneInfoSpan);
  cutSec.appendChild(halftoneInfoRow);

  /**
   * The bit the relief maths must use: the library tool if one is selected, else
   * the inline fields. Shared by the halftone screen and the cusp readout — both
   * are geometry off the same bit, and reading it twice is how they would come
   * to disagree about which one is loaded.
   */
  const reliefBit = (): ToolShape & { vAngle: number; tipDiameter: number } => {
    const t = state.toolId ? doc.tools.find((td) => td.id === state.toolId) : undefined;
    return {
      toolType: t?.toolType ?? state.toolType,
      vAngle: t?.vAngle ?? state.vAngle,
      tipDiameter: t?.tipDiameter ?? state.tipDiameter ?? 0,
      diameter: effectiveToolDiameter(doc, state),
    };
  };

  const updateHalftoneInfo = (): void => {
    if (!state.halftone) {
      halftoneInfoSpan.textContent = "";
      return;
    }
    const bit = reliefBit();
    const depth = Math.abs(state.depth);
    const plan = halftonePlan(bit, depth, state.halftoneLand);
    const parts = [
      t("toolpath.halftoneGrooves", { width: lenU(plan.grooveWidth, doc), pitch: lenU(plan.rowPitch, doc) }),
      t("toolpath.halftoneDarkest", { pct: Math.round(plan.maxCoverage * 100) }),
    ];
    if (plan.minCoverage > 0)
      parts.push(t("toolpath.halftoneLightest", { pct: Math.round(plan.minCoverage * 100) }));
    if (plan.capped)
      parts.push(t("toolpath.halftoneFluteWarn", { depth: lenU(plan.usableDepth, doc) }));
    halftoneInfoSpan.textContent = t("toolpath.halftoneInfo", {
      angle: bit.vAngle,
      depth: lenU(depth, doc),
      parts: parts.join(" · "),
    });
  };

  // Relief engrave (a mill Engrave op targeting an image) — carve the image as
  // depth-modulated 2.5-D. Depth (max) + Stepdown above drive the cut; these set
  // the raster resolution. Needs a ball-nose/V-bit (forced below).
  const reliefLineRow = paramRow(
    doc,
    state,
    "rasterLineInterval",
    t("toolpath.reliefStepover", { unit: du }),
    () => state.rasterLineInterval,
    (v) => {
      state.rasterLineInterval = v;
      updateReliefEstimate();
    },
    "len",
    {
      title: t("toolpath.reliefStepoverTip"),
      onChange: () => {
        syncCusp();
        updateReliefEstimate();
      },
    },
  );
  cutSec.appendChild(reliefLineRow.el);

  // The stepover, stated as the surface it leaves — and drivable from that end.
  // Nothing new is stored: the two rows are one number read in both directions
  // (`cuspHeight` / `spacingForCusp`), which is how the CAM packages that expose
  // both link them. Asking for a finish is the question a user actually has; a
  // percentage of cutter diameter is an answer to it that changes meaning with
  // every bit.
  const cuspInp = document.createElement("input");
  cuspInp.type = "text";
  cuspInp.className = "dim";
  cuspInp.title = t("toolpath.cuspTip");
  // Same flex wrapper every `paramRow` uses, plus an invisible ƒx badge holding
  // its slot — so this input lines up with the ones above and below it. The
  // badge is only a spacer: a cusp is not a stored field, so there is nothing
  // here for a formula to drive, and a live badge would promise otherwise.
  const cuspWrap = document.createElement("div");
  cuspWrap.style.cssText = "display:flex;align-items:center;gap:4px;flex:1 1 auto;width:0;";
  const cuspSpacer = document.createElement("span");
  cuspSpacer.className = "tp-fx-badge";
  cuspSpacer.textContent = "ƒx";
  cuspSpacer.style.cssText = "visibility:hidden;padding:0 4px;flex:0 0 auto;";
  cuspSpacer.setAttribute("aria-hidden", "true");
  cuspWrap.append(cuspInp, cuspSpacer);
  const cuspRow = dField(t("toolpath.cuspHeight", { unit: du }), cuspWrap);
  cutSec.appendChild(cuspRow);

  // Beside the control, not in a tooltip: the percentage of cutter diameter, so
  // Vectric's 8-12% rule of thumb stays available as the sanity check on
  // whatever the calculator produced.
  const cuspNoteRow = document.createElement("div");
  cuspNoteRow.className = "props-row";
  const cuspNoteSpan = document.createElement("span");
  cuspNoteSpan.style.cssText = "opacity:0.7;font-size:11px;";
  cuspNoteRow.appendChild(cuspNoteSpan);
  cutSec.appendChild(cuspNoteRow);

  /**
   * A cusp is two orders of magnitude smaller than the lengths this dialog
   * usually shows, so the standard display precision rounds every useful answer
   * to "0.01" or "0.00" — a field that cannot show its own values. One extra
   * digit past a micron (a ten-thousandth of an inch) is enough to steer by and
   * still stops short of pretending the machine can hold it.
   */
  const cuspView = (mm: number): string =>
    formatLength(mm, doc.displayUnit, doc.displayUnit === "in" ? 5 : 3);

  /** Show the cusp the CURRENT stepover leaves (called after anything moves it). */
  function syncCusp(): void {
    const bit = reliefBit();
    const r = cuspReadout(bit, state.rasterLineInterval);
    const pct = t("toolpath.cuspPct", { pct: (r.fraction * 100).toFixed(0), d: lenU(bit.diameter, doc) });
    // A flat tool has no flank, so the cusp between passes is genuinely zero —
    // and printing "0.000" beside a 3D-finish stepover band reads as a perfect
    // surface, which is the opposite of the truth. What it leaves on a curve is
    // a FACET the width of the bit, and no cusp figure describes that. Only
    // reachable since the steep pass began admitting an end mill.
    if (state.toolType === "end-mill") {
      cuspInp.value = "";
      cuspInp.placeholder = t("toolpath.cuspFlatPlaceholder");
      cuspNoteSpan.textContent = t("toolpath.cuspFlatNote", { pct });
      return;
    }
    if (!r.overlapping) {
      // Not a large cusp — no cusp. Adjacent passes never touch, so what stands
      // between them is uncut stock at full height, and printing a number for it
      // would be inventing one.
      cuspInp.value = "";
      cuspInp.placeholder = t("toolpath.cuspNoOverlapPlaceholder");
      cuspNoteSpan.textContent = t("toolpath.cuspNoOverlap", { pct, suggested: lenU(r.suggested, doc) });
      return;
    }
    cuspInp.placeholder = "";
    cuspInp.value = cuspView(r.cusp);
    const band = r.inBand
      ? t("toolpath.cuspInBand", { pct })
      : t("toolpath.cuspOutBand", {
          pct,
          lo: FINISH_STEPOVER_BAND[0] * 100,
          hi: FINISH_STEPOVER_BAND[1] * 100,
          a: lenU(bit.diameter * FINISH_STEPOVER_BAND[0], doc),
          b: lenU(bit.diameter * FINISH_STEPOVER_BAND[1], doc),
        });
    // The figure in the box is for flat ground, and a carving is mostly slopes.
    cuspNoteSpan.textContent =
      r.cuspOnSlope === null
        ? band
        : `${band} ${t("toolpath.cuspOnSlope", { slope: cuspView(r.cuspOnSlope), unit: du })}`;
  }

  const commitCusp = (): void => {
    const raw = parseFloat(cuspInp.value.trim());
    if (!Number.isFinite(raw) || raw <= 0) {
      syncCusp();
      return;
    }
    const step = spacingForCusp(reliefBit(), toMM(raw, doc.displayUnit));
    // Through the row rather than around it: `setValue` clamps by the shared CAM
    // param table and drops any formula the stepover was bound to, which is what
    // typing a number into that row would have done.
    if (step > 0) reliefLineRow.setValue(step);
    // Re-read rather than trust the request — the stepover clamps, and a bit
    // finer than the asked-for cusp cannot deliver it.
    syncCusp();
    updateReliefEstimate();
  };
  cuspInp.addEventListener("change", commitCusp);
  cuspInp.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      commitCusp();
      cuspInp.blur();
    }
  });

  // Steep/shallow split. Nothing to size — the contour spacing and the 45° split
  // are both derived from the stepover above — so it is one checkbox, and the
  // sentence beside it says what changes rather than naming a strategy.
  const steepChk = document.createElement("input");
  steepChk.type = "checkbox";
  steepChk.className = "settings-checkbox";
  steepChk.checked = state.reliefSteepPass;
  steepChk.addEventListener("change", () => {
    state.reliefSteepPass = steepChk.checked;
    // A flat end mill is only admissible WITH the contours, so turning them off
    // has to take the tool with it — otherwise the dialog sits in a state the
    // emitter skips, and the user sees an empty preview with no explanation.
    updateReliefVisibility();
  });
  const steepRow = dField(t("toolpath.steepPass"), steepChk);
  steepRow.title = t("toolpath.steepTip");
  cutSec.appendChild(steepRow);

  const reliefDotRow = paramRow(
    doc,
    state,
    "rasterDotPitch",
    t("toolpath.reliefDotPitch", { unit: du }),
    () => state.rasterDotPitch,
    (v) => {
      state.rasterDotPitch = v;
    },
    "len",
    {
      title: t("toolpath.reliefDotPitchTip"),
    },
  );
  cutSec.appendChild(reliefDotRow.el);

  const reliefInvChk = document.createElement("input");
  reliefInvChk.type = "checkbox";
  reliefInvChk.className = "settings-checkbox";
  reliefInvChk.checked = state.rasterInvert;
  reliefInvChk.addEventListener("change", () => {
    state.rasterInvert = reliefInvChk.checked;
  });
  const reliefInvRow = dField(t("toolpath.reliefInvert"), reliefInvChk, CAM_TERMS.reliefInvert);
  cutSec.appendChild(reliefInvRow);

  const reliefGammaInp = document.createElement("input");
  reliefGammaInp.type = "number";
  reliefGammaInp.className = "dim";
  reliefGammaInp.step = "any";
  reliefGammaInp.min = "0.1";
  reliefGammaInp.value = String(state.reliefGamma);
  // The advice differs by mode and the two point OPPOSITE ways, so the tooltip
  // has to follow the mode rather than state one of them as the rule. A relief
  // shades a shaped surface (mid-tones usually want lifting); a halftone already
  // matches photo tone through the linear-light mapping, so gamma is only a trim
  // — and a groove in pale stock is not black, which shows up as flat DARKS, not
  // flat mid-tones.
  const RELIEF_GAMMA_TIP = t("toolpath.reliefGammaTip");
  const HALFTONE_GAMMA_TIP = t("toolpath.halftoneGammaTip");
  reliefGammaInp.title = RELIEF_GAMMA_TIP;
  reliefGammaInp.addEventListener("change", () => {
    const v = parseFloat(reliefGammaInp.value);
    if (Number.isFinite(v) && v > 0) state.reliefGamma = v;
  });
  const reliefGammaRow = dField(t("toolpath.reliefGamma"), reliefGammaInp);
  cutSec.appendChild(reliefGammaRow);

  // Background threshold: a photo's "white" is rarely pure white, so a dot AT OR
  // ABOVE this greyscale value is background — left at the surface instead of
  // air-cut. The direction is load-bearing and has been written down backwards
  // twice (here and in the relief help); `rasterEngrave` blanks `g >=
  // whiteThreshold`.
  // A `paramRow`, not a bare input, so the value can be driven by a formula and
  // so the clamp is the SAME one a bound expression gets — `paramRow` commits
  // through `clampOpParam`, and this row used to carry its own inline
  // `Math.min(1, Math.max(0.01, v))` that nothing else in the app shared.
  const reliefWhiteRowH = paramRow(
    doc,
    state,
    "reliefWhiteThreshold",
    t("toolpath.reliefFloor"),
    () => state.reliefWhiteThreshold,
    (v) => {
      state.reliefWhiteThreshold = v;
    },
    undefined,
    {
      title: t("toolpath.reliefFloorTip"),
    },
  );
  // Held, not appended anonymously: `updateReliefVisibility` can only hide a row
  // something still points at, and this one used to be offered on every op type.
  const reliefWhiteRow = reliefWhiteRowH.el;
  cutSec.appendChild(reliefWhiteRow);

  // Carve boundary: restrict the raster to inside chosen closed loops. This is
  // the Vectric "machining boundary" — kills the air-cut around the subject.
  const boundaryLabel = document.createElement("div");
  boundaryLabel.className = "props-row";
  boundaryLabel.textContent = t("toolpath.carveBoundary");
  boundaryLabel.style.cssText = "opacity:0.7;font-size:11px;margin-top:4px;";
  cutSec.appendChild(boundaryLabel);
  const boundaryBox = document.createElement("div");
  boundaryBox.className = "props-row";
  boundaryBox.style.cssText = "flex-wrap:wrap;gap:2px 12px;";
  const boundaryLoops = collectClosedLoops(doc.entities);
  boundaryBox.title = t("toolpath.carveBoundaryTip");
  const describeLoop = (loop: { ids: string[] }): string => {
    const ents = loop.ids
      .map((id) => doc.entities.find((e) => e.id === id))
      .filter((e): e is Entity => !!e);
    if (ents.length === 1) {
      switch (ents[0].type) {
        case "circle":
          return t("toolpath.loopCircle");
        case "rectangle":
          return t("toolpath.loopRectangle");
        case "polyline":
          return t("toolpath.loopPolyline");
        case "text":
          return t("toolpath.loopText");
      }
    }
    return tPlural("toolpath.loopOutline", loop.ids.length);
  };
  boundaryLoops.forEach((loop) => {
    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.className = "settings-checkbox";
    chk.checked = loop.ids.every((id) => state.reliefBoundaryIds.has(id));
    chk.title = t("toolpath.entityIds", { ids: loop.ids.join(", ") });
    chk.addEventListener("change", () => {
      for (const id of loop.ids) {
        if (chk.checked) state.reliefBoundaryIds.add(id);
        else state.reliefBoundaryIds.delete(id);
      }
    });
    const lbl = document.createElement("label");
    lbl.style.cssText = "display:inline-flex;align-items:center;gap:4px;";
    lbl.title = chk.title;
    lbl.appendChild(chk);
    lbl.appendChild(document.createTextNode(describeLoop(loop)));
    boundaryBox.appendChild(lbl);
  });
  if (boundaryLoops.length === 0) {
    const none = document.createElement("span");
    none.textContent = t("toolpath.drawClosedShapeFirst");
    none.style.cssText = "opacity:0.5;font-size:11px;";
    boundaryBox.appendChild(none);
  }
  cutSec.appendChild(boundaryBox);

  // A length, so it takes the "len" conversion and reads in the document's
  // display unit like every other millimetre field — the bare input did not, and
  // showed millimetres to an inch-unit document.
  const reliefBoundOffRowH = paramRow(
    doc,
    state,
    "reliefBoundaryOffset",
    t("toolpath.boundaryExpand", { unit: doc.displayUnit }),
    () => state.reliefBoundaryOffset,
    (v) => {
      state.reliefBoundaryOffset = v;
    },
    "len",
    {
      title: t("toolpath.boundaryOffsetTip"),
    },
  );
  const reliefBoundOffRow = reliefBoundOffRowH.el;
  cutSec.appendChild(reliefBoundOffRow);

  // Live cut-time estimate — a relief is a long job (often tens of minutes to
  // hours); surface it so a multi-MB, hour-long program isn't a surprise.
  const reliefEstRow = document.createElement("div");
  reliefEstRow.className = "props-row";
  const reliefEstSpan = document.createElement("span");
  reliefEstSpan.style.cssText = "opacity:0.7;font-size:11px;";
  reliefEstRow.appendChild(reliefEstSpan);
  cutSec.appendChild(reliefEstRow);

  const updateReliefEstimate = (): void => {
    // Depth and the bit drive both readouts, and every field that changes either
    // already refreshes the estimate — so piggyback rather than re-hook them all.
    updateHalftoneInfo();
    syncCusp();
    const ent = [...state.entityIds]
      .map((id) => doc.entities.find((e) => e.id === id))
      .find((e): e is RasterImageEntity => e instanceof RasterImageEntity);
    if (!ent) {
      reliefEstSpan.textContent = "";
      return;
    }
    const maxDepth = Math.abs(state.depth);
    const stepdown = state.stepdown > 0 ? state.stepdown : maxDepth;
    // Roughing rasters at the tool's stepover (fraction × diameter) over the
    // depth minus the finish allowance; the finish pass rasters at its line
    // interval over the full depth.
    // A halftone ignores the stepover field — its rows are the bit's groove width
    // — so estimating off that field would report a job several times the real one.
    const li =
      state.halftone && state.toolType === "v-bit"
        ? halftonePlan(reliefBit(), maxDepth, state.halftoneLand).rowPitch
        : state.rasterLineInterval > 0
          ? state.rasterLineInterval
          : DEFAULTS.rasterLineInterval;
    const passes = Math.max(1, Math.ceil(maxDepth / stepdown));
    const rows = ent.heightMM / li;
    const lenMM = rows * ent.widthMM * passes;
    const mins = state.feedrate > 0 ? lenMM / state.feedrate : 0;
    const time =
      mins >= 90 ? `${(mins / 60).toFixed(1)} h` : `${Math.max(1, Math.round(mins))} min`;
    // The Feed field a few rows above this is unit-aware; this estimate quoted
    // the same number raw, so an inch project read "1000 mm/min" beside a field
    // saying "39.4". `state.feedrate` is internal mm/min like every stored rate.
    reliefEstSpan.textContent = tPlural("toolpath.reliefEstimate", passes, {
      time,
      feed: formatFeed(state.feedrate, du),
      unit: du,
      rows: Math.round(rows),
    });
  };

  const strategySelect = document.createElement("select");
  strategySelect.className = "unit";
  // "offset" was labelled "Adaptive" and is not: its load follows the shape of
  // the wall. The real one is now a separate choice.
  for (const [v, l] of [
    ["offset", t("toolpath.strategyOffset")],
    ["adaptive", t("toolpath.strategyAdaptive")],
    ["raster", t("toolpath.strategyRaster")],
  ] as const) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = l;
    strategySelect.appendChild(o);
  }
  strategySelect.value = state.pocketStrategy;
  strategySelect.addEventListener("change", () => {
    state.pocketStrategy = strategySelect.value as "offset" | "adaptive" | "raster";
  });
  const strategyRow = dStackedField(t("toolpath.clearing"), strategySelect);
  cutSec.appendChild(strategyRow);

  // --- facing ---------------------------------------------------------------
  const faceTargetSelect = document.createElement("select");
  faceTargetSelect.className = "unit";
  for (const [v, l] of [
    ["stock", t("toolpath.faceTargetBlank")],
    ["bed", t("toolpath.faceTargetSpoilboard")],
    ["region", t("toolpath.faceTargetRegion")],
  ] as const) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = l;
    faceTargetSelect.appendChild(o);
  }
  faceTargetSelect.value = state.faceTarget;
  faceTargetSelect.addEventListener("change", () => {
    const wasRegion = state.faceTarget === "region";
    state.faceTarget = faceTargetSelect.value as "stock" | "bed" | "region";
    // Depth changes meaning with the target: below the blank's top for the
    // blank, the FINISH LEVEL for a drawn area — where 0, level with the work
    // around it, is the usual answer and a skim depth carried over would cut
    // into everything the cutter overhangs. Start the area from 0.
    if (state.faceTarget === "region" && !wasRegion) depthRow.setValue(0);
    // Re-run visibility: the spoilboard warning appears and disappears with it.
    update();
    // A drawn area is picked by clicking inside it; the geometry section listens
    // for this to swap the canvas picker (see syncPickMode there).
    events.emitCutGeometryChanged();
  });
  const faceTargetRow = dStackedField(t("toolpath.skim"), faceTargetSelect, CAM_TERMS.skim);
  cutSec.appendChild(faceTargetRow);

  // The spoilboard case is a different job, not a different setting: no
  // workpiece on the machine and Z zeroed on the board. Said here, at the
  // moment of choosing, as well as in the program and at pre-flight.
  const faceWarn = document.createElement("div");
  faceWarn.style.cssText =
    "font-size:11px;line-height:1.4;padding:6px 8px;border-radius:4px;" +
    "background:rgba(220,160,60,0.14);border:1px solid rgba(220,160,60,0.5);";
  faceWarn.textContent = t("toolpath.spoilboardWarn");
  cutSec.appendChild(faceWarn);

  // The bed size is an optional Machine Settings field, so nothing else tells someone choosing the
  // spoilboard that it is the one thing this needs: without it the program has no motion at all.
  const faceNoBed = document.createElement("div");
  faceNoBed.dataset.testid = "spoilboard-no-bed";
  faceNoBed.style.cssText =
    "font-size:11px;line-height:1.4;padding:6px 8px;border-radius:4px;" +
    "background:rgba(220,70,70,0.14);border:1px solid rgba(220,70,70,0.55);";
  faceNoBed.textContent = t("toolpath.spoilboardNoBed");
  cutSec.appendChild(faceNoBed);

  const faceDirSelect = document.createElement("select");
  faceDirSelect.className = "unit";
  for (const [v, l] of [
    ["x", t("toolpath.faceDirX")],
    ["y", t("toolpath.faceDirY")],
  ] as const) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = l;
    faceDirSelect.appendChild(o);
  }
  faceDirSelect.value = state.faceDirection;
  faceDirSelect.addEventListener("change", () => {
    state.faceDirection = faceDirSelect.value as "x" | "y";
  });
  const faceDirRow = dField(t("toolpath.faceRows"), faceDirSelect, CAM_TERMS.faceRows);
  cutSec.appendChild(faceDirRow);

  const faceOverhangRow = paramRow(
    doc,
    state,
    "faceOverhang",
    t("toolpath.faceOverhang", { unit: du }),
    () => state.faceOverhang,
    (v) => {
      state.faceOverhang = v;
    },
    "len",
  );
  faceOverhangRow.el.title = t("toolpath.faceOverhangTip");
  cutSec.appendChild(markAdvanced(faceOverhangRow.el));

  // Facing a drawn area: the passes run from how far it stands proud down to
  // the finish level (Depth, relabelled below), so the job zeroes on the work
  // around it — where someone flattening a high spot zeroes anyway.
  const faceTopRow = paramRow(
    doc,
    state,
    "faceTop",
    t("toolpath.faceRegionTop", { unit: du }),
    () => state.faceTop,
    (v) => {
      state.faceTop = v;
      updateFaceRegionEmpty();
    },
    "len",
    { onChange: () => updateFaceRegionEmpty() },
  );
  faceTopRow.el.title = t("toolpath.faceRegionTopTip");
  faceTopRow.el.dataset.testid = "face-region-top";
  cutSec.appendChild(faceTopRow.el);

  const faceStayChk = document.createElement("input");
  faceStayChk.type = "checkbox";
  faceStayChk.className = "settings-checkbox";
  faceStayChk.checked = state.faceStayInside;
  faceStayChk.dataset.testid = "face-stay-inside";
  faceStayChk.addEventListener("change", () => {
    state.faceStayInside = faceStayChk.checked;
  });
  const faceStayRow = dField(t("toolpath.faceStayInside"), faceStayChk, CAM_TERMS.faceStayInside);
  cutSec.appendChild(faceStayRow);

  // Said at the moment it is true, not only at pre-flight: a new area starts at
  // 0 above zero and a finish of 0, which is a pass with nothing between them.
  const faceRegionEmpty = document.createElement("div");
  faceRegionEmpty.dataset.testid = "face-region-empty";
  faceRegionEmpty.style.cssText = "font-size:11px;color:var(--accent);padding:3px 0 4px 0;display:none;";
  faceRegionEmpty.textContent = t("toolpath.faceRegionEmpty");
  cutSec.appendChild(faceRegionEmpty);
  function updateFaceRegionEmpty(): void {
    const region = state.combo === "face" && state.faceTarget === "region";
    faceRegionEmpty.style.display =
      region && regionFacePasses(state.faceTop, state.depth, state.stepdown).length === 0 ? "" : "none";
  }

  // Rest machining — clear only what a bigger tool left standing. 0 = off, so
  // the field is one number rather than a checkbox plus a number.
  const restRow = paramRow(
    doc,
    state,
    "restToolDiameter",
    t("toolpath.restRoughing", { unit: du }),
    () => state.restToolDiameter,
    (v) => {
      state.restToolDiameter = v;
    },
    "len",
  );
  restRow.el.title = t("toolpath.restTip");
  cutSec.appendChild(markAdvanced(restRow.el));

  // Finishing pass — profile + pocket only. Leaves an allowance during
  // roughing and removes it in a final full-depth wall lap.
  const finishChk = document.createElement("input");
  finishChk.type = "checkbox";
  finishChk.className = "settings-checkbox";
  finishChk.checked = state.finishPass;
  const finishRow = dField(t("toolpath.finishingPass"), finishChk, CAM_TERMS.finishPass);
  cutSec.appendChild(markAdvanced(finishRow));

  const finishAllowRow = paramRow(
    doc,
    state,
    "finishAllowance",
    t("toolpath.finishAllowance", { unit: du }),
    () => state.finishAllowance,
    (v) => {
      state.finishAllowance = v;
    },
    "len",
    { help: CAM_TERMS.finishAllowance },
  );
  cutSec.appendChild(markAdvanced(finishAllowRow.el));

  finishChk.addEventListener("change", () => {
    state.finishPass = finishChk.checked;
    finishAllowRow.el.style.display = finishChk.checked ? "" : "none";
  });

  // Skip edges on the stock edge — outside profiles only (the whole Cut section
  // is hidden on a laser). For a part flush with a board already cut to size:
  // the stretch of each lap that runs in air beside the board is not cut. Not
  // tucked under "Show more": it is the answer to a question people ask, and a
  // control nobody finds answers nothing. The note says what it costs.
  const skipEdgeChk = document.createElement("input");
  skipEdgeChk.type = "checkbox";
  skipEdgeChk.className = "settings-checkbox";
  skipEdgeChk.checked = state.skipStockEdges;
  skipEdgeChk.dataset.testid = "skip-stock-edges";
  const skipEdgeRow = dField(t("toolpath.skipStockEdges"), skipEdgeChk, CAM_TERMS.skipStockEdges);
  cutSec.appendChild(skipEdgeRow);
  const skipEdgeNote = document.createElement("div");
  skipEdgeNote.dataset.testid = "skip-stock-edges-note";
  skipEdgeNote.style.cssText = "font-size:11px;color:var(--accent);padding:3px 0 4px 0;display:none;";
  skipEdgeNote.textContent = t("toolpath.skipStockEdgesNote");
  cutSec.appendChild(skipEdgeNote);
  const showSkipEdges = (): void => {
    const offered = state.combo === "profile-outside";
    skipEdgeRow.style.display = offered ? "" : "none";
    skipEdgeNote.style.display = offered && state.skipStockEdges ? "" : "none";
  };
  skipEdgeChk.addEventListener("change", () => {
    state.skipStockEdges = skipEdgeChk.checked;
    showSkipEdges();
  });

  // Corner overcut — every cut that leaves a filleted inside corner: pockets,
  // inside profiles, and an outside profile's concave corners (an edge slot).
  // A dog-bone relieves each such corner so a mating square part seats despite
  // the tool's corner radius. Visibility is toggled in the combo handler below.
  const cornerSelect = document.createElement("select");
  cornerSelect.className = "unit";
  for (const [v, l] of [
    ["none", t("toolpath.cornerNone")],
    ["dogbone", t("toolpath.cornerDogbone")],
    ["tbone", t("toolpath.cornerTbone")],
  ] as const) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = l;
    cornerSelect.appendChild(o);
  }
  cornerSelect.value = state.cornerStyle;
  cornerSelect.addEventListener("change", () => {
    state.cornerStyle = cornerSelect.value as "none" | "dogbone" | "tbone";
    events.emitCutGeometryChanged();
  });
  const cornerRow = dField(t("toolpath.cornerOvercut"), cornerSelect, CAM_TERMS.cornerOvercut);
  cutSec.appendChild(markAdvanced(cornerRow));

  // Cut direction — profile contours (mill). Climb vs conventional relative to
  // the M3 spindle; visibility is set in the combo handler below.
  const dirSelect = document.createElement("select");
  dirSelect.className = "unit";
  for (const [v, l] of [
    ["climb", t("toolpath.cutClimb")],
    ["conventional", t("toolpath.cutConventional")],
  ] as const) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = l;
    dirSelect.appendChild(o);
  }
  dirSelect.value = state.cutDirection;
  dirSelect.addEventListener("change", () => {
    state.cutDirection = dirSelect.value as "climb" | "conventional";
  });
  const dirRow = dField(t("toolpath.cutDirection"), dirSelect, CAM_TERMS.cutDirection);
  cutSec.appendChild(markAdvanced(dirRow));

  // Plunge ramp angle — profile, pocket and relief-rough ramp into the cut instead
  // of plunging straight. Empty = the per-context default (shown as placeholder);
  // visibility + placeholder are set in the combo handler below.
  const rampRow = paramRow(
    doc,
    state,
    "rampAngle",
    t("toolpath.plungeRamp"),
    () => state.rampAngle ?? 0,
    (v) => {
      state.rampAngle = v > 0 ? Math.max(0.5, Math.min(45, v)) : undefined;
    },
    undefined,
    {
      placeholder: "auto",
      help: CAM_TERMS.rampAngle,
    },
  );
  cutSec.appendChild(markAdvanced(rampRow.el));

  const chamHint = document.createElement("div");
  chamHint.className = "cam-vbit-hint";
  const updateChamHint = () => {
    const half = Math.tan(((state.vAngle ?? 60) / 2) * (Math.PI / 180));
    const depth = half > 1e-6 ? state.chamferWidth / half : 0;
    chamHint.textContent = t("toolpath.chamferHint", {
      depth: formatLength(depth, du),
      unit: du,
      angle: (90 - (state.vAngle ?? 60) / 2).toFixed(0),
    });
  };
  const chamWidthRow = paramRow(
    doc,
    state,
    "chamferWidth",
    t("toolpath.chamferWidth", { unit: du }),
    () => state.chamferWidth,
    (v) => {
      state.chamferWidth = v;
      updateChamHint();
    },
    "len",
    {
      onChange: () => updateChamHint(),
      help: CAM_TERMS.chamferWidth,
    },
  );
  cutSec.appendChild(chamWidthRow.el);
  cutSec.appendChild(chamHint);

  const chamSideSelect = document.createElement("select");
  chamSideSelect.className = "unit";
  for (const [v, l] of [
    ["on", t("toolpath.bevelCenter")],
    ["outside", t("toolpath.bevelOutside")],
    ["inside", t("toolpath.bevelInside")],
  ] as const) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = l;
    chamSideSelect.appendChild(o);
  }
  chamSideSelect.value = state.chamferSide;
  chamSideSelect.addEventListener("change", () => {
    state.chamferSide = chamSideSelect.value as ChamferSide;
  });
  const chamSideRow = dField(t("toolpath.bevelSide"), chamSideSelect, CAM_TERMS.bevelSide);
  cutSec.appendChild(markAdvanced(chamSideRow));

  const sharpenChk = document.createElement("input");
  sharpenChk.type = "checkbox";
  sharpenChk.className = "settings-checkbox";
  sharpenChk.checked = state.sharpenCorners;
  sharpenChk.addEventListener("change", () => {
    state.sharpenCorners = sharpenChk.checked;
  });
  const sharpenRow = dField(t("toolpath.sharpenCorners"), sharpenChk, CAM_TERMS.sharpenCorners);
  cutSec.appendChild(markAdvanced(sharpenRow));
  updateChamHint();

  events.onCutGeometryChanged(() => {
    updateVBitHint();
    updateChamHint();
    updateFaceRegionEmpty();
    // The halftone screen is derived from the SAME bit geometry — angle, tip and
    // diameter — so anything that moves the V-bit hint moves the row pitch, and
    // with it the readout AND the cut-time estimate. Without this, changing the
    // V angle left both showing the previous bit's numbers.
    updateReliefEstimate();
  });

  const updateChamferVisibility = () => {
    const show = state.combo === "chamfer";
    chamWidthRow.el.style.display = show ? "" : "none";
    chamHint.style.display = show ? "" : "none";
    chamSideRow.style.display = show ? "" : "none";
    sharpenRow.style.display = show ? "" : "none";
  };

  // Coolant — per operation, shown only when the machine has coolant (a
  // machine-wide capability). Off/Mist (M7)/Flood (M8).
  if (getMachineHasCoolant()) {
    const coolantSelect = document.createElement("select");
    coolantSelect.className = "unit";
    for (const [v, l] of [
      ["off", t("toolpath.coolantNone")],
      ["mist", t("toolpath.coolantMist")],
      ["flood", t("toolpath.coolantFlood")],
    ] as const) {
      const o = document.createElement("option");
      o.value = v;
      o.textContent = l;
      coolantSelect.appendChild(o);
    }
    coolantSelect.value = state.coolant;
    coolantSelect.addEventListener("change", () => {
      state.coolant = coolantSelect.value as CoolantMode;
    });
    cutSec.appendChild(markAdvanced(dField(t("toolpath.coolant"), coolantSelect)));
  }

  if (isLaser) cutSec.style.display = "none";

  const opTargetsImage = (ids: Set<string>): boolean => {
    for (const id of ids) {
      if (doc.entities.find((e) => e.id === id) instanceof RasterImageEntity) return true;
    }
    return false;
  };

  // Relief rows visible only for a mill Engrave op targeting an image; that op
  // also needs a depth-shaping bit, so force a ball-nose if it's a flat end mill.
  const updateReliefVisibility = (): void => {
    const isFinish =
      (state.combo === "engrave" || state.combo === "relief") && opTargetsImage(state.entityIds);
    // Halftoning is a V-bit trick and only applies to the relief FINISH pass.
    const canHalftone = isFinish && state.toolType === "v-bit";
    const halftoning = canHalftone && state.halftone;
    halftoneRow.style.display = canHalftone ? "" : "none";
    for (const r of [halftoneLandRow.el, halftoneInfoRow])
      r.style.display = halftoning ? "" : "none";
    // The stepover is what a halftone DERIVES; leaving the field on screen while
    // it is ignored is the same lie as a disabled control that looks live. The
    // cusp row is the same number from the other end, so it follows exactly.
    reliefLineRow.el.style.display = isFinish && !halftoning ? "" : "none";
    for (const r of [cuspRow, cuspNoteRow, steepRow])
      r.style.display = isFinish && !halftoning ? "" : "none";
    reliefDotRow.el.style.display = isFinish ? "" : "none";
    // Image controls (invert / tone curve / estimate) belong to the relief finish,
    // and so do the background threshold and the carve boundary — a profile has no
    // photo to threshold and no raster to confine. Those four were appended with
    // nothing holding them, so this loop could not reach them and they showed on
    // every op type; helpContent describes all of them as relief controls.
    for (const r of [
      reliefInvRow,
      reliefGammaRow,
      reliefEstRow,
      reliefWhiteRow,
      boundaryLabel,
      boundaryBox,
      reliefBoundOffRow,
    ])
      r.style.display = isFinish ? "" : "none";
    // The THIRD copy of this tool list, found only by driving the dialog: the
    // emitter and the preview were deduped and this one still snapped the
    // selection back, so a flat end mill was unreachable however the emitter was
    // taught to accept it. One predicate, and it now knows about the steep pass —
    // which is the whole condition on a flat tool.
    if (
      isFinish &&
      !reliefToolSupported({ toolType: state.toolType, reliefSteepPass: state.reliefSteepPass })
    ) {
      events.emitSetToolType("ball-nose");
    }
    reliefGammaInp.title = halftoning ? HALFTONE_GAMMA_TIP : RELIEF_GAMMA_TIP;
    if (halftoning) updateHalftoneInfo();
    if (isFinish) updateReliefEstimate();
  };

  // The halftone row is gated on a V-bit being loaded, and the tool is chosen in
  // a different section — so without this the option stayed hidden however the
  // user set the tool, and the only way to reach it was not to need it.
  events.onToolTypeChanged(() => updateReliefVisibility());

  // The floor under an op is measured through its TOOL — `rasVcarve` declines to
  // rasterize a v-carve that has no V-bit at all — so the hint has to be redone
  // whenever the tool changes, and not only when a field in this section does.
  //
  // Without this the affordance vanished at exactly the moment it was wanted:
  // `update()` forces a V-bit for a v-carve/chamfer at its END, after this hint
  // has already run against the outgoing end mill, so selecting "V-Carve" hid
  // the pocket-floor button and left the stale hint text behind it. Green in
  // happy-dom, which has no layout and reported the button visible throughout.
  events.onToolTypeChanged(() => updateStartHint());

  const update = () => {
    if (isLaser) {
      cutSec.style.display = "none";
      return;
    }
    cutSec.style.display = "";
    // Chamfer's depth isn't an independent input — it's derived from the bevel
    // width and the V-bit's angle (chamferDepth(), read out in the hint below
    // the Width field). gcode.ts and stockRasterizer.ts both overwrite whatever
    // is in op.depth before using it, so an editable Depth box here would be a
    // control that visibly does nothing.
    depthRow.el.style.display = state.combo === "inlay" || state.combo === "chamfer" ? "none" : "";
    const isVCarveDepth = state.combo === "vcarve";
    const faceRegionDepth = state.combo === "face" && state.faceTarget === "region";
    if (depthLabel)
      depthLabel.textContent = isVCarveDepth
        ? t("toolpath.vcarveFlatDepth", { unit: du })
        : faceRegionDepth
          ? t("toolpath.faceRegionFinish", { unit: du })
          : t("toolpath.depth", { unit: du });
    // Set on the row rather than through paramRow's `help`, which is applied
    // once at construction; cleared on the way out so the v-carve tooltip
    // cannot linger on a profile.
    depthRow.el.title = isVCarveDepth
      ? termTip(CAM_TERMS.vcarveFlatDepth)
      : faceRegionDepth
        ? t("toolpath.faceRegionFinishTip")
        : termTip(CAM_TERMS.depth);
    // Gated on the SAME list the emitter and the lint read, so a row can never
    // offer a number the toolpath will ignore. A relief is the one case the type
    // alone cannot answer: it writes an `engrave` op, which does honour a start
    // depth — but a relief engrave is posted by `reliefImage`, which never walks
    // the pass ladder and reads |depth| as a heightfield MODULATION RANGE. The
    // field would sit there doing nothing, so it is not offered.
    // Facing a drawn area starts from its own "stands above zero", not from a
    // start depth below the top: the emitter does not read one there.
    const faceRegion = state.combo === "face" && state.faceTarget === "region";
    startRow.el.style.display =
      OP_HONOURS_START_DEPTH[OP_SHAPE_OF_COMBO[state.combo].type] &&
      state.combo !== "relief" &&
      !faceRegion
        ? ""
        : "none";
    updateStartHint();
    stepRow.el.style.display =
      state.combo === "drill" || state.combo === "vcarve" || state.combo === "inlay" ? "none" : "";
    peckRow.el.style.display = state.combo === "drill" ? "" : "none";
    showTip();
    stepoverRow.el.style.display = state.combo === "pocket" ? "" : "none";
    strategyRow.style.display = state.combo === "pocket" ? "" : "none";

    const facing = state.combo === "face";
    faceTargetRow.style.display = facing ? "" : "none";
    faceDirRow.style.display = facing ? "" : "none";
    faceOverhangRow.el.style.display = facing ? "" : "none";
    faceTopRow.el.style.display = faceRegion ? "" : "none";
    // "⊥ stock" sets Depth to the full board: right for a skim or a cut-through,
    // and on a drawn area's FINISH LEVEL it would flatten straight through the
    // work. Not offered there.
    throughBtn.style.display = faceRegion ? "none" : "";
    faceStayRow.style.display = faceRegion ? "" : "none";
    updateFaceRegionEmpty();
    // Only when the spoilboard is the target — on the blank it would be noise,
    // and a warning shown for everything is read as decoration.
    faceWarn.style.display = facing && state.faceTarget === "bed" ? "" : "none";
    faceNoBed.style.display = facing && state.faceTarget === "bed" && !getBed() ? "" : "none";
    // Rest machining is a clearing idea, so it belongs to the two ops that clear
    // — it was showing on a profile, where it would have been read as a promise
    // and done nothing. The emitter honours it for exactly these two.
    restRow.el.style.display = state.combo === "pocket" ? "" : "none";
    vStepRow.el.style.display = state.combo === "vcarve" || state.combo === "inlay" ? "" : "none";
    vHopRow.el.style.display = state.combo === "vcarve" || state.combo === "inlay" ? "" : "none";

    // On the line there is no wall to leave a skin on, so no finishing lap.
    const showFinish =
      (state.combo.startsWith("profile") && state.combo !== "profile-on") ||
      state.combo === "pocket";
    finishRow.style.display = showFinish ? "" : "none";
    finishAllowRow.el.style.display = showFinish && state.finishPass ? "" : "none";
    showSkipEdges();
    // Corner overcut relieves the corners a round cutter leaves filleted: a
    // pocket's corners, an inside profile's, AND an outside profile's concave
    // ones — the floor of a slot cut into a part's edge (a cross-lap, a
    // tab-and-slot). The emitter has relieved those since 5e1fbb36 and the save
    // path below writes it for every profile but on-the-line; the camBar split
    // (2da114a7) put the old inside-only rule back here, so the one place a
    // maker cuts an edge slot had no control. On the line there is no side for
    // the notch to go, so it stays off there, matching the save path.
    cornerRow.style.display =
      (state.combo.startsWith("profile") && state.combo !== "profile-on") ||
      state.combo === "pocket"
        ? ""
        : "none";
    // Cut direction — mill profile contours only (a laser beam has no climb/conventional).
    // On the line the cutter is buried full width — one flank climbs while the
    // other is conventional — so there is no direction to pick.
    dirRow.style.display =
      state.combo.startsWith("profile") && state.combo !== "profile-on" && !isLaser ? "" : "none";

    // Plunge ramp angle — ops that ramp into the cut (a mill's pocket or profile;
    // a relief's ramp lives on its roughing stage).
    const showRamp = state.combo === "pocket" || state.combo.startsWith("profile");
    rampRow.el.style.display = showRamp ? "" : "none";
    rampRow.inp.placeholder = "auto";

    updateChamferVisibility();
    updateReliefVisibility();

    if (state.combo === "thread") {
      // Hand back first: a saved thread switched away from and back again has its
      // own thread mill waiting, and a fresh one would lose its neck and reach.
      if (state.toolType !== "thread-mill") events.emitReleaseToolType();
      if (state.toolType !== "thread-mill") events.emitSetToolType("thread-mill");
    }
    // Chamfer and v-carve both need a V-bit (the cut angle comes from the tool).
    else if ((state.combo === "chamfer" || state.combo === "vcarve") && state.toolType !== "v-bit") {
      events.emitSetToolType("v-bit");
    } else if (RELEASES_A_FORCED_TOOL.has(state.combo) || state.toolType === "thread-mill") {
      events.emitReleaseToolType();
      // One tooth on a thin neck: it breaks doing anything but a thread. Still loaded
      // here means it was the saved toolpath's own, so there is nothing to hand back.
      if (state.toolType === "thread-mill") events.emitSetToolType("end-mill");
    }
    events.emitCutGeometryChanged();
    // Last: the count must be taken AFTER every row above has been gated in or
    // out for this op type, or the link offers rows this type does not have.
    disclosure.refresh();
  };

  const disclosure = attachDisclosure(cutSec, "cut");
  updateVBitHint();
  update();

  return { root: cutSec, update, updateReliefEstimate };
}
