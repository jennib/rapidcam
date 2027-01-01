/**
 * Pen tool — draws a {@link PolyBezierEntity}: a chain of cubics with smooth
 * joints (#248).
 *
 *   click                → a CORNER node
 *   click and DRAG       → a SMOOTH node, the drag pulling its handles out
 *   Alt-click a node     → toggle it corner ↔ smooth
 *   Alt-DRAG             → place only the OUT handle (break the pair)
 *   click the first node → close and finish
 *   Enter / double-click → finish open
 *   Backspace            → drop the last node
 *   Escape               → cancel
 *
 * That press-drag-release is the pen gesture in Illustrator, Inkscape, Affinity
 * and Figma alike, and it is what lets a smooth node and its handles be placed
 * in one movement rather than in two passes.
 *
 * This app already distinguishes a click from a drag in two ways, and the pen
 * is a third: `dragDraw.ts` makes a drag reach the SAME result as a second
 * click, faster; fillet and chamfer make a click ask for a typed value and a
 * drag set it by hand — two routes to one number. Here the two gestures produce
 * different GEOMETRY: a corner node or a smooth one. Nothing else in the app
 * does that, so do not "simplify" the two paths into one.
 *
 * Named "Pen" rather than "Spline" for what it does, not for what its name
 * would suggest: `Bezier` already exists here for a single cubic, so a "Spline"
 * beside it would read as a different KIND of curve. AutoCAD's SPLINE offers
 * both fit points and control vertices, and Fusion's fit-point spline
 * interpolates through its points — neither is this gesture. This is the tool
 * for a curve with JOINTS.
 *
 * Type to Draw applies to the CHORD between knots, exactly as on the polyline:
 * a Length/Angle pair opens after each node for the one about to be placed, and
 * a typed node is a corner (drag is how a handle gets pulled, and there is no
 * dimension a drawing puts on a control arm — see bezierTool.ts).
 *
 * NOT here, deliberately, and filed rather than implied: inserting or deleting
 * a node MID-GESTURE (#258). The three node commands — insert, delete, toggle —
 * did ship as context-menu rows, and Alt-click now toggles one while drawing;
 * but insert and delete need a position and a selection the pen does not carry,
 * so those two stay menu-only.
 */

import {
  type AlignmentGuide,
  extractAlignmentTargets,
  resolvePointAlignment,
} from "../core/alignmentGuides";
import { typedLength } from "../core/inchFormula";
import { parseAngle } from "../core/units";
import { dist, distSq, type Vec2 } from "../core/vec2";
import { t } from "../i18n";
import { snapAngleSteps } from "../input/snapping";
import { PolyBezierEntity, type SnapPoint } from "../model/entities";
import { type BezierNode, bezierNode, cornerNode, nodeKey, smoothNode } from "../model/polyBezier";
import type { PreviewShape } from "../view/overlay";
import { ICONS } from "./icons";
import { autoJoin } from "./lineTool";
import type { Tool, ToolContext, ToolOverlay, ToolPointerEvent } from "./tool";

/**
 * How far the pointer must travel before a press counts as a handle pull, in
 * screen px. Below it the node stays a corner, so an ordinary click with a
 * shaky hand does not quietly round the joint.
 */
const PULL_THRESHOLD_PX = 3;

/** The Shift-modifier step for a handle pull, in radians: 45°. */
const PULL_STEP_RAD = Math.PI / 4;

export class PenTool implements Tool {
  readonly id = "pen";
  readonly label = "Pen";
  readonly icon = ICONS.pen;

  private nodes: BezierNode[] = [];
  private snaps: (SnapPoint | null)[] = [];
  private cursor: Vec2 = { x: 0, y: 0 };
  /** The node being handle-pulled by the press in progress, or null. */
  private pulling: BezierNode | null = null;
  private pressScreen: Vec2 | null = null;
  /** Type-to-draw overrides for the chord in progress, in mm and radians CCW. */
  private typedLen: number | null = null;
  private typedAngle: number | null = null;
  private nextNodeId = 1;
  private alignmentGuides: AlignmentGuide[] = [];

  onPointerDown(e: ToolPointerEvent, ctx: ToolContext): void {
    if (e.button !== 0) return;
    const prev = this.nodes[this.nodes.length - 1];
    const extra = this.nodes.map((n) => n.pos);
    const targets = extractAlignmentTargets(
      ctx.doc,
      undefined,
      extra.length > 0 ? extra : undefined,
    );
    const aligned = resolvePointAlignment(
      e.worldRaw,
      e.world,
      e.snap,
      targets,
      ctx.view,
      e.ctrlKey,
    );
    const pos = aligned.pos;

    const typed = prev != null && (this.typedLen !== null || this.typedAngle !== null);
    // A typed knot is already exact; snapping it would move it off the length
    // or angle that was asked for.
    const world = typed ? this.nextPoint(pos) : pos;

    if (prev && distSq(prev.pos, world) < 1e-9) return; // ignore the duplicate of a double-click

    // Alt-click converts the node under the cursor instead of placing a new one
    // — and instead of closing, when it is the first node. `smoothNode`/`cornerNode`
    // are the SAME rule the context-menu commands use, so the two cannot drift.
    if (e.altKey && !typed && this.nodes.length > 0) {
      const tol = ctx.view.toWorldLen(8);
      const idx = this.nodes.findIndex((n) => dist(n.pos, world) <= tol);
      if (idx >= 0) {
        if (this.nodes[idx].smooth) cornerNode(this.nodes, idx);
        else smoothNode(this.nodes, false, idx);
        ctx.requestRender();
        return;
      }
    }

    // Clicking the first knot closes the chain. A node placed with a drag
    // already has its in-handle pulled out, so closing onto one closes SMOOTHLY
    // with no extra gesture.
    if (this.nodes.length >= 2 && !typed) {
      const tol = ctx.view.toWorldLen(8);
      if (dist(this.nodes[0].pos, world) <= tol) {
        this.finish(ctx, true);
        return;
      }
    }

    const n = this.addNode(world, typed ? null : (e.snap ?? null));
    if (!typed) {
      // Arm the pull. It becomes a real one only once the pointer moves —
      // see PULL_THRESHOLD_PX.
      this.pulling = n;
      this.pressScreen = e.screen;
    } else {
      this.armFields(world, ctx);
    }
    this.cursor = world;
    this.alignmentGuides = [];
    ctx.requestRender();
  }

  onPointerMove(e: ToolPointerEvent, ctx: ToolContext): void {
    if (this.pulling && this.pressScreen) {
      this.cursor = e.world;
      this.alignmentGuides = [];
      if (dist(e.screen, this.pressScreen) >= PULL_THRESHOLD_PX) {
        const n = this.pulling;
        const raw = e.shiftKey ? snapAngleSteps(n.pos, e.worldRaw, PULL_STEP_RAD) : e.worldRaw;
        if (e.altKey) {
          n.smooth = false;
          n.outH = { x: raw.x, y: raw.y };
        } else {
          n.smooth = true;
          n.outH = { x: raw.x, y: raw.y };
          n.inH = { x: 2 * n.pos.x - n.outH.x, y: 2 * n.pos.y - n.outH.y };
        }
      }
      ctx.requestRender();
      return;
    }
    const extra = this.nodes.map((n) => n.pos);
    const targets = extractAlignmentTargets(
      ctx.doc,
      undefined,
      extra.length > 0 ? extra : undefined,
    );
    const aligned = resolvePointAlignment(
      e.worldRaw,
      e.world,
      e.snap,
      targets,
      ctx.view,
      e.ctrlKey,
    );
    this.alignmentGuides = aligned.guides;
    this.cursor = aligned.pos;
    ctx.requestRender();
  }

  onPointerUp(_e: ToolPointerEvent, ctx: ToolContext): void {
    if (!this.pulling) return;
    const at = this.pulling.pos;
    this.pulling = null;
    this.pressScreen = null;
    // Only now — a field armed on pointer-DOWN would be competing with the
    // handle pull for the same gesture.
    this.armFields(at, ctx);
  }

  onDoubleClick(_e: ToolPointerEvent, ctx: ToolContext): void {
    this.finish(ctx, false);
  }

  onKeyDown(e: KeyboardEvent, ctx: ToolContext): void {
    if (e.key === "Enter") this.finish(ctx, false);
    else if (e.key === "Escape") this.cancel(ctx);
    else if (e.key === "Backspace") this.dropLastNode(ctx);
  }

  cancel(ctx: ToolContext): void {
    ctx.closeTypeToDraw();
    this.nodes = [];
    this.snaps = [];
    this.pulling = null;
    this.pressScreen = null;
    this.typedLen = null;
    this.typedAngle = null;
    this.alignmentGuides = [];
    ctx.setHint(null);
    ctx.requestRender();
  }

  getOverlay(): ToolOverlay {
    if (this.nodes.length === 0) {
      return {
        previews: [],
        selectionRect: null,
        alignmentGuides: this.alignmentGuides.length > 0 ? this.alignmentGuides : null,
      };
    }
    const previews: PreviewShape[] = [];

    // Every settled segment, as the real cubic it will become.
    for (let i = 0; i < this.nodes.length - 1; i++) {
      const a = this.nodes[i];
      const b = this.nodes[i + 1];
      previews.push({ kind: "bezier", p0: a.pos, p1: a.outH, p2: b.inH, p3: b.pos });
    }

    const last = this.nodes[this.nodes.length - 1];
    if (this.pulling) {
      // Mid-pull: show both arms of the node being shaped, so the handle
      // lengths are visible while they are being set rather than after.
      previews.push({ kind: "line", a: last.pos, b: last.outH });
      previews.push({ kind: "line", a: last.pos, b: last.inH });
    } else {
      // The segment about to be drawn. Its far end has no in-handle yet, so it
      // arrives straight — which is exactly what it will look like if the next
      // click is a plain one.
      const to = this.nextPoint(this.cursor);
      previews.push({ kind: "bezier", p0: last.pos, p1: last.outH, p2: to, p3: to });
    }

    for (const n of this.nodes) previews.push({ kind: "point", pos: n.pos });
    return {
      previews,
      selectionRect: null,
      alignmentGuides: this.alignmentGuides.length > 0 ? this.alignmentGuides : null,
    };
  }

  /** Add a node at `world`, as a corner until a pull says otherwise. */
  private addNode(world: Vec2, snap: SnapPoint | null): BezierNode {
    const n = bezierNode(String(this.nextNodeId++), world, false);
    this.nodes.push(n);
    this.snaps.push(snap);
    return n;
  }

  /**
   * Where the chord in progress ends, honouring whichever fields are filled in.
   * Single source of truth for the preview and both commit paths.
   */
  private nextPoint(cursorWorld: Vec2): Vec2 {
    const prev = this.nodes[this.nodes.length - 1];
    if (!prev || (this.typedLen === null && this.typedAngle === null)) return cursorWorld;
    const dx = cursorWorld.x - prev.pos.x;
    const dy = cursorWorld.y - prev.pos.y;
    const d = Math.hypot(dx, dy);
    const len = this.typedLen ?? d;
    const ang = this.typedAngle ?? (d > 1e-9 ? Math.atan2(dy, dx) : 0);
    return { x: prev.pos.x + len * Math.cos(ang), y: prev.pos.y + len * Math.sin(ang) };
  }

  /** Put a fresh, empty Length/Angle pair at `at` — the node the next chord leaves. */
  private armFields(at: Vec2, ctx: ToolContext): void {
    ctx.closeTypeToDraw();
    this.typedLen = null;
    this.typedAngle = null;
    ctx.setHint(t("toolMsgs.penNext"));
    ctx.openTypeToDraw(
      at,
      [
        { placeholder: t("toolMsgs.lengthUnit", { unit: ctx.doc.displayUnit }) },
        { placeholder: t("toolMsgs.angleDeg") },
      ],
      {
        onCommit: (raws) => this.commitByText(raws, ctx),
        onCancel: () => this.cancel(ctx),
        onChange: (raws) => {
          this.readTyped(raws, ctx);
          ctx.requestRender();
        },
        // The fields hold focus from the first node on, so without this the
        // tool's own Backspace — step back a node — would be unreachable.
        onEmptyBackspace: () => this.dropLastNode(ctx),
      },
    );
    ctx.requestRender();
  }

  /** Step back one node, re-arming against the one that is now last. */
  private dropLastNode(ctx: ToolContext): void {
    this.nodes.pop();
    this.snaps.pop();
    const prev = this.nodes[this.nodes.length - 1];
    if (!prev) {
      this.cancel(ctx);
      return;
    }
    this.armFields(prev.pos, ctx);
  }

  /** Parse both fields; a blank or bad field is null (= follow the cursor). */
  private readTyped(raws: string[], ctx: ToolContext): void {
    const len = typedLength((raws[0] ?? "").trim(), ctx.doc.displayUnit);
    const ang = parseAngle((raws[1] ?? "").trim());
    this.typedLen = len !== null && len > 1e-6 ? len : null;
    this.typedAngle = ang;
  }

  private commitByText(raws: string[], ctx: ToolContext): boolean {
    const lenStr = (raws[0] ?? "").trim();
    const angStr = (raws[1] ?? "").trim();
    // Enter on empty fields means what Enter has always meant here: finish.
    // Without this the fields would swallow the tool's own finish key.
    if (!lenStr && !angStr) {
      this.finish(ctx, false);
      return true;
    }
    // Re-read rather than trust what onChange cached: a paste, or a fast typist
    // hitting Enter, can commit before an input event has fired.
    this.readTyped(raws, ctx);
    if (lenStr && this.typedLen === null) return false;
    if (angStr && this.typedAngle === null) return false;

    const next = this.nextPoint(this.cursor);
    const prev = this.nodes[this.nodes.length - 1];
    if (prev && distSq(prev.pos, next) < 1e-9) return false;
    this.addNode(next, null);
    this.armFields(next, ctx);
    return true;
  }

  private finish(ctx: ToolContext, closed: boolean): void {
    ctx.closeTypeToDraw();
    this.typedLen = null;
    this.typedAngle = null;
    if (this.nodes.length >= 2) {
      ctx.pushHistory();
      const ent = new PolyBezierEntity(this.nodes, closed);
      ent.isConstruction = ctx.doc.isConstructionMode;
      ctx.doc.addSelected(ent);
      // The entity copies its nodes, so the ids to constrain are the copies'.
      for (let i = 0; i < this.snaps.length && i < ent.nodes.length; i++) {
        autoJoin(ctx, ent.id, nodeKey(ent.nodes[i].id), this.snaps[i]);
      }
      ctx.solve();
    }
    this.nodes = [];
    this.snaps = [];
    this.pulling = null;
    this.pressScreen = null;
    this.alignmentGuides = [];
    ctx.setHint(null);
    ctx.requestRender();
  }
}
