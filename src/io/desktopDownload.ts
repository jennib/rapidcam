/**
 * Pointing web users at the desktop app — from the few places it is the answer.
 *
 * Where it appears, and why there: a quiet button in the top bar
 * (ui/desktopAppButton.ts), the Help menu and the About dialog (where
 * Figma, Slack, Discord and Notion's web apps put "Get the desktop app"),
 * File ▸ Open in Desktop App (ui/openInDesktopDialog.ts), for whoever has it, and
 * the two "Web Serial is not supported" messages. Direct USB needs Web Serial,
 * which Safari and older browsers lack. Chrome and Edge have it; so does Firefox
 * (checked: `navigator.serial` exists in Firefox 153, and the user connects over
 * USB from it) — but it is experimental there and can struggle with CNC
 * controllers on Windows, which the machine controller says in its Firefox
 * advisory (`serial.firefoxNotice`). So the unsupported message names the
 * browsers that work reliably, and a Firefox that HAS Web Serial gets the
 * advisory rather than this message. The desktop app's port picker works
 * whatever browser you normally use, so that dead end is where a download
 * actually helps.
 * The top bar button is the owner's choice (2026-12-24), over an earlier rule
 * here that kept it out so the web app would not read as a trial. So it stays
 * quieter than the menus, gives up its room first in a narrow window, and there
 * is no banner.
 *
 * Never inside the desktop app itself — offering to download the app you are
 * running reads as a bug.
 */
import { t } from "../i18n";
import { desktopBridge } from "./desktopBridge";
import { hubOrigin } from "./rcamhub";

/** rcamhub.com/download — follows the latest public release by itself. */
export function desktopDownloadUrl(): string {
  return `${hubOrigin()}/download`;
}

/** Whether to offer the desktop app here: false when this IS the desktop app. */
export function shouldOfferDesktopApp(): boolean {
  return desktopBridge() === null;
}

/**
 * What to say when this browser has no Web Serial, shared by the Send dialog's
 * USB card and the machine controller so the two can't drift apart. They used
 * to differ ("use Chrome or Edge" / "a WebSerial-enabled browser") and neither
 * mentioned the one option that works from Safari or an older browser.
 */
export function webSerialUnsupportedMessage(): DocumentFragment {
  const f = document.createDocumentFragment();
  f.append(t("serial.unsupportedLead"));
  if (shouldOfferDesktopApp()) {
    f.append(t("serial.unsupportedOrDesktop"), desktopAppLink(), t("serial.unsupportedDesktopTail"));
  } else {
    f.append(t("serial.unsupportedEnd"));
  }
  return f;
}

/** An inline link to the download page, opening in a new tab. The label follows the language. */
export function desktopAppLink(text = t("serial.desktopAppLink")): HTMLAnchorElement {
  const a = document.createElement("a");
  a.href = desktopDownloadUrl();
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.textContent = text;
  a.className = "desktop-app-link";
  return a;
}
