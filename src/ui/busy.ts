/**
 * Minimal, non-animated busy indicator: a fixed "Calculating…"-style label.
 *
 * Deliberately NOT a spinner. A CSS spinner cannot animate while the main thread
 * is blocked, so it would freeze exactly when it is wanted most. A plain text
 * label is honest and cheap. The label only paints *during* the work when that
 * work yields or runs off-thread; callers that block should `await nextPaint()`
 * after `busyOn` so the label at least appears before the block begins.
 */

let host: HTMLElement | null = null;
let depth = 0;

function ensureHost(): HTMLElement {
  if (host) return host;
  host = document.createElement("div");
  host.className = "app-busy";
  host.setAttribute("role", "status");
  host.style.cssText =
    "position:fixed;top:10px;right:14px;z-index:10000;" +
    "padding:6px 12px;font:12px system-ui,sans-serif;" +
    "color:var(--text,#e6e6e6);background:var(--panel,#1c1d22);" +
    "border:1px solid var(--border,#2a2c33);border-radius:6px;" +
    "box-shadow:0 2px 10px rgba(0,0,0,.35);pointer-events:none;";
  document.body.appendChild(host);
  return host;
}

/** Show the busy label. Nesting is ref-counted; the last {@link busyOff} hides it. */
export function busyOn(label: string): void {
  depth++;
  const h = ensureHost();
  h.textContent = label;
  h.style.display = "";
}

/** Decrement the busy depth; hide the label once the outermost caller finishes. */
export function busyOff(): void {
  depth = Math.max(0, depth - 1);
  if (depth === 0 && host) host.style.display = "none";
}

/**
 * Resolve after the next frame has been presented, so a busy label set just
 * before a synchronous block gets a chance to paint first. Two rAFs: the first
 * schedules the commit, the second resolves after the browser can paint it.
 */
export function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}
