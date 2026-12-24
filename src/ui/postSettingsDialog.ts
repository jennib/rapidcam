import { ARC_TOL_DEFAULT, circumference, defaultRotarySettings } from "../cam/klein";
import { getLaserPost, laserPostOptions } from "../cam/laserposts";
import {
  MACHINE_PRESET_CATEGORIES,
  MACHINE_PRESETS,
  type MachinePresetCategory,
  machinePreset,
  machinePresetLabel,
} from "../cam/machinePresets";
import { isBinaryLaserPost } from "../cam/laserposts/base";
import { millControllers } from "../cam/postprocessors/controllers";
import {
  getArcTolerance,
  getBed,
  getClampCeiling,
  getCustomGcode,
  getDefaultOrigin,
  getEmbedGcodeThumbnails,
  getHasToolChanger,
  getPauseAtManualToolChange,
  getMachineHasCoolant,
  getMachinePresetId,
  getMotion,
  getPostFor,
  getRotaryAxisWord,
  getRuidaHomingCorner,
  getTuftMachine,
  getDrawingCheck,
  setDrawingCheck,
  setArcTolerance,
  setBed,
  setClampCeiling,
  setCustomGcode,
  setDefaultOrigin,
  setEmbedGcodeThumbnails,
  setHasToolChanger,
  setPauseAtManualToolChange,
  setMachineHasCoolant,
  setMachinePresetId,
  setMotion,
  setPostFor,
  setRotaryAxisWord,
  setRuidaHomingCorner,
  setTuftMachine,
} from "../core/prefs";
import { formatLength, parseLength } from "../core/units";
import { t } from "../i18n";
import {
  type CADDocument,
  isLaser,
  isRotary,
  isTufting,
  MACHINE_KINDS,
  type MachineKind,
  type OriginDef,
  type RotarySettings,
} from "../model/document";
import { type BlockContext, createGcodeBlockEditor } from "./gcodeBlockEditor";
import { registerModal } from "./modal";
import { getMachineKindLabel } from "./modelLabels";
import { buildTuftMachineSection } from "./tuftMachineSection";
import { withProcessIcon } from "./processIcons";

/** Read when the dialog opens, so a post plugin installed since start-up is listed. */
const millPostOptions = (): [string, string][] =>
  millControllers((name) => t("machineSetup.pluginPost", { name })).map((c) => [c.id, c.label]);

interface MachineSettingsOptions {
  doc: CADDocument;
  pushHistory: () => void;
  onSaved?: () => void;
}

/**
 * The single home for machine configuration. Two scopes live here, but both read
 * as "my machine" to the user: the controller fields (post-processor, tool
 * changer) are stored on the document; the coolant capability and custom program
 * G-code are machine-wide (localStorage) preferences.
 */
export function showMachineSettingsDialog(opts: MachineSettingsOptions): void {
  const { doc } = opts;
  const current = getCustomGcode();

  const backdrop = document.createElement("div");
  backdrop.className = "welcome-backdrop";
  backdrop.style.zIndex = "9999";
  let unregister: () => void = () => {};
  const close = () => {
    unregister();
    // Cancel the block editors' pending re-render: a timer that fires after the
    // dialog is gone is the bug shape that resurrected the generator dialog's
    // ghost preview. Assigned below, once the editors exist.
    disposeBlocks();
    backdrop.remove();
  };
  let disposeBlocks: () => void = () => {};

  const container = document.createElement("div");
  container.className = "about-dialog post-settings-dialog";

  const closeBtn = document.createElement("button");
  closeBtn.className = "about-close";
  closeBtn.textContent = "✕";
  closeBtn.addEventListener("click", () => close());

  const title = document.createElement("h2");
  title.className = "post-settings-title";
  title.textContent = t("machineSettings.title");

  // Machine type — mill (spindle + Z) vs laser (fixed-Z beam). Drives which
  // G-code generator runs and which toolpath fields the CAM dialog shows.
  const kindSelect = document.createElement("select");
  kindSelect.className = "unit post-settings-select";
  for (const [v] of MACHINE_KINDS) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = getMachineKindLabel(v);
    kindSelect.appendChild(o);
  }
  kindSelect.value = doc.machineKind;
  const kindField = labeledRow(t("machineSettings.machineType"), withProcessIcon(kindSelect));

  // Controller (post-processor + tool changer). The post-processor dropdown
  // swaps between mill posts (LinuxCNC/GRBL) and laser controllers
  // (cam/laserposts) by machine type.
  const ppSelect = document.createElement("select");
  ppSelect.className = "unit post-settings-select";
  const ppField = labeledRow(t("machineSettings.postProcessor"), ppSelect);
  ppField.title = t("machineSettings.postProcessorTip");

  const ruidaBanner = document.createElement("div");
  ruidaBanner.style.cssText =
    "margin:8px 0 12px;padding:8px 10px;border-radius:6px;border:1px solid rgba(245,158,11,0.4);" +
    "background:rgba(245,158,11,0.08);color:#fbbf24;font-size:12px;line-height:1.4;";
  ruidaBanner.innerHTML = `<strong>${t("machineSettings.ruidaBannerStrong")}</strong> ${t("machineSettings.ruidaBannerText")}`;

  const homingSelect = smallSelect(
    [
      ["top-right", t("machineSettings.homingTopRight")],
      ["top-left", t("machineSettings.homingTopLeft")],
      ["bottom-left", t("machineSettings.homingBottomLeft")],
    ],
    getRuidaHomingCorner(),
  );
  const homingRow = labeledRow(t("machineSettings.homingCorner"), homingSelect);

  const tcCheck = document.createElement("input");
  tcCheck.type = "checkbox";
  tcCheck.checked = getHasToolChanger();
  const tcRow = checkRow(t("machineSettings.autoToolChanger"), tcCheck);
  tcRow.title = t("machineSettings.autoToolChangerTip");

  const pauseCheck = document.createElement("input");
  pauseCheck.type = "checkbox";
  pauseCheck.checked = getPauseAtManualToolChange();
  const pauseRow = checkRow(t("machineSettings.pauseManualTool"), pauseCheck);
  pauseRow.title = t("machineSettings.pauseManualToolTip");

  const coolantCheck = document.createElement("input");
  coolantCheck.type = "checkbox";
  coolantCheck.checked = getMachineHasCoolant();
  const coolantRow = checkRow(t("machineSettings.hasCoolant"), coolantCheck);

  const thumbCheck = document.createElement("input");
  thumbCheck.type = "checkbox";
  thumbCheck.checked = getEmbedGcodeThumbnails();
  const thumbRow = checkRow(t("machineSettings.embedThumbnail"), thumbCheck);

  // Travel envelope. BLANK MEANS UNSET and must stay usable — requiring a bed
  // size before you can draw is the setup friction this app avoids. When set it
  // buys one pre-flight check: does this job need more travel than the machine
  // has? Position is deliberately not checked (see cam/lint.ts checkBedTravel).
  // Shown in the document's unit. A machine's bed is a size the owner knows in
  // whichever unit they work in ("mine is 24 by 24"), and this dialog had four
  // length fields hardcoded to mm inside an app whose every other length follows
  // `displayUnit`. Stored in mm regardless — only the display changes.
  const du = doc.displayUnit;
  const bed0 = getBed();
  const bedXInput = smallNumber(
    bed0 ? Number(formatLength(bed0.width, du)) : 0,
    du === "in" ? "0.1" : "1",
  );
  const bedYInput = smallNumber(
    bed0 ? Number(formatLength(bed0.height, du)) : 0,
    du === "in" ? "0.1" : "1",
  );
  if (!bed0) {
    bedXInput.value = "";
    bedYInput.value = "";
  }
  bedXInput.placeholder = t("common.unset");
  bedYInput.placeholder = t("common.unset");
  const bedRowX = labeledRow(t("machineSettings.bedTravelX", { unit: du }), bedXInput);
  const bedRowY = labeledRow(t("machineSettings.bedTravelY", { unit: du }), bedYInput);
  const bedNote = document.createElement("p");
  bedNote.className = "post-settings-note";
  bedNote.textContent = t("machineSettings.bedNote");

  // Where zero starts on a new drawing, in the setup sheet's words. The open
  // drawing is left alone: moving its zero would move the cut.
  const zero0 = getDefaultOrigin();
  const newZeroSelect = smallSelect(
    (["front", "center", "back"] as const).flatMap((y) =>
      (["left", "center", "right"] as const).map((x): [string, string] => [
        `${x}-${y}`,
        t(`setupSheet.zeroAt.${x}-${y}`),
      ]),
    ),
    `${zero0.x}-${zero0.y}`,
  );
  const newZeroZSelect = smallSelect<OriginDef["z"]>(
    [
      ["top", t("newProject.originZTop")],
      ["bed", t("newProject.originZBed")],
    ],
    zero0.z,
  );
  newZeroSelect.setAttribute("aria-label", t("machineSettings.newZero"));
  newZeroZSelect.setAttribute("aria-label", t("machineSettings.newZeroZ"));
  const newZeroRow = labeledRow(t("machineSettings.newZero"), newZeroSelect);
  const newZeroZRow = labeledRow(t("machineSettings.newZeroZ"), newZeroZSelect);
  const newZeroNote = document.createElement("p");
  newZeroNote.className = "post-settings-note";
  newZeroNote.textContent = t("machineSettings.newZeroNote");

  // Picking a listed machine fills the two travel fields above — nothing more.
  // The bed is still what the fields hold when Save is pressed, so a pick can be
  // corrected before it is stored, and a hand edit that leaves the pick's numbers
  // turns the picker back to "not listed" rather than leave it naming a machine
  // whose travel is no longer what is saved.
  const presetSelect = buildPresetSelect();
  const fitsPreset = (): boolean => {
    const p = machinePreset(presetSelect.value);
    if (!p) return false;
    const w = parseLength(bedXInput.value, du);
    const h = parseLength(bedYInput.value, du);
    // Within what the field can show: an inch field holds 3 decimals.
    const tol = du === "in" ? 0.03 : 0.5;
    return w !== null && h !== null && Math.abs(w - p.xMM) <= tol && Math.abs(h - p.yMM) <= tol;
  };
  presetSelect.value = getMachinePresetId() ?? "";
  if (!fitsPreset()) presetSelect.value = "";
  presetSelect.addEventListener("change", () => {
    const p = machinePreset(presetSelect.value);
    if (!p) return;
    // Number(): the same trim the fields get when the dialog opens ("2616", not "2616.00").
    bedXInput.value = String(Number(formatLength(p.xMM, du)));
    bedYInput.value = String(Number(formatLength(p.yMM, du)));
  });
  for (const el of [bedXInput, bedYInput])
    el.addEventListener("input", () => {
      if (presetSelect.value && !fitsPreset()) presetSelect.value = "";
    });
  const presetRow = labeledRow(t("machineSettings.machinePreset"), presetSelect);
  const presetNote = document.createElement("p");
  presetNote.className = "post-settings-note";
  presetNote.textContent = t("machineSettings.machinePresetNote");

  // How the machine moves — read only by the run-time estimate. BLANK MEANS NOT
  // TOLD, and that stays fully usable: the estimate then assumes full speed
  // throughout. Deliberately NOT converted to the document's unit, unlike the bed
  // above: these are controller settings (GRBL $110/$112/$120) that the owner reads
  // off the controller in mm and mm/min whatever the drawing uses, and the
  // labels say so. A mill's numbers would be wrong for a laser, so the rows hide
  // for one (see applyKindVisibility) rather than apply to both.
  const motion0 = getMotion();
  const speedInput = (value: number | undefined, step: string): HTMLInputElement => {
    const i = smallNumber(value ?? 0, step);
    if (value === undefined) i.value = "";
    i.placeholder = t("common.unset");
    return i;
  };
  const rapidXYInput = speedInput(motion0?.rapidXY, "100");
  const rapidZInput = speedInput(motion0?.rapidZ, "100");
  const accelInput = speedInput(motion0?.accel, "10");
  const rapidXYRow = labeledRow(t("machineSettings.rapidXY"), rapidXYInput);
  const rapidZRow = labeledRow(t("machineSettings.rapidZ"), rapidZInput);
  const accelRow = labeledRow(t("machineSettings.acceleration"), accelInput);
  rapidXYRow.title = t("machineSettings.rapidXYTip");
  rapidZRow.title = t("machineSettings.rapidZTip");
  accelRow.title = t("machineSettings.accelerationTip");
  const speedNote = document.createElement("p");
  speedNote.className = "post-settings-note";
  speedNote.textContent = t("machineSettings.speedNote");
  const speedRows = [rapidXYRow, rapidZRow, accelRow, speedNote];

  // The highest retract the owner allows over a clamp. BLANK MEANS OFF, and off is
  // the default: RapidCAM then never changes a retract, and a rapid across a clamp is
  // only reported. A ceiling and not a target — it depends on the machine's Z travel
  // and the tool's length, which only the owner knows, so nothing here is guessed.
  // It is a length the owner measures, so it follows the document's unit like the
  // bed does (stored in mm either way). Hidden for a laser, which has no Z.
  const ceiling0 = getClampCeiling();
  const ceilingInput = smallNumber(
    ceiling0 !== null ? Number(formatLength(ceiling0, du)) : 0,
    du === "in" ? "0.1" : "1",
  );
  if (ceiling0 === null) ceilingInput.value = "";
  ceilingInput.placeholder = t("common.unset");
  const ceilingRow = labeledRow(t("machineSettings.clampCeiling", { unit: du }), ceilingInput);
  ceilingRow.title = t("machineSettings.clampCeilingTip");
  const ceilingNote = document.createElement("p");
  ceilingNote.className = "post-settings-note";
  ceilingNote.textContent = t("machineSettings.clampCeilingNote");
  const clampRows = [ceilingRow, ceilingNote];

  // Rotary — the per-job cylinder for a rotary machine (mill or laser). Shown
  // only when such a machine type is selected; the params live on doc.rotary, the
  // mode is the machine type itself (see cam/klein.ts).
  const rbase: RotarySettings = doc.rotary ?? defaultRotarySettings(doc);
  const wrapSelect = smallSelect(
    [
      ["y", t("machineSettings.wrapY")],
      ["x", t("machineSettings.wrapX")],
    ],
    rbase.wrapAxis,
  );
  const rWordSelect = smallSelect(
    [
      ["A", t("machineSettings.rotaryWordA")],
      ["B", t("machineSettings.rotaryWordB")],
    ],
    getRotaryAxisWord(),
  );
  // The diameter IS the stock — it drives the canvas width — so it belongs in
  // the document's unit even more clearly than the bed does.
  const diaInput = smallNumber(
    Number(formatLength(rbase.diameter, du)),
    du === "in" ? "0.05" : "0.5",
  );
  const zeroSelect = smallSelect(
    [
      ["surface", t("machineSettings.stockSurface")],
      ["center", t("machineSettings.rotaryCentre")],
    ],
    rbase.zero ?? "surface",
  );
  const tolInput = smallNumber(getArcTolerance(), "0.01");
  const rotaryInfo = document.createElement("div");
  rotaryInfo.className = "post-settings-note";
  const rotaryNote = document.createElement("p");
  rotaryNote.className = "post-settings-note";
  // Rows a BEAM rotary has no use for: it emits no Z (so no zero reference) and
  // no rotary word, and it never flattens arcs because it never wraps them.
  const zeroRow = labeledRow(t("machineSettings.zeroReference"), zeroSelect);
  const rWordRow = labeledRow(t("machineSettings.rotaryAxisWord"), rWordSelect);
  // Deliberately NOT converted, unlike the bed and the cylinder above. Arc
  // tolerance is a chord-error constant for G-code arc fitting, clamped to a
  // 0.001mm floor — and 0.001mm renders as "0.000" at the 3 decimals inches get,
  // so a converted field would show zero and parse back as zero, destroying the
  // setting on a round-trip. It is a machine calibration number, quoted in mm by
  // convention even on inch machines.
  const tolRow = labeledRow(t("machineSettings.arcTolerance"), tolInput);
  const rotarySection = document.createElement("div");
  rotarySection.append(
    labeledRow(t("machineSettings.wrapAxis"), wrapSelect),
    rWordRow,
    labeledRow(t("machineSettings.cylinderDiameter", { unit: du }), diaInput),
    zeroRow,
    tolRow,
    rotaryInfo,
    rotaryNote,
  );

  // Experimental, and its own section so it is never read as a machine setting.
  // It changes nothing about the program; it only adds a check at export.
  const expHeading = document.createElement("h3");
  expHeading.className = "post-settings-section-title";
  expHeading.textContent = t("machineSettings.experimentalHeading");
  const drawingCheckCheck = document.createElement("input");
  drawingCheckCheck.type = "checkbox";
  drawingCheckCheck.checked = getDrawingCheck();
  const drawingCheckRow = checkRow(t("machineSettings.drawingCheck"), drawingCheckCheck);
  drawingCheckRow.title = t("machineSettings.drawingCheckTip");
  const drawingCheckNote = document.createElement("p");
  drawingCheckNote.className = "post-settings-note";
  drawingCheckNote.textContent = t("machineSettings.drawingCheckNote");
  const experimentalSection = document.createElement("div");
  experimentalSection.className = "post-settings-experimental";
  experimentalSection.append(expHeading, drawingCheckRow, drawingCheckNote);

  // The tufting gun: its own settings, shown only for a tufting machine.
  const tuftSec = buildTuftMachineSection(getTuftMachine(), du);

  const readRotary = (): RotarySettings => ({
    axisWord: rWordSelect.value as "A" | "B",
    diameter: Math.max(0.1, parseLength(diaInput.value, du) ?? rbase.diameter),
    wrapAxis: wrapSelect.value as "x" | "y",
    zero: zeroSelect.value as "surface" | "center",
    arcTolerance: Math.max(0.001, Number(tolInput.value) || ARC_TOL_DEFAULT),
  });
  const updateRotaryInfo = (): void => {
    const s = readRotary();
    const laser = isLaser(kindSelect.value as MachineKind);
    const length = s.wrapAxis === "y" ? doc.canvas.width : doc.canvas.height;
    const wrapU = s.wrapAxis.toUpperCase();
    const circ = circumference(s);
    // A beam rotary substitutes the axis instead of wrapping it, so the number
    // that matters to the operator is the machine setup: how much travel on the
    // wrapped axis makes one revolution.
    // Every length here is a stock/travel dimension the operator measures, so
    // they follow the document's unit like the fields above. The one exception
    // is the laser steps/mm arithmetic: that is a GRBL controller setting,
    // literally "steps per millimetre", and stays mm whatever the drawing uses.
    const L = (mm: number) => `${formatLength(mm, du)}${du}`;
    const tail = laser
      ? `<b>${wrapU} is emitted in surface mm, not degrees</b> — set the rotary so one revolution = ` +
        `${circ.toFixed(1)}mm of ${wrapU} travel (${wrapU} steps/mm = steps-per-rev ÷ ${circ.toFixed(1)}).`
      : s.zero === "center"
        ? `Z0 = rotary <b>centre</b>: surface at Z${formatLength(s.diameter / 2, du)} (radius); gSender visualizes natively.`
        : `Z0 = stock <b>surface</b>: touch off on top. gSender needs its "Visualize non-center zeros" toggle.`;
    rotaryInfo.innerHTML =
      `⌀${formatLength(s.diameter, du)}${du} → circumference <b>${L(circ)}</b> = 360°` +
      `${laser ? "" : ` on ${s.axisWord}`} (the wrapped stock dimension). ` +
      `Cylinder length ${L(length)} on ${s.wrapAxis === "y" ? "X" : "Y"}.<br>` +
      tail;
  };
  const updateRotaryNote = (): void => {
    const laser = isLaser(kindSelect.value as MachineKind);
    rotaryNote.innerHTML =
      "The canvas is the unrolled cylinder surface, so the diameter <b>is</b> the stock: the wrapped stock " +
      "dimension stays locked to the circumference (π·⌀). " +
      (laser
        ? "The wrapped axis is <b>substituted</b>, not wrapped: it posts as an ordinary linear word in surface " +
          "millimetres, so the file runs on controllers with no 4th axis (GRBL). Focus the beam on the top of " +
          "the cylinder."
        : "The rotary word (A/B, degrees) replaces the wrapped axis and arcs are flattened into the wrap. " +
          "Set <b>Z0</b> per the reference chosen above.");
  };
  // Pair the rotary word with the wrap axis the usual way.
  wrapSelect.addEventListener("change", () => {
    rWordSelect.value = wrapSelect.value === "y" ? "A" : "B";
    updateRotaryInfo();
  });
  for (const el of [wrapSelect, rWordSelect, diaInput, zeroSelect, tolInput])
    el.addEventListener("input", updateRotaryInfo);

  // Remember each machine type's post pick so toggling doesn't lose it.
  // Both posts are held at once: machine type belongs to the DESIGN, so a laser
  // document must not find a mill controller stored (see SETTINGS_MODEL.md).
  let millPost = getPostFor("mill");
  let laserPost = getPostFor("laser");
  const fillPosts = (opts: [string, string][], value: string) => {
    ppSelect.innerHTML = "";
    for (const [v, l] of opts) {
      const o = document.createElement("option");
      o.value = v;
      o.textContent = l;
      ppSelect.appendChild(o);
    }
    ppSelect.value = value;
  };
  ppSelect.addEventListener("change", () => {
    if (isLaser(kindSelect.value as MachineKind)) laserPost = ppSelect.value;
    else millPost = ppSelect.value;
  });

  // Spindle/Z concepts don't apply to a laser; hide the tool-changer + coolant
  // rows in laser mode and swap the post-processor list to the laser controllers.
  const applyKindVisibility = () => {
    const kind = kindSelect.value as MachineKind;
    const laser = isLaser(kind);
    // A tufting gun posts one kind of program and has no cutter, coolant,
    // clamp lift or mill speeds; its own section carries what it does have.
    // The bed fit check is the mill's and laser's — a tufting job is checked
    // against its frame.
    const tufting = isTufting(kind);
    fillPosts(laser ? laserPostOptions() : millPostOptions(), laser ? laserPost : millPost);
    ppField.style.display = tufting ? "none" : "";
    tuftSec.root.style.display = tufting ? "" : "none";
    tcRow.style.display = laser || tufting ? "none" : "";
    pauseRow.style.display = tufting ? "none" : "";
    coolantRow.style.display = laser || tufting ? "none" : "";
    for (const row of [bedRowX, bedRowY, bedNote]) row.style.display = tufting ? "none" : "";
    // A frame of cloth has no front and back edge; New Project asks in its words.
    for (const row of [newZeroRow, newZeroNote]) row.style.display = tufting ? "none" : "";
    // No Z on a beam or a tufting gun, and a cylinder's zero is its own setting.
    newZeroZRow.style.display = laser || tufting || isRotary(kind) ? "none" : "";
    // The list is routers: a laser or a tufting frame is never on it.
    for (const row of [presetRow, presetNote]) row.style.display = laser || tufting ? "none" : "";
    experimentalSection.style.display = tufting ? "none" : "";
    for (const row of [...speedRows, ...clampRows])
      row.style.display = laser || tufting ? "none" : "";
    // The head decides posts / tool-changer / coolant; the stock decides whether
    // the cylinder params show. A BEAM rotary hides the three mill-only rotary
    // rows: it emits no Z (no zero reference) and substitutes the wrapped axis
    // rather than wrapping it, so there is no rotary word and no arc flattening.
    const rotary = isRotary(kind);
    rotarySection.style.display = rotary ? "" : "none";
    for (const row of [zeroRow, rWordRow, tolRow]) row.style.display = laser ? "none" : "";
    if (rotary) {
      updateRotaryInfo();
      updateRotaryNote();
    }
  };
  kindSelect.addEventListener("change", applyKindVisibility);
  applyKindVisibility();

  const note = document.createElement("p");
  note.className = "post-settings-note";
  note.textContent = t("machineSettings.customGcodeNote");

  // The block editors resolve their catalogue and explanations against the
  // controller and machine type selected ABOVE, both of which can change while
  // this dialog is open — hence blockContext() + refreshBlocks() wired into the
  // same handlers that swap the post list.
  const blockContext = (): BlockContext => ({
    postId: ppSelect.value,
    machine: isLaser(kindSelect.value as MachineKind) ? "laser" : "mill",
    coolantEnabled: coolantCheck.checked,
  });
  const startArea = createGcodeBlockEditor({
    label: t("machineSettings.startGcode"),
    slot: "start",
    value: current.start,
    placeholder: t("machineSettings.startGcodePlaceholder"),
    ctx: blockContext(),
  });
  const endArea = createGcodeBlockEditor({
    label: t("machineSettings.endGcode"),
    slot: "end",
    value: current.end,
    placeholder: t("machineSettings.endGcodePlaceholder"),
    ctx: blockContext(),
  });
  const refreshBlocks = (): void => {
    const c = blockContext();
    startArea.refresh(c);
    endArea.refresh(c);
  };
  ppSelect.addEventListener("change", refreshBlocks);
  kindSelect.addEventListener("change", refreshBlocks);
  coolantCheck.addEventListener("change", refreshBlocks);
  disposeBlocks = () => {
    startArea.dispose();
    endArea.dispose();
  };

  const updatePostVisibility = (): void => {
    const kind = kindSelect.value as MachineKind;
    const laser = isLaser(kind);
    const isBinary = laser && isBinaryLaserPost(getLaserPost(ppSelect.value));
    ruidaBanner.style.display = isBinary ? "" : "none";
    homingRow.style.display = isBinary ? "" : "none";
    thumbRow.style.display = laser ? "none" : "";
    note.style.display = isBinary ? "none" : "";
    startArea.field.style.display = isBinary ? "none" : "";
    endArea.field.style.display = isBinary ? "none" : "";
  };
  ppSelect.addEventListener("change", updatePostVisibility);
  kindSelect.addEventListener("change", updatePostVisibility);
  updatePostVisibility();

  const buttons = document.createElement("div");
  buttons.className = "post-settings-buttons";
  const cancel = document.createElement("button");
  cancel.className = "btn";
  cancel.textContent = t("common.cancel");
  cancel.addEventListener("click", () => close());
  const save = document.createElement("button");
  save.className = "btn btn-primary";
  save.textContent = t("common.save");
  save.addEventListener("click", () => {
    // Controller fields live on the document — push history only if they change.
    const kind = kindSelect.value as MachineKind;
    // A tufting machine can't be saved with a setting it can't use; the field
    // at fault is marked. From any other machine type the hidden section is
    // saved only if it is usable, so it is never lost and never half-written.
    const tuft = tuftSec.read();
    if (isTufting(kind) && !tuft) return;
    // The rotary cylinder params are the document's stock for a rotary machine;
    // clear them when the machine isn't rotary so a flat/laser file carries no
    // stale wrap settings.
    const newRotary = isRotary(kind) ? readRotary() : null;
    // The canvas IS the unrolled cylinder surface, so the wrapped dimension is
    // locked to the circumference (π·⌀). Changing the diameter here resizes it.
    const wrapKey: "width" | "height" | null = newRotary
      ? newRotary.wrapAxis === "x"
        ? "width"
        : "height"
      : null;
    const lockedWrap = newRotary ? Math.PI * newRotary.diameter : null;
    const canvasChanged = wrapKey !== null && Math.abs(doc.canvas[wrapKey] - lockedWrap!) > 1e-6;
    const rotaryChanged = JSON.stringify(doc.rotary ?? null) !== JSON.stringify(newRotary);
    // Only the JOB half goes on the document and onto the undo stack. Machine
    // type stays here because head x stock is a property of the design (laser
    // ops do not map onto mill ops); the controller, tool changer and the two
    // machine-ish rotary fields are profile, below. See SETTINGS_MODEL.md.
    if (doc.machineKind !== kind || rotaryChanged || canvasChanged) {
      opts.pushHistory();
      doc.machineKind = kind;
      doc.rotary = newRotary;
      // A rotary cylinder has no bed — it's always surface-zeroed (see cam/klein.ts).
      // Normalise an errant bed Z-origin so the saved file stays honest.
      if (isRotary(kind)) doc.origin.z = "top";
      if (wrapKey !== null) doc.canvas[wrapKey] = lockedWrap!;
    }
    // Machine profile (localStorage) — never written into the .rcam.
    setPostFor(isLaser(kind) ? "laser" : "mill", ppSelect.value);
    setRuidaHomingCorner(homingSelect.value as "top-right" | "top-left" | "bottom-left");
    setHasToolChanger(tcCheck.checked);
    setPauseAtManualToolChange(pauseCheck.checked);
    setRotaryAxisWord(rWordSelect.value as "A" | "B");
    setArcTolerance(Math.max(0.001, Number(tolInput.value) || ARC_TOL_DEFAULT));
    // Blank (or junk) clears it back to unset rather than storing a zero.
    const bw = parseLength(bedXInput.value, du) ?? 0;
    const bh = parseLength(bedYInput.value, du) ?? 0;
    setBed(bw > 0 && bh > 0 ? { width: bw, height: bh } : null);
    const [x, y] = newZeroSelect.value.split("-");
    const zero = { x, y, z: newZeroZSelect.value } as OriginDef;
    if (zero.x !== zero0.x || zero.y !== zero0.y || zero.z !== zero0.z) setDefaultOrigin(zero);
    // Only a pick whose numbers are still in the fields; a hidden (laser) picker
    // still holds the mill's pick, like the hidden speed rows hold its speeds.
    setMachinePresetId(fitsPreset() ? presetSelect.value : null);
    // Same rule as the bed: a blank or junk field is "not told", never a zero. Each
    // is kept or dropped on its own, and setMotion clears the profile when none
    // is left. The hidden laser-mode rows still hold their values, so saving from
    // laser mode leaves the mill's speeds as they were.
    const speed = (el: HTMLInputElement): number | undefined => {
      const n = Number(el.value);
      return el.value.trim() !== "" && Number.isFinite(n) && n > 0 ? n : undefined;
    };
    setMotion({
      rapidXY: speed(rapidXYInput),
      rapidZ: speed(rapidZInput),
      accel: speed(accelInput),
    });
    // Blank (or junk) is off, never a zero. The hidden laser-mode row still holds its
    // value, so saving from laser mode leaves the mill's ceiling as it was.
    const ceilingMm = parseLength(ceilingInput.value, du) ?? 0;
    setClampCeiling(ceilingMm > 0 ? ceilingMm : null);
    setMachineHasCoolant(coolantCheck.checked);
    setEmbedGcodeThumbnails(thumbCheck.checked);
    setDrawingCheck(drawingCheckCheck.checked);
    if (tuft) setTuftMachine(tuft);
    setCustomGcode({ start: startArea.value, end: endArea.value });
    close();
    doc.emitChange();
    opts.onSaved?.();
  });
  buttons.appendChild(cancel);
  buttons.appendChild(save);

  container.append(
    closeBtn,
    title,
    kindField,
    ppField,
    tuftSec.root,
    ruidaBanner,
    homingRow,
    tcRow,
    pauseRow,
    coolantRow,
    thumbRow,
    presetRow,
    presetNote,
    bedRowX,
    bedRowY,
    bedNote,
    newZeroRow,
    newZeroZRow,
    newZeroNote,
    ...speedRows,
    ...clampRows,
    rotarySection,
    experimentalSection,
    note,
    startArea.field,
    endArea.field,
    buttons,
  );
  backdrop.appendChild(container);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });
  unregister = registerModal(backdrop, close);
  document.body.appendChild(backdrop);
}

/** The listed machines, grouped smallest first, after a "not listed" choice. */
function buildPresetSelect(): HTMLSelectElement {
  const s = document.createElement("select");
  s.className = "unit post-settings-select";
  const none = document.createElement("option");
  none.value = "";
  none.textContent = t("machineSettings.machinePresetNone");
  s.appendChild(none);
  const catKey: Record<MachinePresetCategory, string> = {
    tabletop: "machineSettings.presetCatTabletop",
    benchtop: "machineSettings.presetCatBenchtop",
    prosumer: "machineSettings.presetCatProsumer",
    fullSheet: "machineSettings.presetCatFullSheet",
    commercial: "machineSettings.presetCatCommercial",
  };
  for (const cat of MACHINE_PRESET_CATEGORIES) {
    const group = document.createElement("optgroup");
    group.label = t(catKey[cat]);
    for (const p of MACHINE_PRESETS.filter((m) => m.category === cat)) {
      const o = document.createElement("option");
      o.value = p.id;
      o.textContent = machinePresetLabel(p);
      group.appendChild(o);
    }
    s.appendChild(group);
  }
  return s;
}

function labeledRow(label: string, control: HTMLElement): HTMLElement {
  const field = document.createElement("div");
  field.className = "post-settings-field post-settings-row";
  const lab = document.createElement("label");
  lab.textContent = label;
  field.append(lab, control);
  return field;
}

/** A compact dropdown styled to match the dialog's other selects. */
function smallSelect<T extends string>(options: [T, string][], value: T): HTMLSelectElement {
  const s = document.createElement("select");
  s.className = "unit post-settings-select";
  for (const [v, l] of options) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = l;
    s.appendChild(o);
  }
  s.value = value;
  return s;
}

/** A compact number input styled to match the dialog's selects. */
function smallNumber(value: number, step: string): HTMLInputElement {
  const i = document.createElement("input");
  i.type = "number";
  i.min = "0";
  i.step = step;
  i.value = String(value);
  i.className = "unit post-settings-select";
  i.style.width = "90px";
  return i;
}

function checkRow(label: string, check: HTMLInputElement): HTMLElement {
  const row = document.createElement("label");
  row.className = "post-settings-check";
  const text = document.createElement("span");
  text.textContent = label;
  row.append(check, text);
  return row;
}

// `textareaField` lived here until the custom-G-code fields grew a picker and an
// explanation pane; both are now built by ui/gcodeBlockEditor, which owns the
// textarea itself. No other field in this dialog is a textarea.
