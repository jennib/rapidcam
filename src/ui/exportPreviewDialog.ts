/**
 * Export preview — the confirm-before-you-cut screen for "Generate G-code".
 *
 * Shows a top-down backplot of the posted program (rapids faint/dashed, cuts
 * solid), the estimated run time, the job summary, and any pre-flight findings,
 * with Export / Cancel. It replaces the plain pre-flight confirm dialog on the
 * main export path so the run-time total, the toolpath shape, and the lint results
 * live in one place. Promise-based like {@link ./modal}.confirmDialog.
 */

import { registerModal } from "./modal";
import {
  type GcodeToolpath,
  parseGcodePath,
  type ToolpathSegment,
  type ToolpathBounds,
} from "../cam/gcodePath";
import { estimateGCodeTime, formatDuration, type TimeEstimateOptions } from "../cam/timeEstimate";
import type { LintFinding } from "../cam/lint";
import type { CheckKind, CheckRow, DrawingCheckSummary, ReasonKey } from "../cam/drawingCheck";
import { track } from "../analytics";
import type { WhatIfResult } from "../cam/drawingCheckWhatIf";
import { setEstimateLabel } from "./camBar/opEstimateManager";
import { t, tPlural } from "../i18n";
import { lintFixLabel, lintMessage } from "./lintMessages";
import type { Vec2 } from "../core/vec2";
import type { SetupRow } from "./setupRows";
import { printSetupSheet } from "./setupSheet";

/** The drawing check's result, as the export preview shows it. */
export type DrawingCheckView =
  | { summary: DrawingCheckSummary; whatIf?: () => WhatIfResult[] }
  | { notRunText: string };

export interface ExportPreviewOptions {
  /** The full posted program (optional if pre-computed segments are provided). */
  gcode?: string;
  /** What its tab is called, when the job is several programs: "Sheet 2 of 3". */
  tab?: string;
  /** Proposed download filename (shown, not editable). */
  filename: string;
  /** Number of toolpaths in the job. */
  opCount: number;
  /** Human stock summary, e.g. "120 × 80 × 12mm". */
  stockLabel: string;
  /** The summary line's template, when the default ("… · stock …") says the wrong thing. */
  summaryKey?: string;
  /** One more line under the summary, for something the picture alone would mislead about. */
  note?: string;
  /** Pre-flight lint findings (may be empty). */
  findings: LintFinding[];
  /** Pre-computed toolpath segments for backplot (used for DSP/binary posts). */
  segments?: ToolpathSegment[];
  /** Toolpath bounds (used with segments). */
  bounds?: ToolpathBounds | null;
  /** Pre-computed total runtime in seconds. */
  estimatedSeconds?: number;
  estimatedCutSeconds?: number;
  estimatedRapidSeconds?: number;
  /**
   * What the run-time estimate knows about the machine (see
   * `estimateOptsFromPrefs`). Only read when the dialog times `gcode` itself; a
   * caller that passes pre-computed seconds already applied its own.
   */
  estimateOpts?: TimeEstimateOptions;
  /** Flag to indicate experimental post-processor (e.g. Ruida). */
  isExperimental?: boolean;
  /**
   * Lights the shapes a finding names on the canvas. Called with those ids as the
   * dialog opens (the canvas stays visible beside it), with one finding's ids when
   * its row is clicked, and with null when the dialog closes. Absent: no canvas
   * highlight, and finding rows are plain text, as headless callers expect.
   */
  highlight?: (ids: ReadonlySet<string> | null) => void;
  /**
   * Applies a finding's one-click fix ({@link LintFinding.fix}). A finding that
   * carries one gets a button under it; clicking it closes the preview without
   * exporting and calls this, the same way picking another controller does: the
   * caller changes the document and writes the program again. Absent: no button.
   */
  onFix?: (finding: LintFinding) => void;
  /** Experimental drawing check (Machine Settings). Absent when the check is off. */
  drawingCheck?: DrawingCheckView;
  /**
   * The controller the program is written for, shown as a dropdown so the screen you
   * confirm a cut on names it. Picking another closes the preview without exporting
   * and calls `onChange`; the caller stores the new controller and writes the program
   * again. Absent for a job with no controller (a tufting gun).
   */
  controller?: {
    options: [string, string][];
    value: string;
    onChange: (id: string) => void;
  };
  /**
   * What to do at the machine (ui/setupRows.ts), with a button that prints it.
   * `scene` puts the board, its clamps and zero in the picture; absent on a
   * cylinder, which the flat picture does not show.
   */
  setup?: { project: string; rows: SetupRow[]; scene?: PlotScene };
}

/** The board as the program sees it: millimetres from work zero. */
export interface PlotScene {
  stock: ToolpathBounds;
  clamps: Vec2[][];
}

const CUT_COLOR = "#5aa0ff";
const RAPID_COLOR = "rgba(150,150,162,0.55)";

interface PlotInk {
  paper: string;
  cut: string;
  rapid: string;
  note: string;
  stock: string;
  clamp: string;
  zero: string;
  /** Size of the zero mark. The paper picture is drawn large and printed small. */
  mark: number;
}
const SCREEN: PlotInk = {
  paper: "#15161a",
  cut: CUT_COLOR,
  rapid: RAPID_COLOR,
  note: "rgba(200,200,210,0.6)",
  stock: "rgba(214,178,120,0.9)",
  clamp: "rgba(240,120,90,0.55)",
  zero: "#ffd34d",
  mark: 1,
};
/** For the printed sheet: dark lines on white, still told apart without colour. */
const PAPER: PlotInk = {
  paper: "#ffffff",
  cut: "#0b3f91",
  rapid: "#9a9a9a",
  note: "#444444",
  stock: "#000000",
  clamp: "rgba(0,0,0,0.3)",
  zero: "#c00000",
  mark: 1.8,
};

/** Draw toolpath segments into `canvas`, fit to bounds (Y-up → screen Y-down). */
function drawToolpathSegments(
  canvas: HTMLCanvasElement,
  { segments, holes, bounds: moved }: GcodeToolpath,
  cssW: number,
  cssH: number,
  scene?: PlotScene,
  ink: PlotInk = SCREEN,
): void {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = ink.paper;
  ctx.fillRect(0, 0, cssW, cssH);

  const note = (text: string): void => {
    ctx.fillStyle = ink.note;
    ctx.font = "13px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(text, cssW / 2, cssH / 2);
  };

  if (segments.length > 20_000) {
    note(t("exportPreview.backplotOmitted"));
    return;
  }

  if (!moved) {
    note(t("exportPreview.noMotion"));
    return;
  }

  // The whole board and zero are always in the picture, even where nothing is cut.
  const all = [
    moved.min,
    moved.max,
    ...(scene ? [scene.stock.min, scene.stock.max, { x: 0, y: 0 }] : []),
    ...holes.flatMap(({ at, diameter = 0 }) => [
      { x: at.x - diameter / 2, y: at.y - diameter / 2 },
      { x: at.x + diameter / 2, y: at.y + diameter / 2 },
    ]),
  ];
  const bounds = {
    min: { x: Math.min(...all.map((p) => p.x)), y: Math.min(...all.map((p) => p.y)) },
    max: { x: Math.max(...all.map((p) => p.x)), y: Math.max(...all.map((p) => p.y)) },
  };
  const pad = scene ? 22 * ink.mark : 14;
  const bw = Math.max(1e-6, bounds.max.x - bounds.min.x);
  const bh = Math.max(1e-6, bounds.max.y - bounds.min.y);
  const scale = Math.min((cssW - 2 * pad) / bw, (cssH - 2 * pad) / bh);
  const ox = (cssW - bw * scale) / 2;
  const oy = (cssH - bh * scale) / 2;
  const tx = (p: { x: number }): number => ox + (p.x - bounds.min.x) * scale;
  const ty = (p: { y: number }): number => cssH - (oy + (p.y - bounds.min.y) * scale);

  if (scene) {
    ctx.fillStyle = ink.clamp;
    for (const clamp of scene.clamps) {
      ctx.beginPath();
      for (const p of clamp) ctx.lineTo(tx(p), ty(p));
      ctx.fill();
    }
    const { min, max } = scene.stock;
    ctx.strokeStyle = ink.stock;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(tx(min), ty(max), (max.x - min.x) * scale, (max.y - min.y) * scale);
  }

  // Rapids underneath (dashed), cuts on top (solid) so the part reads clearly.
  for (const rapidPass of [true, false]) {
    ctx.beginPath();
    for (const seg of segments) {
      if (seg.rapid !== rapidPass || seg.pts.length < 2) continue;
      ctx.moveTo(tx(seg.pts[0]), ty(seg.pts[0]));
      for (let i = 1; i < seg.pts.length; i++) ctx.lineTo(tx(seg.pts[i]), ty(seg.pts[i]));
    }
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    if (rapidPass) {
      ctx.strokeStyle = ink.rapid;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
    } else {
      ctx.strokeStyle = ink.cut;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([]);
    }
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // Drilled holes, as the canvas marks them: a ring the size of the bit and a dot
  // in its middle, kept large enough to see on a big board.
  ctx.strokeStyle = ink.cut;
  ctx.fillStyle = ink.cut;
  for (const { at, diameter = 0 } of holes) {
    ctx.beginPath();
    ctx.arc(tx(at), ty(at), Math.max((diameter / 2) * scale, 3.5 * ink.mark), 0, 2 * Math.PI);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(tx(at), ty(at), 1.4 * ink.mark, 0, 2 * Math.PI);
    ctx.fill();
  }

  if (scene) {
    // Zero, on top of everything: a ringed cross, with the word beside it on
    // whichever side has the room.
    const zx = tx({ x: 0 });
    const zy = ty({ y: 0 });
    const m = ink.mark;
    ctx.strokeStyle = ink.zero;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(zx, zy, 5 * m, 0, 2 * Math.PI);
    ctx.moveTo(zx - 10 * m, zy);
    ctx.lineTo(zx + 10 * m, zy);
    ctx.moveTo(zx, zy - 10 * m);
    ctx.lineTo(zx, zy + 10 * m);
    ctx.stroke();
    const right = zx < cssW / 2;
    ctx.fillStyle = ink.zero;
    ctx.font = `600 ${12 * m}px system-ui, sans-serif`;
    ctx.textAlign = right ? "left" : "right";
    ctx.fillText(t("setupSheet.zeroMark"), zx + (right ? 9 : -9) * m, zy < 24 * m ? zy + 16 * m : zy - 8 * m);
  }
}

/** Draw the toolpath into `canvas`, fit to its bounds (Y-up → screen Y-down). */
function drawBackplot(
  canvas: HTMLCanvasElement,
  gcode: string,
  cssW: number,
  cssH: number,
  scene?: PlotScene,
  ink: PlotInk = SCREEN,
): void {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = ink.paper;
  ctx.fillRect(0, 0, cssW, cssH);

  const note = (text: string): void => {
    ctx.fillStyle = ink.note;
    ctx.font = "13px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(text, cssW / 2, cssH / 2);
  };

  if (gcode.length > 2_500_000) {
    note(t("exportPreview.backplotOmitted"));
    return;
  }

  drawToolpathSegments(canvas, parseGcodePath(gcode), cssW, cssH, scene, ink);
}

/** The picture for the printed sheet, or null when there is none to draw. */
function paperPicture(opts: ExportPreviewOptions): string | null {
  const canvas = document.createElement("canvas");
  const { gcode, segments, bounds, setup } = opts;
  if (segments) {
    const path = { segments, holes: [], bounds: bounds ?? null };
    drawToolpathSegments(canvas, path, 1000, 520, setup?.scene, PAPER);
  } else if (gcode && gcode.length <= 2_500_000) {
    drawBackplot(canvas, gcode, 1000, 520, setup?.scene, PAPER);
  } else return null;
  return canvas.toDataURL("image/png");
}

/** The "At the machine" rows, each label beside its lines. */
function setupBlock(rows: SetupRow[]): HTMLElement {
  const box = document.createElement("section");
  box.className = "export-setup";
  const cap = document.createElement("h4");
  cap.textContent = t("setupSheet.heading");
  const list = document.createElement("dl");
  for (const row of rows) {
    const dt = document.createElement("dt");
    dt.textContent = row.label;
    const dd = document.createElement("dd");
    for (const line of row.lines) {
      const p = document.createElement("p");
      if (line.warn) p.classList.add("export-setup-warn");
      if (line.sub) p.classList.add("export-setup-sub");
      p.textContent = line.text;
      dd.appendChild(p);
    }
    list.append(dt, dd);
  }
  box.append(cap, list);
  return box;
}

/** Millimetres for display: two decimals, no trailing zeros. */
const mm = (n: number | undefined): string => (n === undefined ? "?" : String(Number(n.toFixed(2))));

function drawingCheckLine(r: CheckRow): string {
  const op = r.op;
  switch (r.kind) {
    case "outside":
      return t("exportPreview.drawingCheckOutside", { op, cells: String(r.cells ?? 0) });
    case "missing":
      return t("exportPreview.drawingCheckMissing", { op, cells: String(r.cells ?? 0) });
    case "tabs":
      return t("exportPreview.drawingCheckTabs", {
        op,
        found: String(r.found ?? 0),
        expected: String(r.expected ?? 0),
      });
    case "depth":
      return t("exportPreview.drawingCheckDepth", { op, program: mm(r.programValue), design: mm(r.designValue) });
    case "tool":
      return t("exportPreview.drawingCheckTool", { op, program: mm(r.programValue), design: mm(r.designValue) });
    case "absent":
      return t("exportPreview.drawingCheckAbsent", { op });
    case "attached":
      return t("exportPreview.drawingCheckAttached", { op, short: mm(r.programValue), stock: mm(r.designValue) });
  }
}

function drawingCheckWhy(why: ReasonKey): string {
  return t(why.key, why.params);
}

/**
 * The drawing check as plain lines, for a confirm dialog's message: the summary,
 * each finding, and what could not be checked and why. Information (overshoot)
 * is left out, as in the preview.
 */
export function drawingCheckMessageLines(s: DrawingCheckSummary): string[] {
  const lines = [t("exportPreview.drawingCheckSummary", { judged: String(s.judged), total: String(s.total) })];
  if (s.judged > 0 && s.findings.length === 0) lines.push(t("exportPreview.drawingCheckClean"));
  for (const r of s.findings) lines.push(drawingCheckLine(r));
  for (const k of s.skipped) {
    lines.push(t("exportPreview.drawingCheckSkipped", { op: k.op, why: drawingCheckWhy(k.why) }));
  }
  return lines;
}

/**
 * One row of the drawing check block. A row that names shapes is a button that
 * lights them, the same as a linked pre-flight finding.
 */
function drawingCheckRow(
  text: string,
  entityIds: string[],
  color: string,
  highlight: ExportPreviewOptions["highlight"],
): HTMLElement {
  const linked = !!highlight && entityIds.length > 0;
  const row = document.createElement(linked ? "button" : "div");
  row.className = linked ? "export-finding export-finding--linked" : "export-finding";
  row.style.cssText =
    `font-size:12px;line-height:1.4;color:${color};` +
    (linked ? "background:none;border:0;padding:0;margin:0;text-align:left;cursor:pointer;font:inherit;" : "");
  row.textContent = text;
  if (linked) {
    (row as HTMLButtonElement).type = "button";
    row.title = t("exportPreview.showShapesTip");
    row.addEventListener("click", () => highlight?.(new Set(entityIds)));
  }
  return row;
}

/**
 * The what-if: the same check on copies of the document at a thicker and a
 * thinner stock. It runs only when asked, and the document is never changed.
 */
function whatIfBlock(
  run: () => WhatIfResult[],
  highlight: ExportPreviewOptions["highlight"],
): HTMLElement {
  const wrap = document.createElement("div");
  wrap.style.cssText = "margin-top:6px;display:flex;flex-direction:column;gap:5px;";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn";
  btn.style.cssText = "align-self:flex-start;font-size:12px;";
  btn.textContent = t("exportPreview.drawingCheckWhatIfButton");
  const out = document.createElement("div");
  out.style.cssText = "display:flex;flex-direction:column;gap:5px;";
  btn.addEventListener("click", () => {
    out.replaceChildren();
    const note = document.createElement("div");
    note.style.cssText = "font-size:12px;line-height:1.4;opacity:0.7;";
    note.textContent = t("exportPreview.drawingCheckWhatIfNote");
    out.appendChild(note);
    for (const r of run()) {
      const head = document.createElement("div");
      head.style.cssText = "font-size:12px;line-height:1.4;font-weight:600;margin-top:4px;";
      head.textContent = t("exportPreview.drawingCheckWhatIfHead", { thickness: mm(r.thickness) });
      out.appendChild(head);
      if (r.summary.findings.length === 0) {
        const clean = document.createElement("div");
        clean.style.cssText = "font-size:12px;line-height:1.4;";
        clean.textContent = t("exportPreview.drawingCheckWhatIfClean");
        out.appendChild(clean);
      }
      for (const f of r.summary.findings) {
        out.appendChild(drawingCheckRow(drawingCheckLine(f), f.entityIds, "#ff6b6b", highlight));
      }
    }
  });
  wrap.append(btn, out);
  return wrap;
}

/**
 * A finding the user judges not to be one. Hiding it is only a click: nothing is
 * stored, and the kind of finding is counted (never which shape), when analytics
 * consent allows, so the false alarms can be measured.
 */
function withDismiss(row: HTMLElement, kind: CheckKind): HTMLElement {
  const wrap = document.createElement("div");
  wrap.style.cssText = "display:flex;align-items:flex-start;gap:8px;";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn";
  btn.style.cssText = "flex:none;font-size:11px;padding:2px 6px;";
  btn.textContent = t("exportPreview.drawingCheckNotAProblem");
  btn.addEventListener("click", () => {
    wrap.remove();
    track("drawing_check_dismissed", { kind });
  });
  row.style.flex = "1";
  wrap.append(row, btn);
  return wrap;
}

/**
 * The experimental drawing check: what the cut does against the drawing, what
 * could not be checked and why, and the profile overshoot kept as information.
 */
function appendDrawingCheck(
  body: HTMLElement,
  view: DrawingCheckView,
  highlight: ExportPreviewOptions["highlight"],
): void {
  const box = document.createElement("div");
  box.className = "export-drawing-check";
  box.style.cssText =
    "margin-top:12px;padding:8px 10px;border-radius:6px;border:1px solid var(--border,#2a2c33);" +
    "background:rgba(0,0,0,0.15);display:flex;flex-direction:column;gap:5px;max-height:220px;overflow-y:auto;";
  const cap = document.createElement("div");
  cap.style.cssText = "font-size:11px;text-transform:uppercase;letter-spacing:0.04em;opacity:0.6;";
  cap.textContent = t("exportPreview.drawingCheckCap");
  box.appendChild(cap);

  if ("notRunText" in view) {
    const note = document.createElement("div");
    note.style.cssText = "font-size:12px;line-height:1.4;opacity:0.8;";
    note.textContent = view.notRunText;
    box.appendChild(note);
  } else {
    const s = view.summary;
    const sum = document.createElement("div");
    sum.style.cssText = "font-size:12px;line-height:1.4;opacity:0.8;";
    sum.textContent = t("exportPreview.drawingCheckSummary", { judged: String(s.judged), total: String(s.total) });
    box.appendChild(sum);
    if (s.judged > 0 && s.findings.length === 0) {
      const clean = document.createElement("div");
      clean.style.cssText = "font-size:12px;line-height:1.4;";
      clean.textContent = t("exportPreview.drawingCheckClean");
      box.appendChild(clean);
    }
    for (const r of s.findings) {
      const row = drawingCheckRow(drawingCheckLine(r), r.entityIds, "#ff6b6b", highlight);
      box.appendChild(withDismiss(row, r.kind));
    }
    for (const o of s.overshoot) {
      box.appendChild(
        drawingCheckRow(
          t("exportPreview.drawingCheckOvershoot", { op: o.op, cells: String(o.cells) }),
          o.entityIds,
          "var(--text-dim, #9aa0aa)",
          highlight,
        ),
      );
    }
    if (view.whatIf) box.appendChild(whatIfBlock(view.whatIf, highlight));
    for (const k of s.skipped) {
      box.appendChild(
        drawingCheckRow(
          t("exportPreview.drawingCheckSkipped", { op: k.op, why: drawingCheckWhy(k.why) }),
          [],
          "var(--text-dim, #9aa0aa)",
          highlight,
        ),
      );
    }
  }
  body.appendChild(box);
}

/** Pre-flight findings under a heading, each with its shapes to light and its one-click fix. */
function findingsBox(
  heading: string,
  findings: readonly LintFinding[],
  opts: Pick<ExportPreviewOptions, "highlight" | "onFix">,
  close: () => void,
): HTMLElement {
  const box = document.createElement("div");
  box.style.cssText =
    "margin-top:12px;padding:8px 10px;border-radius:6px;border:1px solid var(--border,#2a2c33);" +
    "background:rgba(0,0,0,0.15);display:flex;flex-direction:column;gap:5px;max-height:132px;overflow-y:auto;";
  const cap = document.createElement("div");
  cap.style.cssText =
    "font-size:11px;text-transform:uppercase;letter-spacing:0.04em;opacity:0.6;";
  cap.textContent = heading;
  box.appendChild(cap);
  for (const f of findings) {
    // A finding that names shapes is a button: clicking it lights just those
    // shapes, and it works from the keyboard. Other findings stay plain text.
    const linked = !!opts.highlight && !!f.entityIds?.length;
    const row = document.createElement(linked ? "button" : "div");
    row.className = linked ? "export-finding export-finding--linked" : "export-finding";
    row.style.cssText =
      `font-size:12px;line-height:1.4;color:${f.severity === "error" ? "#ff6b6b" : "var(--warn)"};` +
      (linked ? "background:none;border:0;padding:0;margin:0;text-align:left;cursor:pointer;font:inherit;" : "");
    row.textContent = `${f.severity === "error" ? t("preflight.error") : t("preflight.warning")} · ${lintMessage(f)}`;
    if (linked) {
      (row as HTMLButtonElement).type = "button";
      row.title = t("exportPreview.showShapesTip");
      row.addEventListener("click", () => opts.highlight?.(new Set(f.entityIds)));
    }
    box.appendChild(row);
    // Its own button, not part of the row: the row may itself be a button, and
    // a button cannot hold another.
    const fixLabel = opts.onFix ? lintFixLabel(f) : null;
    if (fixLabel) {
      const fixBtn = document.createElement("button");
      fixBtn.type = "button";
      fixBtn.className = "btn export-finding-fix";
      fixBtn.style.cssText = "align-self:flex-start;font-size:12px;padding:2px 8px;";
      fixBtn.textContent = fixLabel;
      fixBtn.addEventListener("click", () => {
        opts.onFix?.(f);
        close();
      });
      box.appendChild(fixBtn);
    }
  }
  return box;
}

/** The findings that are the same in every program: said once, about the whole job. */
function sharedFindings(programs: readonly ExportPreviewOptions[]): LintFinding[] {
  if (programs.length < 2) return [];
  const [first, ...rest] = programs.map((p) => p.findings.map((f) => JSON.stringify(f)));
  return programs[0].findings.filter((_, i) => rest.every((r) => r.includes(first[i])));
}

/** One program's part of the window: everything about it but the buttons. */
interface Pane {
  opts: ExportPreviewOptions;
  el: HTMLElement;
  errors: number;
  warnings: number;
  seconds: number;
  /** The shapes its findings name, lit while it is the one on show. */
  named: ReadonlySet<string>;
  /** Draw the picture, the first time it is seen: it needs its width on screen. */
  draw: () => void;
}

function programPane(opts: ExportPreviewOptions, close: () => void): Pane {
  const errors = opts.findings.filter((f) => f.severity === "error").length;
  const warnings = opts.findings.length - errors;
  const est =
    opts.estimatedSeconds !== undefined
      ? {
          seconds: opts.estimatedSeconds,
          cutSeconds: opts.estimatedCutSeconds ?? opts.estimatedSeconds,
          rapidSeconds: opts.estimatedRapidSeconds ?? 0,
        }
      : estimateGCodeTime(opts.gcode ?? "", opts.estimateOpts);

  const body = document.createElement("div");
  body.className = "export-pane";

  // Backplot.
  const canvas = document.createElement("canvas");
  canvas.style.cssText =
    "display:block;width:100%;border-radius:6px;border:1px solid var(--border,#2a2c33);";
  body.appendChild(canvas);

  // Legend + run time.
  const meta = document.createElement("div");
  meta.style.cssText =
    "display:flex;justify-content:space-between;align-items:center;margin-top:10px;font-size:12px;gap:12px;flex-wrap:wrap;";
  const legend = document.createElement("div");
  legend.style.cssText = "display:flex;gap:14px;opacity:0.85;";
  legend.innerHTML =
    `<span style="color:${CUT_COLOR};">${t("exportPreview.cutLegend")}</span>` +
    `<span style="color:${RAPID_COLOR};">${t("exportPreview.rapidLegend")}</span>`;
  const runTime = document.createElement("div");
  // inline-flex + an explicit svg size: an unsized inline <svg> renders at
  // the 300×150 default. Same note as `.webgl-play-btn svg` in style.css.
  runTime.style.cssText =
    "font-size:14px;font-weight:600;display:inline-flex;align-items:center;gap:5px;";
  setEstimateLabel(runTime, `~${formatDuration(est.seconds)}`);
  // Say which kind of number this is: with the machine's speeds it is planned
  // like a controller would; without them it assumes full speed throughout.
  // Pre-computed seconds (a laser / binary post) bring no motion, so they get
  // the plain wording too.
  const planned = opts.estimatedSeconds === undefined && !!opts.estimateOpts?.motion;
  runTime.title = t(planned ? "exportPreview.estimateTipMotion" : "exportPreview.estimateTip", {
    cut: formatDuration(est.cutSeconds),
    rapid: formatDuration(est.rapidSeconds),
  });
  meta.append(legend, runTime);
  body.appendChild(meta);

  // Summary line.
  const summary = document.createElement("div");
  summary.style.cssText = "margin-top:8px;font-size:12px;opacity:0.8;line-height:1.6;";
  summary.textContent = tPlural(opts.summaryKey ?? "exportPreview.summary", opts.opCount, {
    stock: opts.stockLabel,
    cut: formatDuration(est.cutSeconds),
    rapid: formatDuration(est.rapidSeconds),
  });
  body.appendChild(summary);
  if (opts.note) {
    const note = document.createElement("div");
    note.className = "export-preview-note";
    note.style.cssText = "margin-top:2px;font-size:12px;opacity:0.8;";
    note.textContent = opts.note;
    body.appendChild(note);
  }
  const fileRow = document.createElement("div");
  fileRow.style.cssText = "margin-top:2px;font-size:12px;opacity:0.6;";
  fileRow.textContent = `→ ${opts.filename}`;
  body.appendChild(fileRow);

  // Pre-flight findings.
  if (opts.findings.length > 0) {
    const cap = t("exportPreview.preflightCap", {
      errors: tPlural("exportPreview.preflightErrors", errors),
      warnings: tPlural("exportPreview.preflightWarnings", warnings),
    });
    body.appendChild(findingsBox(cap, opts.findings, opts, close));
  }

  if (opts.setup) body.appendChild(setupBlock(opts.setup.rows));

  // Drawing check (experimental): its own block, under the pre-flight findings.
  if (opts.drawingCheck) appendDrawingCheck(body, opts.drawingCheck, opts.highlight);

  let drawn = false;
  const draw = (): void => {
    if (drawn) return;
    drawn = true;
    const cssW = canvas.clientWidth || 490;
    const cssH = Math.round(cssW * 0.5);
    if (opts.segments) {
      const path = { segments: opts.segments, holes: [], bounds: opts.bounds ?? null };
      drawToolpathSegments(canvas, path, cssW, cssH, opts.setup?.scene);
    } else if (opts.gcode) {
      drawBackplot(canvas, opts.gcode, cssW, cssH, opts.setup?.scene);
    }
  };
  const named = new Set(opts.findings.flatMap((f) => f.entityIds ?? []));
  return { opts, el: body, errors, warnings, seconds: est.seconds, named, draw };
}

/** A tab's label: the program's name, and how much the check found in it. */
function tabLabel(p: Pane): string {
  const found =
    p.errors > 0
      ? tPlural("exportPreview.preflightErrors", p.errors)
      : p.warnings > 0
        ? tPlural("exportPreview.preflightWarnings", p.warnings)
        : "";
  return [p.opts.tab ?? p.opts.filename, found].filter(Boolean).join(" \u00b7 ");
}

/** What holds for the whole job, when it is several programs. */
export interface ExportJob {
  /** The file the programs are saved in together. */
  zip?: string;
  /** Said above the programs, and on every printed page. */
  cautions?: string[];
}

/**
 * Show the export preview. Resolves true to export, false on Cancel / Escape /
 * backdrop-click. If any finding is an error, the primary button reads "Export
 * anyway" and is styled as destructive.
 */
export const openExportPreview = (opts: ExportPreviewOptions): Promise<boolean> =>
  openExportPreviews([opts]);

/**
 * The same for a job of several programs (sheets, two sides, the two boards of an
 * inlay): one window with a tab for each, and one Export for all of them. It opens
 * on the first program with an error, and every tab says what the check found in it.
 * The controller is the job's, so the first program names it.
 */
export function openExportPreviews(
  programs: ExportPreviewOptions[],
  job: ExportJob = {},
): Promise<boolean> {
  return new Promise((resolve) => {
    const [first] = programs;
    const controller = first.controller;
    const close = (): void => finish(false);
    // What is the same in every program is about the job, not about any one of them.
    const shared = sharedFindings(programs);
    const said = new Set(shared.map((f) => JSON.stringify(f)));
    const own = (f: LintFinding): boolean => !said.has(JSON.stringify(f));
    const panes = programs.map((opts) =>
      programPane({ ...opts, findings: opts.findings.filter(own) }, close),
    );
    const sharedErrors = shared.filter((f) => f.severity === "error").length;
    const sharedNamed = shared.flatMap((f) => f.entityIds ?? []);
    const errors = panes.reduce((n, p) => n + p.errors, sharedErrors);
    const named = (p: Pane): ReadonlySet<string> => new Set([...sharedNamed, ...p.named]);
    const cautions = job.cautions ?? [];

    // Shapes the findings name, lit while the dialog is open. Peek mode (no dimming,
    // pointer events pass through the backdrop) only when there is something to light.
    const lights = !!first.highlight && panes.some((p) => named(p).size > 0);

    const backdrop = document.createElement("div");
    backdrop.className = lights ? "tp-backdrop tp-backdrop--peek" : "tp-backdrop";

    const dialog = document.createElement("div");
    dialog.className = "tp-dialog";
    dialog.style.width = "520px";
    dialog.style.maxWidth = "calc(100vw - 32px)";
    dialog.addEventListener("click", (e) => e.stopPropagation());
    backdrop.appendChild(dialog);

    const hdr = document.createElement("div");
    hdr.className = "tp-dialog-header";
    const h = document.createElement("h3");
    h.textContent = t("exportPreview.title");
    if (first.isExperimental) {
      const badge = document.createElement("span");
      badge.textContent = t("common.experimental");
      badge.style.cssText =
        "display:inline-block;margin-left:8px;padding:2px 6px;font-size:11px;font-weight:700;letter-spacing:0.04em;border-radius:4px;background:#f59e0b;color:#111;vertical-align:middle;";
      h.appendChild(badge);
    }
    hdr.appendChild(h);
    dialog.appendChild(hdr);

    const body = document.createElement("div");
    body.className = "tp-dialog-body";
    dialog.appendChild(body);

    if (first.isExperimental) {
      const expNotice = document.createElement("div");
      expNotice.style.cssText =
        "margin-bottom:12px;padding:8px 10px;border-radius:6px;border:1px solid rgba(245,158,11,0.4);" +
        "background:rgba(245,158,11,0.08);color:#fbbf24;font-size:12px;line-height:1.4;";
      expNotice.innerHTML = t("exportPreview.experimentalNotice");
      body.appendChild(expNotice);
    }

    if (cautions.length > 0) {
      const box = document.createElement("div");
      box.className = "export-cautions";
      for (const text of cautions) {
        const p = document.createElement("p");
        p.textContent = text;
        box.appendChild(p);
      }
      body.appendChild(box);
    }

    if (shared.length > 0) {
      const cap = t("exportPreview.sharedCap", {
        errors: tPlural("exportPreview.preflightErrors", sharedErrors),
        warnings: tPlural("exportPreview.preflightWarnings", shared.length - sharedErrors),
      });
      const box = findingsBox(cap, shared, first, close);
      box.classList.add("export-shared");
      body.appendChild(box);
    }

    const tabs: HTMLButtonElement[] = [];
    const show = (pane: Pane, focus = false): void => {
      panes.forEach((p, i) => {
        const on = p === pane;
        p.el.classList.toggle("export-pane--off", !on);
        if (!tabs[i]) return;
        tabs[i].setAttribute("aria-selected", String(on));
        tabs[i].tabIndex = on ? 0 : -1;
        if (on && focus) tabs[i].focus();
      });
      pane.draw();
      if (lights) first.highlight?.(named(pane).size > 0 ? named(pane) : null);
    };

    if (panes.length > 1) {
      const total = document.createElement("div");
      total.className = "export-total";
      total.textContent = t("exportPreview.programs", {
        count: String(panes.length),
        time: formatDuration(panes.reduce((n, p) => n + p.seconds, 0)),
        file: job.zip ?? "",
      });
      const bar = document.createElement("div");
      bar.className = "export-tabs";
      bar.setAttribute("role", "tablist");
      bar.setAttribute("aria-label", t("exportPreview.programsLabel"));
      panes.forEach((pane, i) => {
        const tab = document.createElement("button");
        tab.type = "button";
        tab.className = "export-tab";
        if (pane.errors > 0) tab.classList.add("export-tab--error");
        else if (pane.warnings > 0) tab.classList.add("export-tab--warn");
        tab.id = `export-tab-${i}`;
        tab.setAttribute("role", "tab");
        tab.textContent = tabLabel(pane);
        tab.addEventListener("click", () => show(pane));
        tab.addEventListener("keydown", (e) => {
          const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
          if (step === 0) return;
          e.preventDefault();
          show(panes[(i + step + panes.length) % panes.length], true);
        });
        pane.el.setAttribute("role", "tabpanel");
        pane.el.setAttribute("aria-labelledby", tab.id);
        tabs.push(tab);
        bar.appendChild(tab);
      });
      body.append(total, bar);
    }
    // All in one grid cell, so the window keeps the size of the longest one and the
    // tabs do not move away from under the pointer.
    const stack = document.createElement("div");
    stack.className = "export-panes";
    stack.append(...panes.map((p) => p.el));
    body.appendChild(stack);

    // The controller. Every CAM app names it where the program is saved (Vectric's
    // Save Toolpath form, Fusion's Post Process dialog); a silent default here is how
    // a GRBL machine came to be sent LinuxCNC's G5 splines.
    let controllerSelect: HTMLSelectElement | null = null;
    if (controller) {
      const c = controller;
      const row = document.createElement("div");
      row.className = "export-controller-row";
      row.title = t("machineSetup.exportControllerTip");
      const sel = document.createElement("select");
      sel.className = "unit";
      sel.id = "export-controller";
      for (const [id, label] of c.options) {
        const o = document.createElement("option");
        o.value = id;
        o.textContent = label;
        sel.appendChild(o);
      }
      sel.value = c.value;
      const lab = document.createElement("label");
      lab.htmlFor = sel.id;
      lab.textContent = t("machineSetup.exportController");
      row.append(lab, sel);
      body.appendChild(row);
      controllerSelect = sel;
    }

    // Footer.
    const ftr = document.createElement("div");
    ftr.className = "tp-dialog-footer";
    const cancelBtn = document.createElement("button");
    cancelBtn.className = "btn";
    cancelBtn.textContent = t("common.cancel");
    const okBtn = document.createElement("button");
    okBtn.className = errors > 0 ? "btn tp-danger-btn" : "btn tp-apply-btn";
    okBtn.textContent = errors > 0 ? t("preflight.exportAnyway") : t("common.export");
    const printable = panes.flatMap(({ opts, seconds }) =>
      opts.setup ? [{ opts, seconds, setup: opts.setup }] : [],
    );
    if (printable.length > 0) {
      const several = printable.length > 1;
      const printBtn = document.createElement("button");
      printBtn.className = "btn export-setup-print";
      printBtn.textContent = t(several ? "setupSheet.printAll" : "setupSheet.print");
      printBtn.title = t(several ? "setupSheet.printAllTip" : "setupSheet.printTip");
      printBtn.addEventListener("click", () => {
        printSetupSheet(
          ...printable.map(({ opts, seconds, setup }) => ({
            project: setup.project,
            part: opts.tab,
            filename: opts.filename,
            controller: controller?.options.find(([id]) => id === controller.value)?.[1],
            time: `~${formatDuration(seconds)}`,
            rows: setup.rows,
            picture: paperPicture(opts),
            findings: [
              ...cautions.map((text) => ({ text, error: false })),
              ...[...shared, ...opts.findings].map((f) => ({ text: lintMessage(f), error: f.severity === "error" })),
            ],
          })),
        );
      });
      ftr.appendChild(printBtn);
    }
    ftr.append(cancelBtn, okBtn);
    dialog.appendChild(ftr);

    let settled = false;
    function finish(result: boolean): void {
      if (settled) return;
      settled = true;
      dispose();
      backdrop.remove();
      if (lights) first.highlight?.(null);
      resolve(result);
    }
    const dispose = registerModal(backdrop, () => finish(false));

    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) finish(false);
    });
    cancelBtn.addEventListener("click", () => finish(false));
    okBtn.addEventListener("click", () => finish(true));
    controllerSelect?.addEventListener("change", () => {
      const id = controllerSelect?.value;
      if (!id || !controller) return;
      controller.onChange(id);
      finish(false);
    });

    document.body.appendChild(backdrop);
    const start = panes.find((p) => p.errors > 0) ?? panes[0];
    for (const p of panes) p.el.classList.toggle("export-pane--off", p !== start);
    if (lights && named(start).size > 0) first.highlight?.(named(start));
    // Draw after layout so the canvas has its final CSS width.
    requestAnimationFrame(() => {
      if (settled) return;
      show(start);
      okBtn.focus();
    });
  });
}
