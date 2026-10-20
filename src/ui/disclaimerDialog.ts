/**
 * The safety notice and disclaimer, in two forms over one text.
 *
 * - {@link showDisclaimerGate} is shown before anything else on the first launch and
 *   again whenever the text changes. Nothing behind it can be reached until the box
 *   is ticked and Agree is pressed. It has no close button, does not close on Escape
 *   or a click outside, and survives a document swap, so no other path can clear it
 *   without agreement.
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

/**
 * The first-launch gate. Resolves once the person has ticked the box and pressed
 * Agree; until then the promise is pending and nothing else in the app may run.
 * Resolves at once, without drawing anything, when the current text is already agreed.
 */
export function showDisclaimerGate(): Promise<void> {
  if (disclaimerAccepted()) return Promise.resolve();

  return new Promise<void>((resolve) => {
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
    const note = make(labels, "p", "disclaimer-note", "disclaimer.gateNote");

    box.addEventListener("change", () => {
      agree.disabled = !box.checked;
    });

    let unhookLocale: () => void = () => {};
    let unregister: () => void = () => {};
    const finish = () => {
      unhookLocale();
      unregister();
      backdrop.remove();
      resolve();
    };
    agree.addEventListener("click", () => {
      if (!box.checked) return;
      recordDisclaimerAccepted();
      finish();
    });

    footer.append(boxRow, agree, note);
    panel.append(title, notice, footer);
    backdrop.appendChild(panel);

    // Not escapable, and the close callback is empty: nothing may dismiss the gate
    // except agreeing to it. keepOnDocumentSwap keeps closeAllModals from removing it.
    unregister = registerModal(backdrop, () => {}, {
      escapable: false,
      keepOnDocumentSwap: true,
    });
    unhookLocale = onLocaleChange(() => relabel(labels));
    document.body.appendChild(backdrop);
  });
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
