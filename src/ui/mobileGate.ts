/**
 * What a phone (or any too-small screen) sees instead of the editor.
 *
 * About one visitor in four arrives on a phone, usually from a link someone
 * posted, and this used to be a dead end: a card saying "open it on a desktop",
 * in English whatever the language, with nothing to do about it. The editor
 * really does need a keyboard, a mouse and room, so it still stands aside — but
 * the visitor leaves with something: the link to open on the computer (the
 * phone's own share sheet, so it can go to themselves by mail or message), a
 * look at what people have made on rcamhub, and the way in anyway for a tablet
 * with a keyboard.
 */

import { t } from "../i18n";
import { copyToClipboard } from "./clipboard";

/** Where "browse designs" goes. The hub's gallery works fine on a phone. */
export const GALLERY_URL = "https://rcamhub.com/gallery";

export interface ScreenFacts {
  innerWidth: number;
  innerHeight: number;
  maxTouchPoints: number;
  /** `(pointer: fine)` — a mouse or trackpad is the primary pointer. */
  finePointer: boolean;
}

/** True when the editor should step aside: a small window, or touch with no mouse. */
export function needsDesktopGate(s: ScreenFacts): boolean {
  const small = s.innerWidth < 1024 || s.innerHeight < 600;
  const touchOnly = s.maxTouchPoints > 1 && !s.finePointer;
  return small || touchOnly;
}

export function currentScreenFacts(): ScreenFacts {
  return {
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    maxTouchPoints: navigator.maxTouchPoints,
    finePointer: window.matchMedia("(pointer: fine)").matches,
  };
}

/**
 * Put the gate on screen. `onContinue` runs after the overlay is removed, when
 * the visitor insists on the editor.
 */
export function showMobileGate(onContinue: () => void, screen?: ScreenFacts): HTMLElement {
  const overlay = document.createElement("div");
  overlay.className = "mobile-warning";
  overlay.innerHTML = `
    <div class="mobile-warning-card">
      <img src="/rapidcam-logo.svg" alt="" class="mobile-warning-logo" />
      <h1 class="mobile-warning-title">RapidCAM</h1>
      <p class="mobile-warning-lead"></p>
      <p class="mobile-warning-body"></p>
      <button type="button" class="mobile-warning-primary"></button>
      <a class="mobile-warning-link" target="_blank" rel="noopener" href="${GALLERY_URL}"></a>
      <button type="button" class="mobile-warning-continue"></button>
    </div>
  `;
  const q = <T extends HTMLElement>(sel: string) => overlay.querySelector(sel) as T;
  q(".mobile-warning-lead").textContent = t("mobileGate.lead");
  // A mouse on a narrow window is a computer, so it gets its width and the fix,
  // not "open it on your computer". A phone keeps the original copy.
  const narrowDesktop = !!screen && screen.finePointer && screen.maxTouchPoints <= 1;
  q(".mobile-warning-body").textContent = narrowDesktop
    ? t("mobileGate.narrowBody", { width: screen.innerWidth })
    : t("mobileGate.body");
  q(".mobile-warning-link").textContent = t("mobileGate.browse");
  q(".mobile-warning-continue").textContent = t("mobileGate.continue");

  const primary = q<HTMLButtonElement>(".mobile-warning-primary");
  primary.textContent = t("mobileGate.send");
  primary.addEventListener("click", () => {
    void sendLink(primary);
  });

  q(".mobile-warning-continue").addEventListener("click", () => {
    overlay.remove();
    onContinue();
  });
  document.body.appendChild(overlay);
  return overlay;
}

/**
 * Hand the current address to the phone's share sheet, or copy it where there is
 * none (desktop browsers with a narrow window, most of Firefox). The address
 * includes any `#` fragment, so a shared design link arrives as the design.
 */
async function sendLink(button: HTMLButtonElement): Promise<void> {
  const url = location.href;
  if (typeof navigator.share === "function") {
    try {
      await navigator.share({ title: "RapidCAM", text: t("mobileGate.shareText"), url });
      return;
    } catch (e) {
      // Dismissing the sheet is a choice, not a failure; anything else falls
      // through to copying, which always has something to show.
      if ((e as Error).name === "AbortError") return;
    }
  }
  copyToClipboard(url);
  button.textContent = t("mobileGate.copied");
}
