/**
 * The safety notice and disclaimer, in two forms over one text.
 *
 * - {@link requireSafetyAgreement} asks for agreement the first time a program would
 *   leave RapidCAM (export, send to a sender, the machine-control window, tiles, the
 *   desktop app's post_gcode), and again whenever the text changes. Opening the app,
 *   drawing and previewing never ask: a notice on arrival turned people away before
 *   they had seen anything, and nothing before export can reach a machine.
 * - {@link showDisclaimerDialog} is Help → Safety & Disclaimer: the same text, read
 *   only, dismissable at any time.
 */
import { onLocaleChange, t } from "../i18n";
import { disclaimerAccepted, recordDisclaimerAccepted } from "../core/disclaimer";
import { registerModal } from "./modal";

/** An element whose text is a translation key, so it can be re-labelled on a language change. */
type Labelled = [HTMLElement, string];

function make(
  labels: Labelled[],
  tag: string,
  className: string,
  key: string,
): HTMLElement {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = t(key);
  labels.push([el, key]);
  return el;
}

/** The notice itself: intro, then the sections. Shared by both forms. */
function buildNotice(labels: Labelled[]): HTMLElement {
  const body = document.createElement("div");
  body.className = "disclaimer-scroll";
  body.append(
    make(labels, "p", "disclaimer-text", "disclaimer.intro"),
    make(labels, "h3", "disclaimer-heading", "disclaimer.checkHeading"),
    make(labels, "p", "disclaimer-text", "disclaimer.checkBody"),
    make(labels, "h3", "disclaimer-heading", "disclaimer.safetyHeading"),
    make(labels, "p", "disclaimer-text", "disclaimer.safetyBody"),
    make(labels, "h3", "disclaimer-heading", "disclaimer.noWarrantyHeading"),
    make(labels, "p", "disclaimer-text", "disclaimer.noWarrantyBody"),
    make(labels, "h3", "disclaimer-heading", "disclaimer.liabilityHeading"),
    make(labels, "p", "disclaimer-text", "disclaimer.liabilityBody"),
    make(labels, "p", "disclaimer-text", "disclaimer.exceptionsBody"),
  );
  return body;
}

/** The agreement asked for right now, if any: a second request joins it instead of stacking. */
let pending: Promise<boolean> | null = null;

/**
 * Ask for the safety agreement before a program leaves RapidCAM or a machine is driven.
 * Resolves `true` at once, without drawing anything, when the current text is already
 * agreed to. Otherwise shows the notice: ticking the box and pressing Agree records the
 * agreement and resolves `true`; Cancel, Escape or a click outside resolves `false` and
 * records nothing, so the caller stops and the person can carry on drawing.
 *
 * Drawing, previewing and simulating never ask: nothing there can reach a machine.
 */
export function requireSafetyAgreement(): Promise<boolean> {
  if (disclaimerAccepted()) return Promise.resolve(true);
  if (pending) return pending;

  pending = new Promise<boolean>((resolve) => {
    const labels: Labelled[] = [];

    const backdrop = document.createElement("div");
    backdrop.className = "disclaimer-backdrop";

    const panel = document.createElement("div");
    panel.className = "disclaimer-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");

    const title = make(labels, "h2", "disclaimer-title", "disclaimer.gateTitle");
    const notice = buildNotice(labels);

    const footer = document.createElement("div");
    footer.className = "disclaimer-footer";

    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "disclaimer-check";
    const boxText = make(labels, "span", "", "disclaimer.agreeLabel");
    const boxRow = document.createElement("label");
    boxRow.className = "disclaimer-check-row";
    boxRow.append(box, boxText);

    const agree = make(
      labels,
      "button",
      "btn disclaimer-agree",
      "disclaimer.agreeButton",
    ) as HTMLButtonElement;
    agree.disabled = true;
    const cancel = make(labels, "button", "btn disclaimer-cancel", "common.cancel");
    const buttons = document.createElement("div");
    buttons.className = "disclaimer-buttons";
    buttons.append(agree, cancel);
    const note = make(labels, "p", "disclaimer-note", "disclaimer.gateNote");

    box.addEventListener("change", () => {
      agree.disabled = !box.checked;
    });

    let unhookLocale: () => void = () => {};
    let unregister: () => void = () => {};
    const finish = (agreed: boolean) => {
      unhookLocale();
      unregister();
      backdrop.remove();
      pending = null;
      resolve(agreed);
    };
    agree.addEventListener("click", () => {
      if (!box.checked) return;
      recordDisclaimerAccepted();
      finish(true);
    });
    cancel.addEventListener("click", () => finish(false));
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) finish(false);
    });

    footer.append(boxRow, buttons, note);
    panel.append(title, notice, footer);
    backdrop.appendChild(panel);

    // Escape and a document swap cancel it like the Cancel button: declining only stops
    // the export that asked, so there is nothing to protect by holding the person here.
    unregister = registerModal(backdrop, () => finish(false));
    unhookLocale = onLocaleChange(() => relabel(labels));
    document.body.appendChild(backdrop);
    agree.focus();
  });
  return pending;
}

/** Help → Safety & Disclaimer: the same text, read only, dismissable. */
export function showDisclaimerDialog(): void {
  const labels: Labelled[] = [];

  const backdrop = document.createElement("div");
  backdrop.className = "disclaimer-backdrop";

  const panel = document.createElement("div");
  panel.className = "disclaimer-panel";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");

  const closeBtn = document.createElement("button");
  closeBtn.className = "about-close";
  closeBtn.textContent = "✕";
  closeBtn.setAttribute("aria-label", t("common.close"));

  const title = make(labels, "h2", "disclaimer-title", "disclaimer.title");
  const notice = buildNotice(labels);

  let unhookLocale: () => void = () => {};
  let unregister: () => void = () => {};
  const close = () => {
    unhookLocale();
    unregister();
    backdrop.remove();
  };
  closeBtn.addEventListener("click", () => close());
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });

  panel.append(closeBtn, title, notice);
  backdrop.appendChild(panel);
  unregister = registerModal(backdrop, close);
  unhookLocale = onLocaleChange(() => relabel(labels));
  document.body.appendChild(backdrop);
}

function relabel(labels: Labelled[]): void {
  for (const [el, key] of labels) el.textContent = t(key);
}
