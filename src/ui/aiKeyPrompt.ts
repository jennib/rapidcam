/**
 * The two gates in front of Refine with AI (desktop only): the user's own key,
 * and a one-time notice of what the drawing sends. The key is typed here, handed
 * straight to the main process, and never kept in the page.
 */
import type { DesktopBridge } from "../io/desktopBridge";
import { t } from "../i18n";
import { confirmDialog, registerModal } from "./modal";
import { toast } from "./toast";

type AiBridge = NonNullable<DesktopBridge["ai"]>;

/** Set once the user has agreed to the send notice on this computer. Per-viewer, so localStorage. */
const CONSENT_KEY = "rcam.aiConsent.v1";
const KEY_PREFIX = "sk-ant-";

/**
 * True when a key is saved and the OS can use it. Otherwise opens the key dialog
 * (or, where the OS cannot encrypt at all, says so) and resolves with whether a
 * key was saved.
 */
export async function ensureAiKey(ai: AiBridge): Promise<boolean> {
  const status = await ai.status();
  if (!status.available) {
    toast(t("cam.aiKeyUnavailable"), 5000);
    return false;
  }
  if (status.configured) return true;
  return openKeyDialog(ai);
}

/** The first time, and only then: say what leaves the computer. */
export async function confirmAiSend(): Promise<boolean> {
  try {
    if (localStorage.getItem(CONSENT_KEY) === "yes") return true;
  } catch {
    // Storage blocked: ask every time rather than assume.
  }
  const ok = await confirmDialog({
    title: t("cam.aiConsentTitle"),
    message: t("cam.aiConsentBody"),
    confirmLabel: t("cam.aiConsentOk"),
  });
  if (ok) {
    try {
      localStorage.setItem(CONSENT_KEY, "yes");
    } catch {
      // Not remembered; the notice simply shows again next time.
    }
  }
  return ok;
}

function openKeyDialog(ai: AiBridge): Promise<boolean> {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "welcome-backdrop";
    // Same layer as the proposal list, so this stacks above it.
    backdrop.style.zIndex = "1000";
    let unregister: () => void = () => {};
    let settled = false;
    const finish = (saved: boolean) => {
      if (settled) return;
      settled = true;
      unregister();
      backdrop.remove();
      resolve(saved);
    };

    const box = document.createElement("div");
    box.className = "about-dialog";
    box.style.maxWidth = "480px";

    const closeBtn = document.createElement("button");
    closeBtn.className = "about-close";
    closeBtn.textContent = "✕";
    closeBtn.addEventListener("click", () => finish(false));

    const title = document.createElement("h2");
    title.style.cssText = "margin:0 0 6px 0;font-size:18px;";
    title.textContent = t("cam.aiKeyTitle");

    const body = document.createElement("p");
    body.style.cssText = "font-size:13px;color:var(--text-dim);margin:0 0 10px 0;";
    body.textContent = t("cam.aiKeyBody");

    const input = document.createElement("input");
    input.type = "password";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.placeholder = t("cam.aiKeyPlaceholder");
    input.style.cssText = "width:100%;box-sizing:border-box;padding:8px;font-size:14px;";

    const err = document.createElement("div");
    err.style.cssText = "font-size:12px;color:var(--danger, #d33);margin:6px 0 0 0;min-height:16px;";

    const footer = document.createElement("div");
    footer.style.cssText = "display:flex;justify-content:flex-end;gap:8px;margin-top:14px;";
    const cancel = document.createElement("button");
    cancel.className = "cam-add-btn";
    cancel.textContent = t("cam.suggestCancel");
    cancel.addEventListener("click", () => finish(false));
    const save = document.createElement("button");
    save.className = "cam-add-btn";
    save.textContent = t("cam.aiKeySave");

    const submit = async () => {
      const key = input.value.trim();
      // The key is checked for shape here and again in the main process. It is
      // sent once and not kept on this page.
      if (!key.startsWith(KEY_PREFIX) || /\s/.test(key)) {
        err.textContent = t("cam.aiKeyInvalid");
        return;
      }
      save.disabled = true;
      try {
        await ai.saveKey(key);
        finish(true);
      } catch {
        save.disabled = false;
        err.textContent = t("cam.aiKeyInvalid");
      }
    };
    save.addEventListener("click", () => void submit());
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") void submit();
    });

    footer.append(cancel, save);
    box.append(closeBtn, title, body, input, err, footer);
    backdrop.appendChild(box);
    document.body.appendChild(backdrop);
    unregister = registerModal(backdrop, () => finish(false));
    input.focus();
  });
}
