/**
 * The quiet "RapidCAM x.y.z is available" notice (desktop direct downloads only;
 * see io/updateCheck.ts for when it appears).
 *
 * Not `showError`: that one is `role="alert"` and interrupts a screen reader,
 * which is right for a failure and wrong for news. This is `role="status"`,
 * sits bottom-right out of the way of error notices (bottom-centre), and has
 * the two answers people give an update: get it, or not now.
 */

import { t } from "../i18n";
import { type DesktopUpdate, dismissUpdate } from "../io/updateCheck";

export function showUpdateNotice(update: DesktopUpdate): void {
  document.querySelector(".update-notice")?.remove();

  const box = document.createElement("div");
  box.className = "update-notice";
  box.setAttribute("role", "status");

  const text = document.createElement("div");
  text.className = "update-notice-text";
  const title = document.createElement("div");
  title.textContent = t("update.available", { version: update.version });
  text.appendChild(title);
  // An optional line set on the hub (DESKTOP_UPDATE_MESSAGE), e.g. why this
  // update matters. Text only — never markup from a server.
  if (update.message) {
    const note = document.createElement("div");
    note.className = "update-notice-message";
    note.textContent = update.message;
    text.appendChild(note);
  }

  const get = document.createElement("a");
  get.className = "update-notice-get";
  get.href = update.url;
  get.target = "_blank";
  get.rel = "noopener noreferrer";
  get.textContent = t("update.download");
  // Leaving the notice up after the click would read as "that didn't work";
  // the version isn't marked dismissed, so it returns if they don't install.
  get.addEventListener("click", () => box.remove());

  const later = document.createElement("button");
  later.type = "button";
  later.className = "update-notice-later";
  later.textContent = t("export.later");
  later.addEventListener("click", () => {
    dismissUpdate(update.version);
    box.remove();
  });

  box.append(text, get, later);
  document.body.appendChild(box);
}
