/**
 * Pointing web users at the desktop app — from the few places it is the answer.
 *
 * Where it appears, and why there: the Help menu and the About dialog (where
 * Figma, Slack, Discord and Notion's web apps put "Get the desktop app"), and
 * the two "Web Serial is not supported" messages. Direct USB needs Web Serial,
 * which Safari and older browsers lack (Chrome, Edge and current Firefox have
 * it — checked: `navigator.serial` exists in Firefox 153, and the user connects
 * over USB from Firefox). The desktop app's port picker works whatever browser
 * you normally use, so that dead end is where a download actually helps.
 * Deliberately NOT in the title bar or as a banner: a permanent "download"
 * button makes the web app read as a trial.
 *
 * Never inside the desktop app itself — offering to download the app you are
 * running reads as a bug.
 */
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
  f.append(
    "Direct USB needs Web Serial, which this browser doesn't have. Use a current Chrome, Edge or Firefox",
  );
  if (shouldOfferDesktopApp()) {
    f.append(", or the ", desktopAppLink(), ", which connects over USB whichever browser you use.");
  } else {
    f.append(".");
  }
  return f;
}

/** An inline link to the download page, opening in a new tab. */
export function desktopAppLink(text = "RapidCAM desktop app"): HTMLAnchorElement {
  const a = document.createElement("a");
  a.href = desktopDownloadUrl();
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.textContent = text;
  a.className = "desktop-app-link";
  return a;
}
