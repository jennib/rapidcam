/**
 * Tool section: library load/save, tool type, diameter, feeds/speeds, conditional V-bit/drill fields.
 */

import { CAM_TERMS } from "../../../../cam/camTerms";
import { needsFluteCount, publishedCutFor } from "../../../../cam/materials";
import { addTool, loadLibrary } from "../../../../cam/toolLibrary";
import { adoptTool, firstToolOfType, libraryInJob, toolNumberInJob } from "../../../../cam/toolPick";
import { STARTER_THREAD_MILL } from "../../../../cam/threadOp";
import { DEFAULTS, TOOL_TYPE_LABELS, type ToolDef, type ToolType } from "../../../../cam/types";
import { formatFeed, formatNativeLength, type Unit } from "../../../../core/units";
import { t, tPlural } from "../../../../i18n";
import type { CADDocument } from "../../../../model/document";
import { promptDialog } from "../../../modal";
import { materialLabel } from "../../../materialLabels";
import { getToolTypeLabel } from "../../../modelLabels";
import { toast } from "../../../toast";
import { dField, dSection, paramRow } from "../dialogDom";
import { type OpDialogEvents, threadMillFields, type ToolState } from "../opDialogState";
import type { ToolReloads } from "../toolReloads";

export function buildToolSection(
  doc: CADDocument,
  state: ToolState,
  events: OpDialogEvents,
  reloads: ToolReloads,
  title = "Tool",
  /**
   * Test handle for this section's tool-type select. A 3-D Relief job builds this
   * section TWICE — once for the finish tool, once for roughing — and the second
   * one is built even while the stage is hidden, so a single shared id resolves to
   * two elements in every document, relief or not. That took out four specs that
   * had nothing to do with relief. One id per stage, and the default keeps the
   * name every existing spec already uses.
   */
  toolTypeTestId = "tool-type-select",
): HTMLElement {
  const toolSec = dSection(title === "Tool" ? t("toolpath.toolTitle") : title);
  const toolSectionTitle = toolSec.querySelector(".tp-dialog-section-title") as HTMLElement;
  const toolArrow = document.createElement("span");
  toolArrow.style.cssText = "float:right;margin-left:6px;font-style:normal;";
  toolSectionTitle.style.cursor = "pointer";
  toolSectionTitle.appendChild(toolArrow);

  const toolContent = document.createElement("div");
  toolContent.style.cssText = "display:flex;flex-direction:column;gap:7px;";

  // The unit this tool's fields are entered/shown in: the loaded library tool's
  // native unit, or the document's display unit for an inline tool.
  const toolUnit = (): Unit => state.toolUnit ?? doc.displayUnit;

  // Unit indicator badge (mm/in) beside the section title.
  const unitBadge = document.createElement("span");
  unitBadge.style.cssText =
    "float:right;margin-left:8px;font-style:normal;font-size:10px;font-weight:600;" +
    "padding:1px 6px;border-radius:3px;background:var(--accent-dim,#2d6cdf);color:#fff;";
  toolSectionTitle.appendChild(unitBadge);

  const refreshLabelFns: Array<() => void> = [];
  const updateUnitIndicator = () => {
    const u = toolUnit();
    unitBadge.textContent = u;
    unitBadge.title = u === "in" ? t("toolpath.toolUnitIn") : t("toolpath.toolUnitMm");
    for (const fn of refreshLabelFns) fn();
  };

  // `key` is a dictionary label with a {unit} placeholder ("Feed ({unit}/min)"),
  // so the per-minute suffix belongs to the translation, not to this code.
  const withUnitLabel = (row: { el: HTMLElement }, key: string): void => {
    const label = row.el.querySelector("label");
    if (!label) return;
    const apply = () => {
      label.textContent = t(key, { unit: toolUnit() });
    };
    apply();
    refreshLabelFns.push(apply);
  };

  /**
   * What the collapsed section says instead of nothing.
   *
   * The seven rows below describe a cutter that, for most jobs, was decided the
   * moment a library tool was picked — they are a readout, not seven questions.
   * Collapsed they were previously invisible, so the only way to check which bit
   * an op would run was to expand and read seven numbers; the summary is the
   * same answer in one line, and it is why the section can now start collapsed
   * on a NEW op too rather than only when editing an existing one.
   */
  const toolSummary = document.createElement("div");
  toolSummary.className = "tp-tool-summary";
  toolSummary.dataset.testid = "tool-summary";

  const describeTool = (): string => {
    const u = toolUnit();
    // A library tool by the name the person gave it, which is how they know it;
    // a one-off cutter by its type.
    const linked = state.toolId ? doc.tools.find((x) => x.id === state.toolId) : undefined;
    // `formatNativeLength` already carries its unit; `formatFeed` does not, which
    // is why only the feed appends one here.
    const parts = [linked?.name ?? getToolTypeLabel(state.toolType), `⌀${formatNativeLength(state.diameter, u)}`];
    if (state.toolType === "v-bit" || state.toolType === "tapered-ball-nose") {
      parts.push(`${state.vAngle}°`);
    }
    parts.push(`T${state.toolNumber}`);
    parts.push(`${state.spindleSpeed} rpm`);
    parts.push(`${formatFeed(state.feedrate, u)} ${u}/min`);
    return parts.join(" · ");
  };

  let toolExpanded = false;
  /**
   * Write the one-line readout. Only while collapsed: expanded, the summary is
   * hidden and the rows are the readout.
   */
  /**
   * Where this tool's numbers come from when the project has a material: the
   * published row by name, so a 6 mm bit running 1/4" numbers says so. Shown
   * collapsed and expanded alike. Read off the JOB's copy, the one the
   * toolpath posts; an edited field forks the toolpath off it and the note goes.
   */
  const materialNote = document.createElement("div");
  materialNote.dataset.testid = "toolpath-material-note";
  materialNote.style.cssText = "font-size:11px;color:var(--text-dim);margin:2px 0 6px;line-height:1.35;";
  /** A tool loaded from the library changes every toolpath on it, so say how many. */
  const reloadNote = document.createElement("div");
  reloadNote.className = "tp-reload-note";
  reloadNote.dataset.testid = "toolpath-reload-note";
  const refreshReloadNote = () => {
    const n = reloads.othersChanged(state.toolId);
    reloadNote.hidden = n === 0;
    reloadNote.textContent = n === 0 ? "" : tPlural("toolpath.reloadChangesOthers", n);
  };
  const refreshMaterialNote = () => {
    refreshReloadNote();
    const m = doc.material;
    const tool = state.toolId ? doc.tools.find((x) => x.id === state.toolId) : undefined;
    if (!m || !tool || doc.isLaser || doc.isTufting) {
      materialNote.style.display = "none";
      return;
    }
    const material = materialLabel(m);
    const cut = publishedCutFor(tool, m);
    if (cut) {
      materialNote.textContent = t("toolpath.materialCut", {
        material,
        size: cut.size,
        flutes: tPlural("toolpath.flutesCount", cut.flutes),
      });
    } else if (needsFluteCount(tool, m)) {
      // The one case the person can fix in a second: say how.
      materialNote.textContent = t("toolpath.materialNoFlutes", { material });
    } else {
      materialNote.textContent = t("toolpath.materialNoCut", { material });
    }
    materialNote.style.display = "";
  };
  const refreshToolSummary = () => {
    refreshMaterialNote();
    if (toolExpanded) return;
    toolSummary.textContent = describeTool();
    toolSummary.title = t("toolpath.toolSummaryTip");
  };
  const applyToolCollapse = () => {
    toolContent.style.display = toolExpanded ? "" : "none";
    toolSummary.style.display = toolExpanded ? "none" : "";
    toolArrow.textContent = toolExpanded ? "▲" : "▼";
    // Rebuilt on the way back to collapsed rather than on every keystroke: the
    // library picker and all seven fields live inside `toolContent`, so a person
    // can only change them by expanding first. A person is not the only thing
    // that changes the tool: choosing the operation TYPE can (V-Carve imposes a
    // V-bit), and that happens with the section collapsed. The change handler
    // below refreshes it for that case.
    refreshToolSummary();
  };
  toolSectionTitle.addEventListener("click", () => {
    toolExpanded = !toolExpanded;
    applyToolCollapse();
  });
  toolSec.appendChild(toolSummary);
  toolSec.appendChild(materialNote);
  toolSec.appendChild(reloadNote);

  // --- library row ---
  const libRow = document.createElement("div");
  libRow.style.cssText = "display:flex;gap:6px;margin-bottom:8px;";
  const loadLibBtn = document.createElement("button");
  loadLibBtn.className = "btn";
  loadLibBtn.style.flex = "1";
  loadLibBtn.textContent = t("toolpath.loadFromLibrary");
  const saveLibBtn = document.createElement("button");
  saveLibBtn.className = "btn";
  saveLibBtn.style.flex = "1";
  saveLibBtn.textContent = t("toolpath.saveToLibrary");
  libRow.appendChild(loadLibBtn);
  libRow.appendChild(saveLibBtn);
  toolContent.appendChild(libRow);

  const libPicker = document.createElement("div");
  libPicker.style.cssText =
    "display:none;margin-bottom:8px;max-height:140px;overflow-y:auto;" +
    "background:var(--panel);border:1px solid var(--border);border-radius:4px;";
  toolContent.appendChild(libPicker);

  const refreshPicker = () => {
    libPicker.innerHTML = "";
    const tools = loadLibrary();
    if (tools.length === 0) {
      const mt = document.createElement("div");
      mt.style.cssText = "padding:8px;font-size:11px;color:var(--text-dim)";
      mt.textContent = t("toolpath.emptyLibrary");
      libPicker.appendChild(mt);
      return;
    }
    for (const tool of tools) {
      const row = document.createElement("div");
      // A real handle rather than a shape. Tests used to find these rows by
      // "a div with exactly three children" — and the Tool section itself
      // acquired a third child (the collapsed summary), so the heuristic
      // matched the SECTION first and clicked it, toggling the collapse instead
      // of loading a tool. A structural guess about a row is a guess about
      // every ancestor of that row too.
      row.className = "tp-lib-row";
      row.style.cssText =
        "display:flex;align-items:center;gap:6px;padding:5px 8px;cursor:pointer;" +
        "border-bottom:1px solid var(--border);font-size:11px;";
      row.addEventListener("mouseover", () => {
        row.style.background = "var(--panel-2)";
      });
      row.addEventListener("mouseout", () => {
        row.style.background = "";
      });
      const numSpan = document.createElement("span");
      numSpan.style.cssText = "flex:0 0 auto;min-width:22px;font-weight:600;color:var(--text-dim);";
      numSpan.textContent = typeof tool.number === "number" ? `T${tool.number}` : "—";
      numSpan.title =
        typeof tool.number === "number"
          ? t("toolpath.loadsAsToolNumber", { n: tool.number })
          : t("toolpath.noToolNumber");
      row.appendChild(numSpan);
      const nameSpan = document.createElement("span");
      nameSpan.style.flex = "1";
      nameSpan.textContent = tool.name;
      const detailSpan = document.createElement("span");
      detailSpan.style.color = "var(--text-dim)";
      detailSpan.textContent = `⌀${formatNativeLength(tool.diameter, tool.unit ?? doc.displayUnit)}`;
      row.appendChild(nameSpan);
      row.appendChild(detailSpan);
      row.addEventListener("click", () => {
        applyToolDef(tool);
        libPicker.style.display = "none";
        loadLibBtn.textContent = t("toolpath.loadFromLibrary");
      });
      libPicker.appendChild(row);
    }
  };

  let pickerOpen = false;
  loadLibBtn.addEventListener("click", () => {
    pickerOpen = !pickerOpen;
    if (pickerOpen) {
      refreshPicker();
      libPicker.style.display = "block";
      loadLibBtn.textContent = t("toolpath.closeLibrary");
    } else {
      libPicker.style.display = "none";
      loadLibBtn.textContent = t("toolpath.loadFromLibrary");
    }
  });

  saveLibBtn.addEventListener("click", async () => {
    const name = await promptDialog({
      title: t("toolpath.saveToolTitle"),
      label: t("toolpath.saveToolNameLabel"),
      initial:
        state.toolType === "v-bit"
          ? `${state.vAngle}° ${getToolTypeLabel("v-bit")} ⌀${formatNativeLength(state.diameter, state.toolUnit ?? doc.displayUnit)}`
          : `⌀${formatNativeLength(state.diameter, state.toolUnit ?? doc.displayUnit)} ${getToolTypeLabel(state.toolType)}`,
      confirmLabel: t("common.save"),
    });
    if (!name) return;
    const def: ToolDef = {
      id: `tool-${Date.now()}`,
      name,
      number: state.toolNumber,
      toolType: state.toolType,
      diameter: state.diameter,
      vAngle: state.vAngle,
      tipAngle: state.tipAngle,
      tipDiameter: state.toolType === "tapered-ball-nose" ? state.tipDiameter : undefined,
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
      // The op's pass depth goes with it, so loading this tool again restores it.
      // Read only where this section's state has one: every stage that mounts
      // the Tool section cuts in passes today, but the type does not promise it.
      stepdown:
        "stepdown" in state && typeof state.stepdown === "number" && state.stepdown > 0
          ? state.stepdown
          : undefined,
      unit: state.toolUnit ?? doc.displayUnit,
    };
    addTool(def);
    // This is the one route that can put a duplicate INTO the library, so it is
    // the one place the library's own warning would never be seen. The number
    // is saved as-is rather than reallocated — the op's slot is the user's
    // answer, not ours — but a silent ambiguity is what the linter later calls
    // an error, so say it here while it is still a rename.
    const clashing = loadLibrary().filter((t) => t.id !== def.id && t.number === def.number);
    if (clashing.length > 0) {
      toast(t("toolpath.toolNumberClash", { n: def.number ?? "", other: clashing[0].name }), 4200);
    }
    if (pickerOpen) refreshPicker();
  });

  // --- tool type ---
  const toolTypeSelect = document.createElement("select");
  toolTypeSelect.className = "unit";
  toolTypeSelect.dataset.testid = toolTypeTestId;
  for (const [v] of Object.entries(TOOL_TYPE_LABELS) as [ToolType, string][]) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = getToolTypeLabel(v);
    toolTypeSelect.appendChild(o);
  }
  toolTypeSelect.value = state.toolType;
  toolContent.appendChild(dField(t("toolpath.toolType"), toolTypeSelect, CAM_TERMS.toolType));

  // Manual edits to any tool-defining field fork the op off its library tool.
  const fork = () => {
    state.toolId = undefined;
    refreshMaterialNote();
  };

  // Deliberately NOT an `onFork` row. Every other field here describes the
  // cutter, so editing one means "this is a different tool"; the T-number
  // describes which slot it is loaded in, and resolveOpTool never overrides it.
  // Forking on it made overriding a seeded number cost the op its library link
  // — and with it the feeds and geometry that link exists to keep in sync.
  const toolNumRow = paramRow(
    doc,
    state,
    "toolNumber",
    t("toolpath.toolNumber"),
    () => state.toolNumber,
    (v) => {
      state.toolNumber = v;
    },
    undefined,
    { help: CAM_TERMS.toolNumber },
  );
  const diamRow = paramRow(
    doc,
    state,
    "diameter",
    t("toolpath.diameter", { unit: toolUnit() }),
    () => state.diameter,
    (v) => {
      state.diameter = v;
      events.emitCutGeometryChanged();
    },
    "len",
    {
      onFork: fork,
      onChange: () => events.emitCutGeometryChanged(),
      help: CAM_TERMS.diameter,
      unit: () => toolUnit(),
    },
  );
  withUnitLabel(diamRow, "toolpath.diameter");
  const vAngleRow = paramRow(
    doc,
    state,
    "vAngle",
    t("toolpath.vAngle"),
    () => state.vAngle,
    (v) => {
      state.vAngle = v;
      events.emitCutGeometryChanged();
    },
    undefined,
    { onFork: fork, onChange: () => events.emitCutGeometryChanged(), help: CAM_TERMS.vAngle },
  );
  const tipAngleRow = paramRow(
    doc,
    state,
    "tipAngle",
    t("toolpath.tipAngle"),
    () => state.tipAngle,
    (v) => {
      state.tipAngle = v;
      events.emitCutGeometryChanged();
    },
    undefined,
    { onFork: fork, onChange: () => events.emitCutGeometryChanged() },
  );
  const tipRow = paramRow(
    doc,
    state,
    "tipDiameter",
    t("toolpath.tipDiameter", { unit: toolUnit() }),
    () => state.tipDiameter,
    (v) => {
      state.tipDiameter = v;
      // The tip is bit geometry like the angle and the diameter beside it: the
      // halftone row pitch, the relief cut-time estimate and the tapered
      // ball-nose's own cut width are all computed from it. Without this the
      // readouts kept showing the previous bit's numbers after a tip edit —
      // which is exactly what the old `onUpdateVBitHint` name made easy to miss.
      events.emitCutGeometryChanged();
    },
    "len",
    { onFork: fork, onChange: () => events.emitCutGeometryChanged(), unit: () => toolUnit() },
  );
  withUnitLabel(tipRow, "toolpath.tipDiameter");
  const threadMillRow = (key: "tipFlat" | "neckDiameter" | "reach", help: string) => {
    const r = paramRow(
      doc,
      state,
      key,
      t(`toolpath.${key}`, { unit: toolUnit() }),
      () => state[key],
      (v) => {
        state[key] = v;
        events.emitCutGeometryChanged();
      },
      "len",
      { onFork: fork, onChange: () => events.emitCutGeometryChanged(), help, unit: () => toolUnit() },
    );
    withUnitLabel(r, `toolpath.${key}`);
    return { ...r, key };
  };
  const threadMillRows = [
    threadMillRow("neckDiameter", CAM_TERMS.neckDiameter),
    threadMillRow("reach", CAM_TERMS.reach),
    threadMillRow("tipFlat", CAM_TERMS.tipFlat),
  ];
  /** Not `setValue`: that puts 0, "not given", through the row's smallest-allowed. */
  const showThreadMill = (from: Pick<ToolState, "tipFlat" | "neckDiameter" | "reach">): void => {
    for (const r of threadMillRows) {
      state[r.key] = from[r.key];
      delete state.paramExprs[r.key];
      r.syncView();
    }
  };
  const spindleRow = paramRow(
    doc,
    state,
    "spindleSpeed",
    t("toolpath.spindleSpeed"),
    () => state.spindleSpeed,
    (v) => {
      state.spindleSpeed = v;
    },
    undefined,
    { onFork: fork, help: CAM_TERMS.spindleSpeed },
  );
  const feedRow = paramRow(
    doc,
    state,
    "feedrate",
    t("toolpath.feedrate", { unit: toolUnit() }),
    () => state.feedrate,
    (v) => {
      state.feedrate = v;
    },
    "feed",
    { onFork: fork, help: CAM_TERMS.feedRate, unit: () => toolUnit() },
  );
  withUnitLabel(feedRow, "toolpath.feedrate");
  const plungeRow = paramRow(
    doc,
    state,
    "plungeRate",
    t("toolpath.plungerate", { unit: toolUnit() }),
    () => state.plungeRate,
    (v) => {
      state.plungeRate = v;
    },
    "feed",
    { onFork: fork, help: CAM_TERMS.plungeRate, unit: () => toolUnit() },
  );
  withUnitLabel(plungeRow, "toolpath.plungerate");
  const safeZRow = paramRow(
    doc,
    state,
    "safeZ",
    t("toolpath.safeZ", { unit: toolUnit() }),
    () => state.safeZ,
    (v) => {
      state.safeZ = v;
    },
    "len",
    { onFork: fork, help: CAM_TERMS.safeZ, unit: () => toolUnit() },
  );
  withUnitLabel(safeZRow, "toolpath.safeZ");

  toolContent.appendChild(toolNumRow.el);
  toolContent.appendChild(diamRow.el);
  toolContent.appendChild(vAngleRow.el);
  toolContent.appendChild(tipAngleRow.el);
  toolContent.appendChild(tipRow.el);
  for (const r of threadMillRows) toolContent.appendChild(r.el);
  toolContent.appendChild(spindleRow.el);
  toolContent.appendChild(feedRow.el);
  toolContent.appendChild(plungeRow.el);
  toolContent.appendChild(safeZRow.el);
  toolSec.appendChild(toolContent);

  const updateToolTypeVisibility = () => {
    const tt = state.toolType;
    vAngleRow.el.style.display = tt === "v-bit" || tt === "tapered-ball-nose" ? "" : "none";
    tipRow.el.style.display = tt === "tapered-ball-nose" ? "" : "none";
    tipAngleRow.el.style.display = tt === "drill" ? "" : "none";
    for (const r of threadMillRows) r.el.style.display = tt === "thread-mill" ? "" : "none";
  };

  /**
   * Load a library tool. `deliberate` = the person picked it; false = a gate
   * imposed it (V-Carve's V-bit), which must not become what a release hands
   * back, and does not seed the pass depth, which a release could not undo.
   */
  const applyToolDef = (picked: ToolDef, deliberate = true) => {
    // In the document so the file is self-contained and one tool can drive many
    // operations. Loaded by hand, the library's copy replaces the job's, for good
    // once the dialog is applied (`ToolReloads`); imposed by a gate, the job's copy stands (`adoptTool`).
    // Either way `t` is the job's copy, the one every toolpath on it posts: with
    // a material set it carries the published numbers, so the fields below show
    // what will be cut, not the library's numbers.
    const t = deliberate ? reloads.load(picked) : adoptTool(doc.tools, picked, doc.material);
    state.toolId = t.id;
    state.toolUnit = t.unit ?? doc.displayUnit;
    state.toolType = t.toolType;
    state.diameter = t.diameter;
    state.vAngle = t.vAngle ?? DEFAULTS.vAngle;
    state.tipAngle = t.tipAngle ?? DEFAULTS.tipAngle;
    state.tipDiameter = t.tipDiameter ?? DEFAULTS.tipDiameter;
    state.feedrate = t.feedrate;
    state.plungeRate = t.plungeRate;
    state.spindleSpeed = t.spindleSpeed;
    state.safeZ = t.safeZ;
    // The library tool's slot, where it has one. Seeded, not bound: the op owns
    // its T-number from here, so the row below stays editable and renumbering
    // this job never writes back to the library.
    // Imposed by a gate, the job's numbering decides (`toolNumberInJob`): a slot a
    // different cutter in this job already holds is a clash nobody chose.
    const slot = deliberate
      ? t.number
      : toolNumberInJob(
          {
            toolId: t.id,
            toolType: t.toolType,
            diameter: t.diameter,
            vAngle: state.vAngle,
            tipDiameter: state.tipDiameter,
            ...threadMillFields(t),
          },
          t.number,
          doc.operations,
          doc.tools,
          loadLibrary(),
        );
    if (typeof slot === "number") {
      state.toolNumber = slot;
      toolNumRow.setValue(slot);
    }
    toolTypeSelect.value = t.toolType;
    diamRow.setValue(t.diameter);
    vAngleRow.setValue(state.vAngle);
    tipAngleRow.setValue(state.tipAngle);
    tipRow.setValue(state.tipDiameter);
    showThreadMill(threadMillFields(t));
    spindleRow.setValue(t.spindleSpeed);
    feedRow.setValue(t.feedrate);
    plungeRow.setValue(t.plungeRate);
    safeZRow.setValue(t.safeZ);
    updateUnitIndicator();
    updateToolTypeVisibility();
    events.emitCutGeometryChanged();
    // Picking a library tool sets the select's value directly, which fires no
    // `change` — so the notification has to be sent by hand or sections gated on
    // the tool type miss the library route entirely.
    events.emitToolTypeChanged(state.toolType);
    refreshToolSummary();
    if (!deliberate) return;
    events.emitToolLoaded(t);
    // Picking from the library is as deliberate as picking a type, and it is the
    // one route that also sets an id worth handing back.
    chosenType = t.toolType;
    chosenToolId = t.id;
    forcedType = null;
    displaced = null;
  };

  /** Every field that says which cutter this is, to put one back whole. */
  type ToolSnapshot = Pick<
    ToolState,
    | "toolId"
    | "toolUnit"
    | "toolType"
    | "toolNumber"
    | "diameter"
    | "vAngle"
    | "tipDiameter"
    | "tipAngle"
    | "tipFlat"
    | "neckDiameter"
    | "reach"
    | "feedrate"
    | "plungeRate"
    | "spindleSpeed"
    | "safeZ"
  >;
  const snapshotTool = (): ToolSnapshot => ({
    toolId: state.toolId,
    toolUnit: state.toolUnit,
    toolType: state.toolType,
    toolNumber: state.toolNumber,
    diameter: state.diameter,
    vAngle: state.vAngle,
    tipDiameter: state.tipDiameter,
    tipAngle: state.tipAngle,
    tipFlat: state.tipFlat,
    neckDiameter: state.neckDiameter,
    reach: state.reach,
    feedrate: state.feedrate,
    plungeRate: state.plungeRate,
    spindleSpeed: state.spindleSpeed,
    safeZ: state.safeZ,
  });
  const restoreTool = (snap: ToolSnapshot): void => {
    Object.assign(state, snap);
    toolTypeSelect.value = snap.toolType;
    toolNumRow.setValue(snap.toolNumber);
    diamRow.setValue(snap.diameter);
    vAngleRow.setValue(snap.vAngle);
    tipAngleRow.setValue(snap.tipAngle);
    tipRow.setValue(snap.tipDiameter);
    showThreadMill(snap);
    spindleRow.setValue(snap.spindleSpeed);
    feedRow.setValue(snap.feedrate);
    plungeRow.setValue(snap.plungeRate);
    safeZRow.setValue(snap.safeZ);
    updateUnitIndicator();
    updateToolTypeVisibility();
    refreshToolSummary();
    events.emitCutGeometryChanged();
    events.emitToolTypeChanged(state.toolType);
  };

  updateToolTypeVisibility();
  updateUnitIndicator();
  // Last, not beside its definition: the summary quotes the diameter, feed and
  // tool number, and those rows are seeded above. Called earlier it would render
  // the state as it stood before `applyToolDef`/`updateUnitIndicator` had run.
  applyToolCollapse();
  toolTypeSelect.addEventListener("change", () => {
    if (!applyingForced) {
      // A deliberate pick. It becomes the tool a later release hands back, and
      // it cancels any outstanding force.
      chosenType = toolTypeSelect.value as ToolType;
      chosenToolId = undefined;
      forcedType = null;
    }
    fork();
    state.toolType = toolTypeSelect.value as ToolType;
    // A tapered ball-nose's tip is a BALL; leaving it 0 would make it a sharp
    // cone (i.e. a v-bit). Seed a real ball tip on first switch so the default is
    // never silently the wrong shape.
    if (state.toolType === "tapered-ball-nose" && !(state.tipDiameter > 0)) {
      state.tipDiameter = 1;
      tipRow.setValue(state.tipDiameter);
    }
    updateToolTypeVisibility();
    // The collapsed summary quotes the tool type; without this it kept saying
    // "End Mill" after V-Carve imposed a V-bit, until the section was opened and
    // closed. The saved toolpath was always right; the readout beside it was not.
    refreshToolSummary();
    events.emitCutGeometryChanged();
    events.emitToolTypeChanged(state.toolType);
  });

  /**
   * What the PERSON last chose, so a tool a gate imposed can be handed back.
   *
   * `applyingForced` is what separates the two: `onSetToolType` reaches the
   * select by dispatching a real `change`, which is the same event a user's pick
   * fires, so without a flag the forced value would immediately be recorded as
   * the user's choice and there would be nothing left to restore.
   */
  let chosenType: ToolType = state.toolType;
  let chosenToolId: string | undefined = state.toolId;
  let forcedType: ToolType | null = null;
  let applyingForced = false;
  /**
   * The whole tool a gate replaced with one from the library, and the id of the
   * tool it loaded. A library tool changes the diameter, the feeds and the
   * T-number, not just the type, so handing back the type alone would leave a
   * pocket cutting at a V-bit's numbers.
   */
  let displaced: ToolSnapshot | null = null;
  let forcedToolId: string | undefined;

  const setToolTypeProgrammatically = (t: ToolType): void => {
    applyingForced = true;
    toolTypeSelect.value = t;
    toolTypeSelect.dispatchEvent(new Event("change"));
    applyingForced = false;
  };

  events.onSetToolType((t: ToolType) => {
    if (toolTypeSelect.value === t) return;
    // Recorded BEFORE the dispatch, and only the first force in a run: a second
    // gate firing over the first must not overwrite the user's original tool
    // with the first gate's substitute.
    forcedType = t;
    // The user's own tool of that type, when the library has one: a V-bit
    // invented from the end mill's numbers kept the end mill's T-number, two
    // cutters on one number, which pre-flight then had to catch.
    // A thread mill always comes from somewhere: what the end mill leaves has no neck.
    const lib =
      firstToolOfType(libraryInJob(loadLibrary(), doc.tools, doc.material), t, doc.displayUnit) ??
      (t === "thread-mill" ? STARTER_THREAD_MILL : undefined);
    if (lib) {
      if (!displaced) displaced = snapshotTool();
      forcedToolId = lib.id;
      applyToolDef(lib, false);
      return;
    }
    // Start from the person's own tool, not from what another gate put in its place.
    if (displaced) {
      restoreTool(displaced);
      displaced = null;
      if (toolTypeSelect.value === t) return;
    }
    setToolTypeProgrammatically(t);
  });

  events.onReleaseToolType(() => {
    if (forcedType === null) return;
    // A library tool a gate loaded, still loaded as it was: put back the whole
    // tool it replaced. Anything else falls through to handing back the type.
    if (displaced && state.toolId === forcedToolId && toolTypeSelect.value === forcedType) {
      restoreTool(displaced);
      displaced = null;
      forcedType = null;
      return;
    }
    displaced = null;
    // Someone has changed it since; whatever is loaded now is theirs.
    if (toolTypeSelect.value !== forcedType || chosenType === forcedType) {
      forcedType = null;
      return;
    }
    setToolTypeProgrammatically(chosenType);
    // After the dispatch, because the change handler calls `fork()` and would
    // clear it again — the library link is half of what "put my tool back"
    // means, and restoring the type alone leaves an unlinked cutter wearing the
    // right name.
    state.toolId = chosenToolId;
    forcedType = null;
  });

  return toolSec;
}
