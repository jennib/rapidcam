/**
 * The printed setup sheet: a page per program to take to the machine, whichever sender
 * (or USB stick) the program goes there with. It holds the same rows as the export
 * window (ui/setupRows.ts), the picture with the board and zero marked, and what
 * the export check found.
 *
 * It is a page of its own, printed from a hidden frame, so none of the app's
 * colours or layout reach the paper. The browser's print window makes the PDF.
 */

import { getResolvedLocale, t } from "../i18n";
import type { SetupRow } from "./setupRows";

export interface SetupSheet {
  /** The project's name, as the heading. Empty when it has none. */
  project: string;
  /** Which of the job's programs this is, when it is several: "Sheet 2 of 3". */
  part?: string;
  filename: string;
  controller?: string;
  time: string;
  rows: SetupRow[];
  /** A PNG data URL, or null when the program is too large to draw. */
  picture: string | null;
  findings: { text: string; error: boolean }[];
}

const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const CSS = `
  @page { margin: 14mm; }
  body { font: 11pt/1.35 system-ui, sans-serif; color: #000; background: #fff; margin: 0; }
  h1 { font-size: 18pt; margin: 0; overflow-wrap: anywhere; }
  .sub { color: #444; margin: 0 0 10pt; font-size: 10pt; overflow-wrap: anywhere; }
  img { display: block; width: 100%; max-height: 80mm; object-fit: contain; margin-bottom: 8pt; }
  table { width: 100%; border-collapse: collapse; }
  tr { break-inside: avoid; }
  th { text-align: left; vertical-align: top; width: 22%; padding: 4pt 8pt 4pt 0; font-weight: 600; }
  td { padding: 4pt 0; overflow-wrap: anywhere; }
  tr + tr > * { border-top: 0.5pt solid #bbb; }
  p { margin: 0 0 2pt; }
  .warn { font-weight: 700; }
  .sub-line { padding-left: 12pt; }
  .notes { height: 18mm; }
  section + section { break-before: page; }
`;

/** One program's page. */
function page(s: SetupSheet): string {
  const row = (label: string, lines: SetupRow["lines"], cls = "") =>
    `<tr><th scope="row">${esc(label)}</th><td${cls ? ` class="${cls}"` : ""}>` +
    lines
      .map((l) => {
        const classes = [l.warn ? "warn" : "", l.sub ? "sub-line" : ""].filter(Boolean).join(" ");
        return `<p${classes ? ` class="${classes}"` : ""}>${esc(l.text)}</p>`;
      })
      .join("") +
    "</td></tr>";
  const checks =
    s.findings.length > 0
      ? s.findings.map((f) => ({
          text: `${t(f.error ? "preflight.error" : "preflight.warning")} · ${f.text}`,
          warn: f.error,
        }))
      : [{ text: t("setupSheet.noChecks") }];
  const name = [s.project, s.part].filter(Boolean).join(": ");
  const title = t("setupSheet.sheetTitle");
  const date = new Date().toLocaleString(getResolvedLocale());
  return (
    `<section><h1>${esc(name || title)}</h1>` +
    `<p class="sub">${esc(name ? `${title} · ${date}` : date)}</p>` +
    (s.picture ? `<img alt="" src="${esc(s.picture)}">` : "") +
    "<table>" +
    s.rows.map((r) => row(r.label, r.lines)).join("") +
    row(t("setupSheet.program"), [{ text: s.filename }]) +
    (s.controller ? row(t("setupSheet.controller"), [{ text: s.controller }]) : "") +
    row(t("setupSheet.time"), [{ text: s.time }]) +
    row(t("setupSheet.checks"), checks) +
    row(t("setupSheet.notes"), [], "notes") +
    "</table></section>"
  );
}

/**
 * The sheets as a whole HTML document, a page for each program. Everything that came
 * from the user is escaped.
 */
export function setupSheetHtml(...sheets: SetupSheet[]): string {
  const title = [sheets[0]?.project, t("setupSheet.sheetTitle")].filter(Boolean).join(" - ");
  return (
    `<!doctype html><html lang="${esc(getResolvedLocale())}"><head><meta charset="utf-8">` +
    `<title>${esc(title)}</title><style>${CSS}</style></head><body>` +
    `${sheets.map(page).join("")}</body></html>`
  );
}

/** Open the browser's print window on the sheets, a page for each program. */
export function printSetupSheet(...sheets: SetupSheet[]): void {
  const frame = document.createElement("iframe");
  frame.className = "setup-sheet-frame";
  // Off the screen, not `display:none`: Firefox prints an undisplayed frame blank.
  frame.style.cssText = "position:fixed;left:-10000px;top:0;width:800px;height:1100px;border:0;";
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.srcdoc = setupSheetHtml(...sheets);
  frame.addEventListener("load", () => {
    const win = frame.contentWindow;
    if (!win) {
      frame.remove();
      return;
    }
    // The print window may outlive this call, so the frame goes when it closes.
    win.addEventListener("afterprint", () => setTimeout(() => frame.remove(), 0));
    win.focus();
    win.print();
  });
  for (const old of document.querySelectorAll(".setup-sheet-frame")) old.remove();
  document.body.appendChild(frame);
}
