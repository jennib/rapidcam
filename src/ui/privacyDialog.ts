import { getConsent, getReplayConsent, isDoNotTrack, setConsentChoices } from "../analytics";
import { onLocaleChange, t } from "../i18n";
import { registerModal } from "./modal";

/**
 * Help → Privacy & Analytics. Lets the user view and change both consents at
 * any time (the banner only appears once), including turning session replay off
 * after they'd turned it on. Mirrors the banner's two-tier model: usage
 * analytics, plus a stricter, separate opt-in for session replay (which records
 * the on-screen drawing).
 */
export function showPrivacyDialog(): void {
  const backdrop = document.createElement("div");
  backdrop.className = "welcome-backdrop";
  backdrop.style.zIndex = "9999";
  let unregister: () => void = () => {};
  let unhookLocale: () => void = () => {};
  const close = () => {
    unhookLocale();
    unregister();
    backdrop.remove();
  };

  const panel = document.createElement("div");
  panel.className = "about-dialog";
  panel.style.textAlign = "left";
  panel.style.maxWidth = "440px";

  const closeBtn = document.createElement("button");
  closeBtn.className = "about-close";
  closeBtn.textContent = "✕";
  closeBtn.addEventListener("click", () => close());

  const title = document.createElement("h2");
  title.textContent = t("privacy.title");
  title.style.margin = "0 0 8px";

  const dnt = isDoNotTrack();

  const intro = document.createElement("p");
  intro.className = "about-desc";
  intro.style.textAlign = "left";
  intro.textContent = dnt ? t("privacy.dntIntro") : t("privacy.normalIntro");

  // --- Usage analytics row ---
  const analyticsCheck = document.createElement("input");
  analyticsCheck.type = "checkbox";
  analyticsCheck.checked = getConsent() === "granted";
  const { row: analyticsRow, h: analyticsH, d: analyticsD } = labelledRow(
    analyticsCheck,
    t("privacy.analyticsHeading"),
    t("privacy.analyticsDetail"),
  );

  // --- Session replay row (stricter, depends on analytics) ---
  const replayCheck = document.createElement("input");
  replayCheck.type = "checkbox";
  replayCheck.checked = getReplayConsent() === "granted";
  const { row: replayRow, h: replayH, d: replayD } = labelledRow(
    replayCheck,
    t("privacy.replayHeading"),
    t("privacy.replayDetail"),
  );

  // Replay only makes sense with analytics on; keep it visually gated.
  const syncReplayEnabled = (): void => {
    const on = analyticsCheck.checked && !dnt;
    replayCheck.disabled = !on;
    if (!analyticsCheck.checked) replayCheck.checked = false;
    replayRow.style.opacity = on ? "1" : "0.5";
  };
  analyticsCheck.addEventListener("change", syncReplayEnabled);

  if (dnt) {
    analyticsCheck.disabled = true;
    replayCheck.disabled = true;
  }
  syncReplayEnabled();

  const save = document.createElement("button");
  save.className = "btn";
  save.textContent = t("common.save");
  save.style.marginTop = "8px";
  save.disabled = dnt;
  save.addEventListener("click", () => {
    void setConsentChoices(analyticsCheck.checked, replayCheck.checked);
    close();
  });

  // The full policy, for everything this dialog does not cover (what leaves the
  // device only when asked, who else handles it). Also the URL the Microsoft
  // Store listing links to — keep public/privacy.html and this in step.
  const policy = document.createElement("a");
  policy.href = "https://rapidcam.app/privacy";
  policy.target = "_blank";
  policy.rel = "noopener";
  policy.textContent = t("privacy.readPolicy");
  policy.className = "about-desc";
  policy.style.display = "block";
  policy.style.textAlign = "left";
  policy.style.margin = "4px 0 12px";

  const relabel = () => {
    title.textContent = t("privacy.title");
    intro.textContent = dnt ? t("privacy.dntIntro") : t("privacy.normalIntro");
    analyticsH.textContent = t("privacy.analyticsHeading");
    analyticsD.textContent = t("privacy.analyticsDetail");
    replayH.textContent = t("privacy.replayHeading");
    replayD.textContent = t("privacy.replayDetail");
    save.textContent = t("common.save");
    policy.textContent = t("privacy.readPolicy");
  };
  unhookLocale = onLocaleChange(relabel);

  panel.append(closeBtn, title, intro, policy, analyticsRow, replayRow, save);
  backdrop.appendChild(panel);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });
  unregister = registerModal(backdrop, close);
  document.body.appendChild(backdrop);
}

function labelledRow(
  control: HTMLInputElement,
  heading: string,
  detail: string,
): { row: HTMLElement; h: HTMLElement; d: HTMLElement } {
  const row = document.createElement("label");
  row.style.cssText = [
    "display:flex",
    "gap:10px",
    "align-items:flex-start",
    "cursor:pointer",
    "margin:12px 0",
    "color:#ddd",
    "font-size:13px",
    "line-height:1.4",
  ].join(";");
  control.style.marginTop = "2px";
  const text = document.createElement("div");
  const h = document.createElement("div");
  h.textContent = heading;
  h.style.fontWeight = "600";
  const d = document.createElement("div");
  d.textContent = detail;
  d.style.color = "#999";
  d.style.fontSize = "12px";
  text.append(h, d);
  row.append(control, text);
  return { row, h, d };
}
