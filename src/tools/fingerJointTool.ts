/**
 * Finger Joint tool — Vectric's Finger Joint, made live.
 *
 * Click an edge (it gets the fingers), then the edge it joins (it gets the
 * slots); the two shapes' outlines take the comb at once. The joint stays a
 * joint: drag a panel and it follows, change a width and both sides re-cut.
 *
 * On a joint:
 *   - click its edge to select it, Shift+click to add more, Esc to deselect;
 *   - click the arrow on one side to flip which side of the line it keeps;
 *   - drag the handles on the selected joint for the border, finger and gap;
 *   - right-click for Swap Sides, Reverse Direction, Select All, Copy Settings
 *     to All Selected, Bake and Remove; Delete removes.
 *
 * The form (ui/fingerJointPanel) edits the selected joints, or with none
 * selected the settings the next joint is made with.
 */

import { loadLibrary } from "../cam/toolLibrary";
import type { CAMOperation } from "../cam/types";
import { distToSegment } from "../core/geom";
import { formatLengthWithUnit } from "../core/units";
import { dist, type Vec2 } from "../core/vec2";
import { addJointCutOut, jointParts } from "../generators/jointCutOut";
import { t, tPlural } from "../i18n";
import type { CADDocument } from "../model/document";
import { RectEntity } from "../model/entities";
import { type FingerJointDef, type FingerJointSettings, fingerLayout, jointSettingsOf } from "../model/fingerJoint";
import {
  type AddJointRefusal,
  addJoint,
  applySettings,
  bakeJoints,
  type JointableEdge,
  jointableEdges,
  jointRefusal,
  removeJoints,
  reverseDirection,
  swapSides,
  toggleKeep,
} from "../model/fingerJointEdit";
import { resolveJointEdge } from "../model/fingerJointSync";
import type { ContextMenuEntry } from "../ui/contextMenu";
import { type FingerJointAction, FingerJointPanel, loadJointSettings, saveJointSettings } from "../ui/fingerJointPanel";
import { jointReasonText } from "../ui/lintMessages";
import type { PreviewShape } from "../view/overlay";
import { ICONS } from "./icons";
import type { Tool, ToolContext, ToolOverlay, ToolPointerEvent } from "./tool";

/** Pick distance from an edge, handle or arrow, in screen px. */
const PICK_PX = 8;
/** Keep-arrow size, in screen px. */
const ARROW_PX = 9;
/** Handle half-size, in screen px. */
const HANDLE_PX = 4;

type HandleKind = "border" | "finger" | "gap";

interface Handle {
  kind: HandleKind;
  pos: Vec2;
  /** Along-edge distance the value is measured from. */
  origin: number;
}

interface Arrow {
  jointId: string;
  side: "a" | "b";
  tip: Vec2;
  base1: Vec2;
  base2: Vec2;
}

/** A side's edge ends and the unit normal pointing INTO its shape, or null if it cannot be found. */
function sideGeometry(doc: CADDocument, j: FingerJointDef, side: "a" | "b") {
  const r = resolveJointEdge(doc.entities, j[side]);
  if (typeof r === "string") return null;
  const ring = r.ent instanceof RectEntity ? r.ent.corners() : r.ent.points;
  let area2 = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    area2 += p.x * q.y - q.x * p.y;
  }
  const L = dist(r.a, r.b);
  const u = { x: (r.b.x - r.a.x) / L, y: (r.b.y - r.a.y) / L };
  const left = { x: -u.y, y: u.x };
  const inward = area2 > 0 ? left : { x: -left.x, y: -left.y };
  return { a: r.a, b: r.b, L, u, inward };
}

const REFUSAL_KEY: Record<AddJointRefusal, string> = {
  "same-edge": "fingerJoint.refuseSameEdge",
  "same-shape": "fingerJoint.refuseSameShape",
  "edge-taken": "fingerJoint.refuseTaken",
  "length-mismatch": "fingerJoint.refuseLength",
  "shaped-corner": "fingerJoint.refuseShaped",
  "not-an-edge": "fingerJoint.refuseNotEdge",
};

export class FingerJointTool implements Tool {
  readonly id = "fingerJoint";
  readonly label = "Finger Joint";
  readonly icon = ICONS.fingerJoint;

  private panel: FingerJointPanel | null = null;
  /** Settings for the NEXT joint — the form's values with nothing selected. */
  private settings: FingerJointSettings | null = null;
  /** Selected joint ids, in the order they were picked: the first is the one the form shows. */
  private selected: string[] = [];
  /** The fingers edge, picked and waiting for its partner. */
  private pendingA: JointableEdge | null = null;
  private hoverEdge: JointableEdge | null = null;
  private hoverArrow: Arrow | null = null;
  private hoverHandle: Handle | null = null;
  private drag: { handle: Handle; geo: NonNullable<ReturnType<typeof sideGeometry>>; value: number } | null = null;
  private ctx: ToolContext | null = null;
  private stopWatching: (() => void) | null = null;

  onActivate(ctx: ToolContext): void {
    this.ctx = ctx;
    // Entities selected in the Select tool would be what Delete deletes; here
    // Delete removes joints, so start with nothing else selected.
    if (ctx.doc.selected.length > 0) {
      ctx.doc.clearSelection();
      ctx.doc.emitChange();
    }
    this.settings = loadJointSettings(
      ctx.doc.displayUnit,
      ctx.doc.stockThickness,
      ctx.doc.fitAllowance,
    );
    this.panel = new FingerJointPanel(
      {
        unit: () => ctx.doc.displayUnit,
        stockThickness: () => ctx.doc.stockThickness,
        fitAllowance: () => ctx.doc.fitAllowance,
        onChange: (s) => this.onFormChange(s),
        onAction: (a) => this.onAction(a),
      },
      this.settings,
    );
    // With one joint in the drawing, it is the one the form is opened for. Left unpicked,
    // the form would take every change for the next joint and leave this one as it was.
    const [only, ...others] = ctx.doc.fingerJoints;
    if (only && others.length === 0 && jointableEdges(ctx.doc).some((e) => e.jointId === only.id)) {
      this.selected = [only.id];
      ctx.requestRender();
    }
    this.refreshPanel();
    // The form stays open beside the toolpath list: a toolpath deleted there, or an
    // undo, changes what it has to offer.
    this.stopWatching = ctx.doc.onChange(() => this.refreshPanel());
  }

  onDeactivate(): void {
    this.stopWatching?.();
    this.stopWatching = null;
    this.panel?.close();
    this.panel = null;
    this.selected = [];
    this.pendingA = null;
    this.drag = null;
    this.ctx = null;
  }

  cancel(ctx: ToolContext): void {
    this.drag = null;
    if (this.pendingA) {
      this.pendingA = null;
      this.refreshPanel();
    }
    ctx.requestRender();
  }

  // --- input ---------------------------------------------------------------

  onPointerMove(e: ToolPointerEvent, ctx: ToolContext): void {
    if (this.drag) {
      this.dragTo(e.worldRaw, ctx);
      return;
    }
    this.updateHover(e.worldRaw, ctx);
    ctx.requestRender();
  }

  onPointerDown(e: ToolPointerEvent, ctx: ToolContext): void {
    if (e.button !== 0) return;
    this.updateHover(e.worldRaw, ctx);
    const doc = ctx.doc;

    if (this.hoverHandle) {
      const j = this.primary(doc);
      const geo = j && sideGeometry(doc, j, "a");
      if (j && geo) {
        ctx.pushHistory();
        this.drag = { handle: this.hoverHandle, geo, value: this.handleValue(j, this.hoverHandle.kind) };
        return;
      }
    }
    if (this.hoverArrow) {
      ctx.pushHistory();
      toggleKeep(doc, this.hoverArrow.jointId, this.hoverArrow.side);
      this.changed(ctx);
      return;
    }
    const edge = this.hoverEdge;
    if (!edge) {
      // Empty canvas: let go of everything.
      this.pendingA = null;
      this.selected = [];
      this.refreshPanel();
      ctx.requestRender();
      return;
    }
    if (edge.jointId) {
      this.pendingA = null;
      if (e.shiftKey) {
        const at = this.selected.indexOf(edge.jointId);
        if (at >= 0) this.selected.splice(at, 1);
        else this.selected.push(edge.jointId);
      } else {
        this.selected = [edge.jointId];
      }
      this.refreshPanel();
      ctx.requestRender();
      return;
    }
    if (!this.pendingA) {
      this.pendingA = edge;
      this.selected = [];
      this.refreshPanel();
      ctx.requestRender();
      return;
    }
    const refused = jointRefusal(doc, this.pendingA.ref, edge.ref);
    if (refused) {
      ctx.notify(t(REFUSAL_KEY[refused] as never));
      return; // keep the first pick: the next click can try another partner
    }
    ctx.pushHistory();
    const r = addJoint(doc, this.settings ?? loadJointSettings(doc.displayUnit, doc.stockThickness, doc.fitAllowance), this.pendingA.ref, edge.ref);
    this.pendingA = null;
    if ("joint" in r) this.selected = [r.joint.id];
    this.changed(ctx);
  }

  onPointerUp(_e: ToolPointerEvent, ctx: ToolContext): void {
    if (!this.drag) return;
    this.drag = null;
    const j = this.primary(ctx.doc);
    if (j) saveJointSettings(j);
    this.changed(ctx);
  }

  onKeyDown(e: KeyboardEvent, ctx: ToolContext): void {
    if (e.key === "Escape") {
      // A pending first pick is cancel()'s to drop (the app calls it next);
      // with none, Esc lets go of the selection — Vectric's deselect.
      if (!this.pendingA && this.selected.length > 0) {
        this.selected = [];
        this.refreshPanel();
        ctx.requestRender();
      }
      return;
    }
    if ((e.key === "Delete" || e.key === "Backspace") && this.liveSelection(ctx.doc).length > 0) {
      e.preventDefault();
      this.onAction("remove");
    }
  }

  contextMenu(e: ToolPointerEvent, ctx: ToolContext): ContextMenuEntry[] | null {
    this.updateHover(e.worldRaw, ctx);
    if (this.pendingA) return null; // right-click abandons the half-made joint
    const under = this.hoverEdge?.jointId ?? null;
    if (under && !this.selected.includes(under)) {
      this.selected = [under];
      this.refreshPanel();
    }
    const n = this.liveSelection(ctx.doc).length;
    if (n === 0 && ctx.doc.fingerJoints.length === 0) return null;
    return [
      { label: t("fingerJoint.swapSides"), enabled: n > 0, onClick: () => this.onAction("swap") },
      { label: t("fingerJoint.reverse"), enabled: n > 0, onClick: () => this.onAction("reverse") },
      "sep",
      {
        label: t("fingerJoint.selectAll"),
        enabled: ctx.doc.fingerJoints.length > 0,
        onClick: () => {
          this.selected = ctx.doc.fingerJoints.map((j) => j.id);
          this.refreshPanel();
          ctx.requestRender();
        },
      },
      {
        label: t("fingerJoint.copySettings"),
        enabled: n > 1,
        onClick: () => {
          const from = this.primary(ctx.doc);
          if (!from) return;
          ctx.pushHistory();
          applySettings(ctx.doc, this.selected, from);
          this.changed(ctx);
        },
      },
      "sep",
      { label: t("fingerJoint.bake"), enabled: n > 0, onClick: () => this.onAction("bake") },
      { label: t("fingerJoint.remove"), shortcut: "Del", enabled: n > 0, onClick: () => this.onAction("remove") },
    ];
  }

  // --- the form ------------------------------------------------------------

  private onFormChange(s: FingerJointSettings): void {
    const ctx = this.ctx;
    if (!ctx) return;
    this.settings = jointSettingsOf(s);
    const ids = this.liveSelection(ctx.doc);
    if (ids.length === 0) {
      this.refreshPanel();
      ctx.requestRender();
      return;
    }
    ctx.pushHistory();
    applySettings(ctx.doc, ids, s);
    this.changed(ctx);
  }

  private onAction(a: FingerJointAction): void {
    const ctx = this.ctx;
    if (!ctx) return;
    if (a === "close") {
      ctx.activateTool("select");
      return;
    }
    const ids = this.liveSelection(ctx.doc);
    if (ids.length === 0) return;
    if (a === "cutOut") {
      this.cutOut(ctx, ids);
      return;
    }
    ctx.pushHistory();
    if (a === "swap") swapSides(ctx.doc, ids);
    else if (a === "reverse") reverseDirection(ctx.doc, ids);
    else if (a === "remove") {
      removeJoints(ctx.doc, ids);
      this.selected = [];
    } else if (a === "bake") {
      const r = bakeJoints(ctx.doc, ids);
      this.selected = [];
      ctx.notify(
        r.droppedAnchors > 0
          ? t("fingerJoint.bakedDropped", { joints: r.joints, shapes: r.shapes, anchors: r.droppedAnchors })
          : tPlural("fingerJoint.baked", r.joints, { joints: r.joints, shapes: r.shapes }),
      );
    }
    this.changed(ctx);
  }

  /** Add the toolpath that cuts these joints' parts free. It opens and edits like any other. */
  private cutOut(ctx: ToolContext, ids: readonly string[]): void {
    const doc = ctx.doc;
    const uncut = jointParts(doc, ids)?.uncut ?? [];
    if (uncut.length === 0) return;
    ctx.pushHistory();
    const taken = new Set(doc.operations.map((o) => o.name));
    const base = t("fingerJoint.cutOutName");
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base} ${n}`;
    const op = addJointCutOut(doc, uncut, name, loadLibrary());
    if (!op) return;
    this.changed(ctx);
    const cutter = this.cutterOf(doc, op);
    ctx.notify(
      op.toolId
        ? t("fingerJoint.cutOutAdded", { name, tool: cutter })
        : t("fingerJoint.cutOutNoTool", { name, diameter: cutter }),
    );
  }

  /** The bit a toolpath runs, as its user knows it: by name, or by size when it has none. */
  private cutterOf(doc: CADDocument, op: CAMOperation): string {
    return (
      doc.tools.find((d) => d.id === op.toolId)?.name ?? formatLengthWithUnit(op.diameter, doc.displayUnit)
    );
  }

  /** After any edit: tell the app (toolpaths, dirty state), refresh the form, redraw. */
  private changed(ctx: ToolContext): void {
    ctx.doc.emitChange();
    this.refreshPanel();
    ctx.requestRender();
  }

  private liveSelection(doc: CADDocument): string[] {
    // Undo can take a selected joint away under us.
    const live = new Set(doc.fingerJoints.map((j) => j.id));
    this.selected = this.selected.filter((id) => live.has(id));
    return this.selected;
  }

  private primary(doc: CADDocument): FingerJointDef | null {
    const id = this.liveSelection(doc)[0];
    return doc.fingerJoints.find((j) => j.id === id) ?? null;
  }

  private refreshPanel(): void {
    const ctx = this.ctx;
    const panel = this.panel;
    if (!ctx || !panel) return;
    const doc = ctx.doc;
    const n = this.liveSelection(doc).length;
    panel.setSelected(n);
    const parts = jointParts(doc, this.selected);
    panel.setCutOut(parts && { parts: parts.uncut.length, cutBy: parts.cutBy.map((o) => `${o.name} (${this.cutterOf(doc, o)})`) });
    const j = this.primary(doc);
    if (j) {
      panel.setSettings(j);
      const problem = jointReasonText(doc, j);
      if (problem) {
        panel.setStatus(problem, true);
      } else {
        panel.setStatus(tPlural("fingerJoint.statusSelected", n, { n }));
      }
      return;
    }
    if (this.settings) panel.setSettings(this.settings);
    const first = doc.fingerJoints.length > 0 ? t("fingerJoint.statusPickAOrJoint") : t("fingerJoint.statusPickA");
    panel.setStatus(this.pendingA ? t("fingerJoint.statusPickB") : first);
  }

  // --- picking ---------------------------------------------------------------

  private updateHover(p: Vec2, ctx: ToolContext): void {
    const band = PICK_PX / ctx.view.scale;
    this.hoverHandle = null;
    this.hoverArrow = null;
    this.hoverEdge = null;
    for (const h of this.handles(ctx)) {
      if (dist(p, h.pos) <= band) {
        this.hoverHandle = h;
        return;
      }
    }
    for (const a of this.arrows(ctx)) {
      const c = { x: (a.tip.x + a.base1.x + a.base2.x) / 3, y: (a.tip.y + a.base1.y + a.base2.y) / 3 };
      if (dist(p, c) <= band) {
        this.hoverArrow = a;
        return;
      }
    }
    let best = band;
    for (const e of jointableEdges(ctx.doc)) {
      const d = distToSegment(p, e.a, e.b);
      // A joint's edge wins a tie with a plain one: it is what the user can see.
      if (d < best || (d === best && e.jointId)) {
        best = d;
        this.hoverEdge = e;
      }
    }
  }

  private handleValue(j: FingerJointSettings, kind: HandleKind): number {
    return kind === "border" ? j.borderW : kind === "finger" ? j.fingerW : j.gapW;
  }

  /** The primary selected joint's handles, on its fingers side. */
  private handles(ctx: ToolContext): Handle[] {
    const j = this.primary(ctx.doc);
    if (!j || ctx.doc.fingerJointProblems.has(j.id)) return [];
    const geo = sideGeometry(ctx.doc, j, "a");
    if (!geo) return [];
    const lay = fingerLayout(geo.L, j, Math.max(geo.L, sideGeometry(ctx.doc, j, "b")?.L ?? 0));
    if (!lay) return [];
    const at = (s: number) => ({ x: geo.a.x + geo.u.x * s, y: geo.a.y + geo.u.y * s });
    return [
      { kind: "border", pos: at(j.borderW), origin: 0 },
      { kind: "finger", pos: at(lay.first + j.fingerW), origin: lay.first },
      { kind: "gap", pos: at(lay.first + j.fingerW + j.gapW), origin: lay.first + j.fingerW },
    ];
  }

  /**
   * One arrow per built side, at the middle of its drawn edge, pointing the way
   * the comb is cut from the line: into the shape when the line is kept as the
   * outside, out of it when the line is the joint's base.
   */
  private arrows(ctx: ToolContext): Arrow[] {
    const doc = ctx.doc;
    const s = ARROW_PX / ctx.view.scale;
    const out: Arrow[] = [];
    for (const j of doc.fingerJoints) {
      if (doc.fingerJointProblems.has(j.id)) continue;
      for (const side of ["a", "b"] as const) {
        const g = sideGeometry(doc, j, side);
        if (!g) continue;
        const sign = j[side].keep === "inside" ? -1 : 1;
        const n = { x: g.inward.x * sign, y: g.inward.y * sign };
        // Sits just off the line on the side it points away from, clear of the comb.
        const mid = { x: (g.a.x + g.b.x) / 2 - n.x * s * 1.6, y: (g.a.y + g.b.y) / 2 - n.y * s * 1.6 };
        out.push({
          jointId: j.id,
          side,
          tip: { x: mid.x + n.x * s, y: mid.y + n.y * s },
          base1: { x: mid.x + g.u.x * s * 0.7, y: mid.y + g.u.y * s * 0.7 },
          base2: { x: mid.x - g.u.x * s * 0.7, y: mid.y - g.u.y * s * 0.7 },
        });
      }
    }
    return out;
  }

  private dragTo(p: Vec2, ctx: ToolContext): void {
    const d = this.drag;
    if (!d) return;
    const along = (p.x - d.geo.a.x) * d.geo.u.x + (p.y - d.geo.a.y) * d.geo.u.y;
    const min = d.handle.kind === "border" ? 0 : 0.1;
    const v = Math.max(min, Math.min(d.geo.L / 2, along - d.handle.origin));
    d.value = v;
    const ids = this.liveSelection(ctx.doc);
    const j = this.primary(ctx.doc);
    if (!j) return;
    const s = jointSettingsOf(j);
    if (d.handle.kind === "border") s.borderW = v;
    else if (d.handle.kind === "finger") s.fingerW = v;
    else s.gapW = v;
    applySettings(ctx.doc, ids, s);
    this.panel?.setSettings(s);
    ctx.requestRender();
  }

  // --- drawing ---------------------------------------------------------------

  getOverlay(ctx: ToolContext): ToolOverlay {
    const doc = ctx.doc;
    const previews: PreviewShape[] = [];
    const sel = new Set(this.liveSelection(doc));
    for (const j of doc.fingerJoints) {
      const broken = doc.fingerJointProblems.has(j.id);
      for (const side of ["a", "b"] as const) {
        const g = sideGeometry(doc, j, side);
        if (!g) continue;
        // The original line, faded, behind the comb that replaced it.
        previews.push({ kind: "line", a: g.a, b: g.b, tone: sel.has(j.id) ? "active" : broken ? "hot" : "faded" });
      }
    }
    for (const a of this.arrows(ctx)) {
      const on = sel.has(a.jointId) || a === this.hoverArrow;
      previews.push({
        kind: "polyline",
        points: [a.tip, a.base1, a.base2],
        closed: true,
        fill: true,
        tone: a === this.hoverArrow ? "hot" : on ? "active" : "faded",
      });
    }
    if (this.pendingA) {
      previews.push({ kind: "line", a: this.pendingA.a, b: this.pendingA.b, tone: "active" });
    }
    if (this.hoverEdge && !this.hoverHandle && !this.hoverArrow && !this.drag) {
      previews.push({ kind: "line", a: this.hoverEdge.a, b: this.hoverEdge.b, tone: "hot" });
      if (this.pendingA && !this.hoverEdge.jointId) {
        const lenA = dist(this.pendingA.a, this.pendingA.b);
        const lenB = dist(this.hoverEdge.a, this.hoverEdge.b);
        if (Math.abs(lenA - lenB) > 1e-3 && this.pendingA.ref.entityId !== this.hoverEdge.ref.entityId) {
          const m = { x: (this.hoverEdge.a.x + this.hoverEdge.b.x) / 2, y: (this.hoverEdge.a.y + this.hoverEdge.b.y) / 2 };
          previews.push({
            kind: "text",
            pos: m,
            text: t("fingerJoint.lengthDiffers", {
              a: formatLengthWithUnit(lenA, doc.displayUnit),
              b: formatLengthWithUnit(lenB, doc.displayUnit),
            }),
          });
        }
      }
    }
    const hs = PICK_PX > 0 ? HANDLE_PX / ctx.view.scale : 0;
    for (const h of this.handles(ctx)) {
      const hot = h === this.hoverHandle || h.kind === this.drag?.handle.kind;
      previews.push({
        kind: "polyline",
        points: [
          { x: h.pos.x - hs, y: h.pos.y - hs },
          { x: h.pos.x + hs, y: h.pos.y - hs },
          { x: h.pos.x + hs, y: h.pos.y + hs },
          { x: h.pos.x - hs, y: h.pos.y + hs },
        ],
        closed: true,
        fill: true,
        tone: hot ? "hot" : "active",
      });
      if (hot) {
        const label =
          h.kind === "border"
            ? t("fingerJoint.borderWidth")
            : h.kind === "finger"
              ? t("fingerJoint.fingerWidth")
              : t("fingerJoint.gapWidth");
        const j = this.primary(doc);
        if (j) {
          previews.push({
            kind: "text",
            pos: h.pos,
            text: `${label} ${formatLengthWithUnit(this.handleValue(j, h.kind), doc.displayUnit)}`,
          });
        }
      }
    }
    return { previews, selectionRect: null };
  }
}
