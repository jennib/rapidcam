import { registerModal } from "./modal";
import { t } from "../i18n";

const FEEDBACK_EMAIL = "tutti.studios@gmail.com";

export function showFeedbackDialog(): void {
  const categories = [
    { value: "Bug report", label: t("feedback.catBug") },
    { value: "Feature request", label: t("feedback.catFeature") },
    { value: "Question", label: t("feedback.catQuestion") },
    { value: "General feedback", label: t("feedback.catGeneral") },
  ];

  const backdrop = document.createElement("div");
  backdrop.className = "welcome-backdrop";
  backdrop.style.zIndex = "9999";
  let unregister: () => void = () => {};
  const close = () => {
    unregister();
    backdrop.remove();
  };

  const card = document.createElement("div");
  card.className = "feedback-dialog";

  const closeBtn = document.createElement("button");
  closeBtn.className = "about-close";
  closeBtn.textContent = "✕";
  closeBtn.addEventListener("click", () => close());

  const title = document.createElement("h2");
  title.className = "feedback-title";
  title.textContent = t("feedback.title");

  const catLabel = document.createElement("label");
  catLabel.className = "feedback-label";
  catLabel.textContent = t("feedback.category");

  const catSelect = document.createElement("select");
  catSelect.className = "feedback-select";
  for (const c of categories) {
    const opt = document.createElement("option");
    opt.value = c.value;
    opt.textContent = c.label;
    catSelect.appendChild(opt);
  }

  const descLabel = document.createElement("label");
  descLabel.className = "feedback-label";
  descLabel.textContent = t("feedback.description");

  const descArea = document.createElement("textarea");
  descArea.className = "feedback-textarea";
  descArea.placeholder = t("feedback.placeholder");
  descArea.rows = 6;

  const actions = document.createElement("div");
  actions.className = "feedback-actions";

  const cancelBtn = document.createElement("button");
  cancelBtn.className = "feedback-btn-cancel";
  cancelBtn.textContent = t("common.cancel");
  cancelBtn.addEventListener("click", () => close());

  const sendBtn = document.createElement("button");
  sendBtn.className = "feedback-btn-send";
  sendBtn.textContent = t("feedback.sendEmail");

  sendBtn.addEventListener("click", () => {
    const category = catSelect.value;
    const body = descArea.value.trim();
    if (!body) {
      descArea.focus();
      descArea.classList.add("feedback-textarea--error");
      return;
    }
    const subject = encodeURIComponent(`[RapidCAM] ${category}`);
    const encodedBody = encodeURIComponent(body);
    window.location.href = `mailto:${FEEDBACK_EMAIL}?subject=${subject}&body=${encodedBody}`;
    close();
  });

  descArea.addEventListener("input", () => {
    descArea.classList.remove("feedback-textarea--error");
  });

  actions.appendChild(cancelBtn);
  actions.appendChild(sendBtn);

  card.appendChild(closeBtn);
  card.appendChild(title);
  card.appendChild(catLabel);
  card.appendChild(catSelect);
  card.appendChild(descLabel);
  card.appendChild(descArea);
  card.appendChild(actions);
  backdrop.appendChild(card);

  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });

  unregister = registerModal(backdrop, close);
  document.body.appendChild(backdrop);
  // Synchronously — a deferred focus steals typed input (see ui/modal.ts).
  descArea.focus();
}
