/**
 * Save My Setup and Load My Setup (File ▸ My Setup), over io/setupFile.ts.
 *
 * Loading REPLACES, so the dialog says what the file has against what is here
 * before anything is stored, ticks only what would change something, shows the
 * start and end G-code in full (it goes into every program), and keeps an Undo
 * on screen afterwards. Loaded on first use, like the other rarely opened dialogs.
 */

import { laserPostOptions } from "../cam/laserposts";
import { machinePreset } from "../cam/machinePresets";
import { isPluginPost, millControllers } from "../cam/postprocessors/controllers";
import { loadLibrary } from "../cam/toolLibrary";
import { StorageKeys } from "../core/storageKeys";
import { formatFeed, formatLength, type Unit } from "../core/units";
import { getResolvedLocale, t } from "../i18n";
import {
  applySetup,
  changedSettings,
  type ParsedSetup,
  parseSetup,
  SETUP_EXTENSION,
  SETUP_SECTIONS,
  type SetupKey,
  type SetupPlugin,
  type SetupSection,
  SetupFileError,
  sectionCounts,
  sectionState,
  serializeSetup,
} from "../io/setupFile";
import { showError } from "./errorNotice";
import { registerModal } from "./modal";
import { toast } from "./toast";

/** Section headings, in the words the app already uses for them. */
const SECTION_LABEL: Record<SetupSection, string> = {
  tools: "setupFile.tools",
  machine: "machineSettings.title",
  laser: "laserPresets.title",
  blocks: "setupFile.blocks",
  defaults: "setupFile.defaults",
};

type MachineKey = {
  [K in SetupKey]: (typeof import("../io/setupFile").SETUP_ITEMS)[K]["section"] extends "machine" ? K : never;
}[SetupKey];

/**
 * How each machine setting is named in the list of changes, and how its stored
 * value reads. Typed, so a setting added to the file cannot change unannounced.
 * `null` = named only: its value is a set of numbers, or G-code shown below.
 */
const MACHINE_LABEL: Record<MachineKey, [label: string, read: ((raw: string, unit: Unit) => string) | null]> = {
  postMill: ["setupFile.controllerMill", (v) => millControllers().find((c) => c.id === v)?.label ?? v],
  postLaser: ["setupFile.controllerLaser", (v) => laserPostOptions().find(([id]) => id === v)?.[1] ?? v],
  hasToolChanger: ["setupFile.toolChanger", onOff],
  pauseManualToolChange: ["setupFile.pauseToolChange", onOff],
  machineHasCoolant: ["setupFile.coolant", onOff],
  machinePreset: ["machineSettings.machinePreset", presetName],
  machineBed: ["setupFile.travel", (v, unit) => v.split("x").map((n) => size(Number(n), unit)).join(" × ")],
  machineMotion: ["setupFile.speeds", null],
  machineClampCeiling: ["setupFile.clampCeiling", (v, unit) => size(Number(v), unit)],
  machineDefaultOrigin: ["machineSettings.newZero", null],
  rotaryAxisWord: ["machineSettings.rotaryAxisWord", (v) => v],
  rotaryArcTolerance: ["machineSettings.arcTolerance", (v) => v],
  machineTufting: ["setupFile.tufting", null],
  ruidaHomingCorner: ["machineSettings.homingCorner", null],
  ruidaMagicByte: ["setupFile.ruidaByte", null],
  gcodeCustomStart: ["machineSettings.startGcode", null],
  gcodeCustomEnd: ["machineSettings.endGcode", null],
  gcodeEmbedThumbnails: ["setupFile.thumbnails", onOff],
  drawingCheck: ["machineSettings.drawingCheck", onOff],
  serialBaudRate: ["setupFile.baud", (v) => v],
  serialProbeThickness: ["setupFile.plate", (v, unit) => size(Number(v), unit)],
  serialProbeFeed: ["setupFile.probeFeed", (v, unit) => `${Number(formatFeed(Number(v), unit))} ${unit}/min`],
  serialProbeMaxDistance: ["setupFile.probeDistance", (v, unit) => size(Number(v), unit)],
};

/** A length without the trailing zeros a field would show: these are read, not edited. */
function size(mm: number, unit: Unit): string {
  return `${Number(formatLength(mm, unit))} ${unit}`;
}

function presetName(id: string): string {
  const p = machinePreset(id);
  return p ? `${p.make} ${p.model}` : id;
}

function onOff(v: string): string {
  return t(v === "1" ? "setupFile.on" : "setupFile.off");
}

// ---- save --------------------------------------------------------------------

/** Installed plugins, for the file to name. Started first: post plugins register as it starts. */
async function installedPlugins(): Promise<SetupPlugin[]> {
  const { pluginManager } = await import("../plugins");
  await pluginManager.start();
  return pluginManager.list().map((p) => ({ id: p.manifest.id, name: p.manifest.name }));
}

/** The day in the computer's own time zone, as it goes in the file name. */
function today(d: Date): string {
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** File ▸ My Setup ▸ Save My Setup. */
export async function saveSetup(): Promise<void> {
  const now = new Date();
  const name = `RapidCAM setup ${today(now)}${SETUP_EXTENSION}`;
  try {
    const text = serializeSetup({ app: __APP_VERSION__, savedAt: now, plugins: await installedPlugins() });
    if ("showSaveFilePicker" in window) {
      const handle: FileSystemFileHandle = await (window as any).showSaveFilePicker({
        suggestedName: name,
        types: [{ description: t("setupFile.pickerDescription"), accept: { "application/json": [SETUP_EXTENSION] } }],
      });
      const out = await handle.createWritable();
      await out.write(text);
      await out.close();
    } else {
      const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      URL.revokeObjectURL(url);
    }
  } catch (e) {
    if ((e as Error).name === "AbortError") return;
    showError(t("setupFile.saveFailed", { error: (e as Error).message }));
    return;
  }
  toast(t("setupFile.saved"), 7000);
}

// ---- load --------------------------------------------------------------------

export interface LoadSetupOptions {
  unit: Unit;
  /** The stored settings changed (loaded, or undone): redraw what shows them. */
  onChanged: () => void;
}

/** File ▸ My Setup ▸ Load My Setup: pick a file, then the dialog. */
export function pickSetup(opts: LoadSetupOptions): void {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = SETUP_EXTENSION;
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (file) void loadSetupFile(file, opts);
  });
  input.click();
}

/** A setup file that was picked or dropped on the window. */
export async function loadSetupFile(file: File, opts: LoadSetupOptions): Promise<void> {
  let setup: ParsedSetup;
  let here: SetupPlugin[];
  try {
    here = await installedPlugins();
    setup = parseSetup(await file.text());
    // A copy whose tool library nobody has opened still has the built-in tools: count them.
    loadLibrary();
  } catch (e) {
    const reason = e instanceof SetupFileError ? e.reason : "notSetup";
    showError(t(`setupFile.${reason}`, { name: file.name }));
    return;
  }
  openDialog(setup, file.name, here, opts);
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text) e.textContent = text;
  return e;
}

/** A list for one line: the first five. */
function names(list: string[]): string {
  return list.length > 5 ? `${list.slice(0, 5).join(", ")}, …` : list.join(", ");
}

function openDialog(setup: ParsedSetup, fileName: string, here: SetupPlugin[], opts: LoadSetupOptions): void {
  const backdrop = el("div", "tp-backdrop");
  const dialog = el("div", "tp-dialog setup-file-dialog");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-label", t("setupFile.title"));
  backdrop.appendChild(dialog);
  const header = el("div", "tp-dialog-header");
  header.appendChild(el("h3", "", t("setupFile.title")));
  const body = el("div", "tp-dialog-body");
  const footer = el("div", "tp-dialog-footer");
  dialog.append(header, body, footer);

  const close = (): void => {
    unregister();
    backdrop.remove();
  };
  const unregister = registerModal(backdrop, close);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });

  const when = setup.savedAt
    ? new Intl.DateTimeFormat(getResolvedLocale(), { dateStyle: "medium" }).format(setup.savedAt)
    : null;
  body.append(
    el("p", "setup-file-text", when ? t("setupFile.from", { name: fileName, date: when }) : fileName),
    el("p", "setup-file-text", t("setupFile.intro")),
  );

  const boxes = new Map<SetupSection, HTMLInputElement>();
  for (const section of SETUP_SECTIONS) {
    const state = sectionState(setup, section);
    const row = el("label", "machine-setup-option setup-file-section");
    const box = el("input");
    box.type = "checkbox";
    box.name = section;
    box.checked = state === "changes";
    box.disabled = state !== "changes";
    boxes.set(section, box);
    const text = el("span", "machine-setup-option-text");
    text.appendChild(el("span", "machine-setup-option-label", t(SECTION_LABEL[section])));
    for (const line of sectionLines(setup, section, state, opts.unit)) {
      text.appendChild(el("span", "machine-setup-option-hint", line));
    }
    row.append(box, text);
    body.appendChild(row);
  }

  // This text can hold any move, and it runs in every program from here on, so it is
  // on screen before it can be loaded.
  const changed = changedSettings(setup, "machine");
  for (const key of ["gcodeCustomStart", "gcodeCustomEnd"] as const) {
    const code = setup.values.get(key);
    if (!code || !changed.includes(key)) continue;
    body.append(el("p", "setup-file-text", `${t(MACHINE_LABEL[key][0])}: ${t("setupFile.checkCode")}`));
    body.append(el("pre", "setup-file-code", code));
  }

  if (setup.missingPost) body.append(el("p", "setup-file-warn", t("setupFile.missingPost")));
  const missing = setup.plugins.filter((p) => !here.some((h) => h.id === p.id)).map((p) => p.name);
  if (missing.length > 0) body.append(el("p", "setup-file-warn", t("setupFile.missingPlugins", { names: names(missing) })));
  body.append(el("p", "setup-file-note", t("setupFile.notIncluded")));

  const cancel = el("button", "btn", t("common.cancel"));
  cancel.addEventListener("click", close);
  const load = el("button", "btn tp-apply-btn", t("setupFile.load"));
  const ticked = (): Set<SetupSection> => new Set([...boxes].filter(([, b]) => b.checked).map(([s]) => s));
  const refresh = (): void => {
    load.disabled = ticked().size === 0;
  };
  for (const b of boxes.values()) b.addEventListener("change", refresh);
  refresh();
  load.addEventListener("click", () => {
    let undo: () => void;
    try {
      undo = applySetup(setup, ticked());
    } catch {
      close();
      showError(t("setupFile.storeFailed"));
      return;
    }
    opts.onChanged();
    showLoaded(undo);
  });
  footer.append(cancel, load);
  document.body.appendChild(backdrop);
  (load.disabled ? cancel : load).focus();

  /** The same dialog, after: what happened, and the way back. */
  function showLoaded(undo: () => void): void {
    body.replaceChildren(
      el("p", "setup-file-text", t("setupFile.loaded")),
      el("p", "setup-file-note", t("setupFile.loadedNote")),
    );
    const undoBtn = el("button", "btn", t("common.undo"));
    undoBtn.addEventListener("click", () => {
      close();
      try {
        undo();
      } catch {
        showError(t("setupFile.storeFailed"));
        return;
      }
      opts.onChanged();
      toast(t("setupFile.undone"));
    });
    const done = el("button", "btn tp-apply-btn", t("common.close"));
    done.addEventListener("click", close);
    footer.replaceChildren(undoBtn, done);
    done.focus();
  }
}

/** The lines under a section's name: what the file has against what is here. */
function sectionLines(
  setup: ParsedSetup,
  section: SetupSection,
  state: ReturnType<typeof sectionState>,
  unit: Unit,
): string[] {
  const lines: string[] = [];
  if (state === "empty") lines.push(t("setupFile.empty"));
  else if (state === "same") lines.push(t("setupFile.same"));
  else {
    const counts = sectionCounts(setup, section);
    if (counts) lines.push(t("setupFile.counts", { file: String(counts.file), here: String(counts.here) }));
    if (section === "machine") {
      for (const key of changedSettings(setup, "machine") as MachineKey[]) {
        const [label, read] = MACHINE_LABEL[key];
        const name = t(label);
        if (!read) {
          lines.push(name);
          continue;
        }
        const show = (raw: string | null | undefined): string => (raw ? read(raw, unit) : t("setupFile.notSet"));
        const from = localStorage.getItem(StorageKeys[key]);
        const to =
          key === "postMill" && setup.missingPost && isPluginPost(setup.missingPost)
            ? t("setupFile.notSet")
            : show(setup.values.get(key));
        lines.push(`${name}: ${show(from)} → ${to}`);
      }
    }
  }
  const dropped = setup.dropped[section];
  if (dropped.length > 0) lines.push(t("setupFile.dropped", { names: names(dropped) }));
  if (section === "machine") {
    const refused = setup.refused.filter((k): k is MachineKey => k in MACHINE_LABEL);
    if (refused.length > 0) {
      lines.push(t("setupFile.refused", { names: names(refused.map((k) => t(MACHINE_LABEL[k][0]))) }));
    }
  }
  return lines;
}
