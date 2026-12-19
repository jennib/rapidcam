/**
 * Running a plugin's selection command from a menu (plugin API 4): the
 * one-time consent, the parameters dialog, the run, and what the user is told.
 *
 * The consent is asked the first time each command runs, and again after the
 * plugin updates (the user's decision, 2026-12-19): installing already said the
 * plugin's commands read the selection, and this says it again at the moment it
 * is about to happen, once. Every run after that is the user's own click, and
 * Undo takes the whole run back.
 */

import { formatLength, parseLength } from "../core/units";
import { StorageKeys } from "../core/storageKeys";
import { t } from "../i18n";
import type { CADDocument, DocSnapshot } from "../model/document";
import type { CommandParam } from "../plugins/definition";
import {
  type CommandRunOutcome,
  commandTargets,
  type PluginCommand,
  paramValues,
  runSelectionCommand,
} from "../plugins/selectionCommands";
import { confirmDialog, registerModal } from "./modal";
import { toast } from "./toast";

type Stored<T> = Record<string, T>;

function readStored<T>(key: string): Stored<T> {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Stored<T>) : {};
  } catch {
    return {};
  }
}

function writeStored<T>(key: string, v: Stored<T>): void {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    // Storage full or blocked: the consent is asked again next time, which is the safe side.
  }
}

/** Whether the user has agreed to this command, at this plugin version. */
export function hasCommandConsent(cmd: Pick<PluginCommand, "id" | "version">): boolean {
  return readStored<string>(StorageKeys.pluginCommandConsent)[cmd.id] === cmd.version;
}

function rememberConsent(cmd: Pick<PluginCommand, "id" | "version">): void {
  const all = readStored<string>(StorageKeys.pluginCommandConsent);
  all[cmd.id] = cmd.version;
  writeStored(StorageKeys.pluginCommandConsent, all);
}

/** The values this command last ran with. */
function lastValues(cmd: PluginCommand): Record<string, number> {
  const v = readStored<Record<string, number>>(StorageKeys.pluginCommandParams)[cmd.id];
  return v && typeof v === "object" ? v : {};
}

function rememberValues(cmd: PluginCommand, values: Record<string, number>): void {
  const all = readStored<Record<string, number>>(StorageKeys.pluginCommandParams);
  all[cmd.id] = values;
  writeStored(StorageKeys.pluginCommandParams, all);
}

/** One field's value as the user typed it, in mm for a length; null when it is not a number. */
function parseParam(p: CommandParam, text: string, unit: "mm" | "in"): number | null {
  if (p.unit === "len") return parseLength(text, unit);
  const n = Number(text.trim().replace(",", "."));
  return text.trim() !== "" && Number.isFinite(n) ? n : null;
}

/** Ask for a command's parameters. Resolves the values (mm for lengths), or null on Cancel. */
export function askCommandParams(cmd: PluginCommand, unit: "mm" | "in"): Promise<Record<string, number> | null> {
  const start = paramValues(cmd.params, lastValues(cmd));
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "tp-backdrop";
    const dialog = document.createElement("div");
    dialog.className = "tp-dialog tp-plugin-command";
    dialog.style.width = "380px";
    dialog.addEventListener("click", (e) => e.stopPropagation());
    backdrop.appendChild(dialog);

    const hdr = document.createElement("div");
    hdr.className = "tp-dialog-header";
    const h = document.createElement("h3");
    // The plugin's own words: not looked up in our dictionaries.
    h.textContent = cmd.name;
    hdr.appendChild(h);
    dialog.appendChild(hdr);

    const body = document.createElement("div");
    body.className = "tp-dialog-body";
    const desc = document.createElement("div");
    desc.textContent = `${cmd.description} — ${t("plugins.commandFrom", { plugin: cmd.pluginName })}`;
    desc.style.cssText = "font-size:12px;color:var(--text-dim);margin-bottom:10px;";
    body.appendChild(desc);
    const inputs = new Map<CommandParam, HTMLInputElement>();
    for (const p of cmd.params) {
      const lab = document.createElement("label");
      lab.style.cssText = "display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text);margin-bottom:6px;";
      const span = document.createElement("span");
      span.textContent = p.unit === "len" ? `${p.label} (${unit})` : p.label;
      span.style.cssText = "flex:1;";
      const input = document.createElement("input");
      input.type = "text";
      input.inputMode = "decimal";
      input.className = "tp-input";
      input.dataset.param = p.name;
      input.value = p.unit === "len" ? formatLength(start[p.name], unit) : String(start[p.name]);
      input.style.cssText =
        "width:110px;background:var(--panel);border:1px solid var(--border);border-radius:4px;color:var(--text);font-size:13px;padding:5px 7px;";
      lab.append(span, input);
      body.appendChild(lab);
      inputs.set(p, input);
    }
    const error = document.createElement("div");
    error.className = "tp-plugin-command-error";
    error.style.cssText = "font-size:12px;color:var(--danger, #ef4444);min-height:16px;";
    body.appendChild(error);
    dialog.appendChild(body);

    const ftr = document.createElement("div");
    ftr.className = "tp-dialog-footer";
    const cancelBtn = document.createElement("button");
    cancelBtn.className = "btn";
    cancelBtn.textContent = t("common.cancel");
    const okBtn = document.createElement("button");
    okBtn.className = "btn tp-apply-btn";
    okBtn.textContent = t("plugins.commandRun");
    ftr.append(cancelBtn, okBtn);
    dialog.appendChild(ftr);

    let settled = false;
    const finish = (v: Record<string, number> | null): void => {
      if (settled) return;
      settled = true;
      dispose();
      backdrop.remove();
      resolve(v);
    };
    const dispose = registerModal(backdrop, () => finish(null));
    const submit = (): void => {
      const given: Record<string, number> = {};
      for (const [p, input] of inputs) {
        const v = parseParam(p, input.value, unit);
        if (v === null) {
          error.textContent = t("plugins.commandBadValue", { label: p.label });
          input.focus();
          return;
        }
        given[p.name] = v;
      }
      // Clamped to the plugin's own min..max, whole where it asked for whole numbers.
      const values = paramValues(cmd.params, given);
      rememberValues(cmd, values);
      finish(values);
    };
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) finish(null);
    });
    cancelBtn.addEventListener("click", () => finish(null));
    okBtn.addEventListener("click", submit);
    dialog.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submit();
      }
      if (e.key !== "Escape") e.stopPropagation();
    });
    document.body.appendChild(backdrop);
    const first = inputs.values().next().value;
    if (first) {
      first.focus();
      first.select();
    } else {
      okBtn.focus();
    }
  });
}

/** What the toast says a run did. */
export function describeOutcome(cmd: PluginCommand, r: CommandRunOutcome): string {
  if (!r.ok) return t("plugins.commandFailed", { name: cmd.name, message: r.message });
  const o = r.outcome;
  const parts: string[] = [];
  if (o.added) parts.push(t("plugins.commandAdded", { n: o.added }));
  if (o.changed) parts.push(t("plugins.commandChanged", { n: o.changed }));
  if (o.replaced) parts.push(t("plugins.commandReplaced", { n: o.replaced }));
  if (o.removed) parts.push(t("plugins.commandRemoved", { n: o.removed }));
  const parametric = o.constraintsRemoved + o.dimensionsRemoved + o.bindingsRemoved;
  if (parametric) parts.push(t("plugins.commandParametricRemoved", { n: parametric }));
  let msg = parts.length
    ? t("plugins.commandDone", { name: cmd.name, summary: parts.join(", ") })
    : t("plugins.commandNoChange", { name: cmd.name });
  if (r.skipped) msg += ` ${t("plugins.commandSkipped", { n: r.skipped })}`;
  return msg;
}

export interface CommandFlowHost {
  doc: CADDocument;
  pushHistory(before: DocSnapshot): void;
  solve(): void;
}

/** From a menu click to a changed design: consent, parameters, the run, the toast. */
export async function runPluginCommandFromMenu(cmd: PluginCommand, host: CommandFlowHost): Promise<void> {
  const count = commandTargets(host.doc, cmd);
  if (count === 0) {
    toast(t("plugins.commandNothing"));
    return;
  }
  if (!hasCommandConsent(cmd)) {
    const ok = await confirmDialog({
      title: t("plugins.consentTitle"),
      message: t("plugins.consentBody", { command: cmd.name, plugin: cmd.pluginName, count }),
      confirmLabel: t("plugins.consentRun"),
    });
    if (!ok) return;
    rememberConsent(cmd);
  }
  let values: Record<string, number> = {};
  if (cmd.params.length > 0) {
    const v = await askCommandParams(cmd, host.doc.displayUnit);
    if (!v) return;
    values = v;
  }
  const r = await runSelectionCommand(host.doc, cmd, values, host);
  toast(describeOutcome(cmd, r), r.ok ? 3500 : 6000);
}
