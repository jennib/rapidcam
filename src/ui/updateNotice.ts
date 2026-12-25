/**
 * The box at the bottom right that says there is a newer RapidCAM, and on the
 * desktop carries the update through: available, downloading, ready to install.
 *
 * Not `showError`: that one is `role="alert"` and interrupts a screen reader,
 * which is right for a failure and wrong for news. This is `role="status"`, out of
 * the way of error notices (bottom-centre), and it waits: nothing downloads,
 * closes or reloads until the user presses the button that says so.
 */

import { t } from "../i18n";

export interface NoticeAction {
  label: string;
  run: () => void;
}

export interface NoticeContent {
  title: string;
  /** A second, quieter line. Text only — never markup, some of it comes from a server. */
  detail?: string | null;
  /** The filled button. A `href` opens in the user's browser. */
  main?: NoticeAction | { label: string; href: string };
  /** The plain button beside it. */
  other?: NoticeAction;
  /** A link under the text. */
  link?: { label: string; href: string };
  /** Shows a bar, driven by {@link UpdateNotice.progress}. */
  progress?: boolean;
}

export class UpdateNotice {
  private box: HTMLElement | null = null;
  private bar: HTMLProgressElement | null = null;
  private amount: HTMLElement | null = null;

  get isOpen(): boolean {
    return this.box?.isConnected ?? false;
  }

  close(): void {
    this.box?.remove();
    this.box = null;
  }

  show(c: NoticeContent): void {
    this.close();
    const box = document.createElement("div");
    box.className = "update-notice";
    box.setAttribute("role", "status");

    const text = document.createElement("div");
    text.className = "update-notice-text";
    const title = document.createElement("div");
    title.textContent = c.title;
    text.appendChild(title);
    if (c.detail) {
      const note = document.createElement("div");
      note.className = "update-notice-message";
      note.textContent = c.detail;
      text.appendChild(note);
    }
    if (c.link) {
      const a = externalLink(c.link.label, c.link.href);
      a.className = "update-notice-link";
      text.appendChild(a);
    }
    if (c.progress) {
      this.bar = document.createElement("progress");
      this.bar.className = "update-notice-bar";
      this.bar.max = 1;
      this.bar.setAttribute("aria-label", c.title);
      this.amount = document.createElement("div");
      this.amount.className = "update-notice-message";
      // It changes ten times a second; the bar already says how far along it is.
      this.amount.setAttribute("aria-hidden", "true");
      text.append(this.bar, this.amount);
    }
    box.appendChild(text);

    if (c.main && "href" in c.main) {
      const a = externalLink(c.main.label, c.main.href);
      a.className = "update-notice-get";
      // Leaving the notice up after the click would read as "that didn't work".
      a.addEventListener("click", () => this.close());
      box.appendChild(a);
    } else if (c.main) {
      box.appendChild(button("update-notice-get", c.main));
    }
    if (c.other) box.appendChild(button("update-notice-later", c.other));

    document.body.appendChild(box);
    this.box = box;
  }

  progress(received: number, total: number): void {
    if (!this.bar || !this.amount || total <= 0) return;
    this.bar.value = received / total;
    const mb = (bytes: number) => String(Math.round(bytes / 1_000_000));
    this.amount.textContent = t("update.amount", { done: mb(received), total: mb(total) });
  }
}

function button(className: string, action: NoticeAction): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = className;
  b.textContent = action.label;
  b.addEventListener("click", action.run);
  return b;
}

function externalLink(label: string, href: string): HTMLAnchorElement {
  const a = document.createElement("a");
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.textContent = label;
  return a;
}
