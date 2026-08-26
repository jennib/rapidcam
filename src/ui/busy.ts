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
/** Active labels, innermost last — so nesting restores the outer label on pop. */
const stack: string[] = [];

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

/** Show the busy label; nested calls push their label, and a pop restores the outer one. */
export function busyOn(label: string): void {
  stack.push(label);
  const h = ensureHost();
  h.textContent = label;
  h.style.display = "";
}

/** Pop the innermost label; hide the label once the stack is empty. */
export function busyOff(): void {
  stack.pop();
  if (stack.length === 0) {
    if (host) host.style.display = "none";
  } else if (host) {
    host.textContent = stack[stack.length - 1];
  }
}

/**
 * Resolve after the next frame has been presented, so a busy label set just
 * before a synchronous block gets a chance to paint first. Two rAFs: the first
 * schedules the commit, the second resolves after the browser can paint it. A
 * setTimeout fallback guarantees this resolves even in a hidden tab, where rAF
 * is throttled to nothing.
 */
export function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      resolve();
    };
    requestAnimationFrame(() => requestAnimationFrame(finish));
    setTimeout(finish, 100);
  });
}
