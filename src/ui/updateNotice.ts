/**
 * The quiet "RapidCAM x.y.z is available" notice (desktop direct downloads only;
 * see io/updateCheck.ts for when it appears).
 *
 * Not `showError`: that one is `role="alert"` and interrupts a screen reader,
 * which is right for a failure and wrong for news. This is `role="status"`,
 * sits bottom-right out of the way of error notices (bottom-centre), and has
 * the two answers people give an update: get it, or not now.
 */
import { desktopDownloadUrl } from "../io/desktopDownload";
import { dismissUpdate } from "../io/updateCheck";

export function showUpdateNotice(version: string): void {
  document.querySelector(".update-notice")?.remove();

  const box = document.createElement("div");
  box.className = "update-notice";
  box.setAttribute("role", "status");

  const text = document.createElement("div");
  text.className = "update-notice-text";
  text.textContent = `RapidCAM ${version} is available.`;

  const get = document.createElement("a");
  get.className = "update-notice-get";
  get.href = desktopDownloadUrl();
  get.target = "_blank";
  get.rel = "noopener noreferrer";
  get.textContent = "Download";
  // Leaving the notice up after the click would read as "that didn't work";
  // the version isn't marked dismissed, so it returns if they don't install.
  get.addEventListener("click", () => box.remove());

  const later = document.createElement("button");
  later.type = "button";
  later.className = "update-notice-later";
  later.textContent = "Later";
  later.addEventListener("click", () => {
    dismissUpdate(version);
    box.remove();
  });

  box.append(text, get, later);
  document.body.appendChild(box);
}
