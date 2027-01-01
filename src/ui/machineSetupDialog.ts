/**
 * The one question the first export asks: which controller runs this machine, and,
 * for a mill, whether it changes its own cutters.
 *
 * Asked at the first export rather than on arrival, like the safety notice it follows
 * (ui/disclaimerDialog.ts): a question on launch turned people away before they had
 * drawn anything, and nothing before an export can reach a machine. Easel asks at its
 * first Carve for the same reason.
 *
 * It exists because the controller used to be a silent default. Nothing asked for it,
 * the export screen never named it, and a program written for the wrong one stops a
 * machine partway through a job.
 *
 * Answered once per head (mill, laser) and never again on this computer: the answer is
 * simply the controller being stored ({@link isPostAssumed}). Machine Settings and the
 * export screen change it later.
 */
import { laserPostOptions } from "../cam/laserposts";
import { patternsOutOfDate } from "../cam/patternPlan";
import { isPluginPost, millControllers } from "../cam/postprocessors/controllers";
import type { CAMOperation } from "../cam/types";
import {
  getHasToolChanger,
  getPostFor,
  isPostAssumed,
  isToolChangerAssumed,
  setHasToolChanger,
  setPostFor,
} from "../core/prefs";
import { t } from "../i18n";
import type { CADDocument } from "../model/document";
import { requireSafetyAgreement } from "./disclaimerDialog";
import { showError } from "./errorNotice";
import { registerModal } from "./modal";

/** Which stored controller a document's program is written with; null for a tufting gun, which has none. */
export function controllerHead(doc: CADDocument): "mill" | "laser" | null {
  if (doc.isTufting) return null;
  return doc.isLaser ? "laser" : "mill";
}

/** True when the next export of `doc` would ask {@link requireMachineSetup}'s question. */
export function machineSetupNeeded(doc: CADDocument): boolean {
  const head = controllerHead(doc);
  return head !== null && isPostAssumed(head);
}

/**
 * Both first-export gates, in order: the safety notice, then the machine question.
 * Every path a program leaves the app by calls this, so neither can be skipped by
 * taking a different button. For the same reason a pattern that cannot be cut as it is
 * set is reported here: the program builder refuses it, and nothing shows its error.
 */
export async function requireExportGates(
  doc: CADDocument,
  ops: readonly CAMOperation[] = doc.operations,
): Promise<boolean> {
  if (patternsOutOfDate(ops, doc)) {
    showError(t("patterns.outOfDate"));
    return false;
  }
  if (!(await requireSafetyAgreement())) return false;
  return requireMachineSetup(doc);
}

let pending: Promise<boolean> | null = null;

/** The hint under each mill controller: the machines it is, in the words their owners use. */
const MILL_HINT_KEYS: Record<string, string> = {
  grbl: "machineSetup.hintGrbl",
  linuxcnc: "machineSetup.hintLinuxcnc",
  smoothie: "machineSetup.hintSmoothie",
};

/**
 * Resolve true once this computer has said which controller runs `doc`'s kind of
 * machine, asking if it never has; false if the person backs out, which stops the
 * export as Cancel does anywhere else.
 */
export function requireMachineSetup(doc: CADDocument): Promise<boolean> {
  const head = controllerHead(doc);
  if (head === null || !isPostAssumed(head)) return Promise.resolve(true);
  if (pending) return pending;

  pending = new Promise<boolean>((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "tp-backdrop";

    const dialog = document.createElement("div");
    dialog.className = "tp-dialog machine-setup-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.addEventListener("click", (e) => e.stopPropagation());
    backdrop.appendChild(dialog);

    const hdr = document.createElement("div");
    hdr.className = "tp-dialog-header";
    const h = document.createElement("h3");
    h.textContent = t("machineSetup.title");
    hdr.appendChild(h);
    dialog.appendChild(hdr);

    const body = document.createElement("div");
    body.className = "tp-dialog-body";
    dialog.appendChild(body);

    const intro = document.createElement("p");
    intro.className = "machine-setup-intro";
    intro.textContent = t("machineSetup.intro");
    body.appendChild(intro);

    // The controller. Preselected to what the app would use anyway, which for a mill
    // is GRBL: the dialect every controller here can run, so Continue without a
    // second look is the safe answer, not a guess.
    const options: { id: string; label: string; hint?: string }[] =
      head === "mill"
        ? millControllers((name) => t("machineSetup.pluginPost", { name })).map((c) => ({
            id: c.id,
            label: c.label,
            hint: isPluginPost(c.id) ? t("machineSetup.hintPlugin") : t(MILL_HINT_KEYS[c.id]),
          }))
        : laserPostOptions().map(([id, label]) => ({ id, label }));
    const current = getPostFor(head);
    const controllerGroup = group(t("machineSetup.controller"));
    const controllerRadios: HTMLInputElement[] = [];
    for (const o of options) {
      const { row, radio } = option("machine-setup-controller", o.id, o.label, o.hint);
      radio.checked = o.id === current;
      controllerRadios.push(radio);
      controllerGroup.appendChild(row);
    }
    body.appendChild(controllerGroup);

    // The tool changer, for a mill. NOT preselected until it has been answered: the
    // two wrong answers are not the same size (a machine with a changer, posted
    // without one, cuts the next toolpath with the old cutter), so this one is the
    // person's to give. See isToolChangerAssumed in core/prefs.ts.
    const changerRadios: HTMLInputElement[] = [];
    if (head === "mill") {
      const changerGroup = group(t("machineSetup.toolChanger"));
      const known = !isToolChangerAssumed();
      const has = getHasToolChanger();
      for (const [value, key] of [
        ["no", "machineSetup.toolChangerNo"],
        ["yes", "machineSetup.toolChangerYes"],
      ] as const) {
        const { row, radio } = option("machine-setup-changer", value, t(key));
        radio.checked = known && has === (value === "yes");
        changerRadios.push(radio);
        changerGroup.appendChild(row);
      }
      body.appendChild(changerGroup);
    }

    const ftr = document.createElement("div");
    ftr.className = "tp-dialog-footer";
    const cancelBtn = document.createElement("button");
    cancelBtn.className = "btn";
    cancelBtn.textContent = t("common.cancel");
    const okBtn = document.createElement("button");
    okBtn.className = "btn tp-apply-btn";
    okBtn.textContent = t("machineSetup.continue");
    ftr.append(cancelBtn, okBtn);
    dialog.appendChild(ftr);

    const chosen = (radios: HTMLInputElement[]): string | null =>
      radios.find((r) => r.checked)?.value ?? null;
    const refresh = (): void => {
      okBtn.disabled =
        chosen(controllerRadios) === null || (head === "mill" && chosen(changerRadios) === null);
    };
    for (const r of [...controllerRadios, ...changerRadios]) r.addEventListener("change", refresh);
    refresh();

    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      dispose();
      backdrop.remove();
      pending = null;
      resolve(ok);
    };
    const dispose = registerModal(backdrop, () => finish(false));
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) finish(false);
    });
    cancelBtn.addEventListener("click", () => finish(false));
    okBtn.addEventListener("click", () => {
      const id = chosen(controllerRadios);
      if (id === null) return;
      if (head === "mill") {
        const changer = chosen(changerRadios);
        if (changer === null) return;
        setHasToolChanger(changer === "yes");
      }
      // Last, because storing the controller is what records the question answered.
      setPostFor(head, id);
      finish(true);
    });

    document.body.appendChild(backdrop);
    (okBtn.disabled ? (controllerRadios.find((r) => r.checked) ?? cancelBtn) : okBtn).focus();
  });
  return pending;
}

function group(legend: string): HTMLFieldSetElement {
  const fs = document.createElement("fieldset");
  fs.className = "machine-setup-group";
  const lg = document.createElement("legend");
  lg.textContent = legend;
  fs.appendChild(lg);
  return fs;
}

function option(
  name: string,
  value: string,
  label: string,
  hint?: string,
): { row: HTMLLabelElement; radio: HTMLInputElement } {
  const row = document.createElement("label");
  row.className = "machine-setup-option";
  const radio = document.createElement("input");
  radio.type = "radio";
  radio.name = name;
  radio.value = value;
  const text = document.createElement("span");
  text.className = "machine-setup-option-text";
  const main = document.createElement("span");
  main.className = "machine-setup-option-label";
  main.textContent = label;
  text.appendChild(main);
  if (hint) {
    const sub = document.createElement("span");
    sub.className = "machine-setup-option-hint";
    sub.textContent = hint;
    text.appendChild(sub);
  }
  row.append(radio, text);
  return { row, radio };
}
