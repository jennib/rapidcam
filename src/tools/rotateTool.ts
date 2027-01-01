import { type Vec2, dist } from "../core/vec2";
import {
  applyRotate,
  dragRotation,
  editingBlockOf,
  rotateBlock,
  rotationReadout,
  selectionBounds,
  singleBlockOf,
  getRectanglePolygon,
} from "../core/transform";
import { pickAdded, picks } from "../generators/addedShapes";
import type { DocSnapshot } from "../model/document";
import type { Tool, ToolContext, ToolPointerEvent, ToolOverlay } from "./tool";
import type { TransformBox, TransformHandle } from "../view/overlay";
import { ICONS } from "./icons";

export class RotateTool implements Tool {
  readonly id = "rotate";
  readonly label = "Rotate";
  readonly icon = ICONS.rotate;

  private mode: "idle" | "maybeSelect" | "dragRotate" | "marquee" = "idle";
  private downScreen: Vec2 = { x: 0, y: 0 };
  private dragStartWorld: Vec2 = { x: 0, y: 0 };
  private dragSnapshot: DocSnapshot | null = null;
  private originalBounds: { min: Vec2; max: Vec2 } | null = null;

  private marqueeStart: Vec2 = { x: 0, y: 0 };
  private marqueeEnd: Vec2 = { x: 0, y: 0 };
  private currentTransformBox: TransformBox | null = null;

  private updateTransformBox(ctx: ToolContext): void {
    const sel = ctx.doc.movableSelection;
    if (sel.length === 0) {
      this.currentTransformBox = null;
      return;
    }

    // Special case for a single line: no box, just handles at endpoints
    if (sel.length === 1 && sel[0].type === "line") {
      const line = sel[0] as any;
      const b = selectionBounds(sel)!;
      this.currentTransformBox = {
        bounds: b,
        hideBox: true,
        handles: [
          { type: "rotate", id: "rot-a", pos: line.a },
          { type: "rotate", id: "rot-b", pos: line.b },
        ],
      };
      return;
    }

    // Special case for a drawn rectangle (4 lines forming a closed quad)
    const rectPoly = getRectanglePolygon(sel);
    if (rectPoly) {
      const b = selectionBounds(sel)!;
      this.currentTransformBox = {
        bounds: b,
        hideBox: true,
        polygon: rectPoly,
        handles: [
          { type: "rotate", id: "rot-0", pos: rectPoly[0] },
          { type: "rotate", id: "rot-1", pos: rectPoly[1] },
          { type: "rotate", id: "rot-2", pos: rectPoly[2] },
          { type: "rotate", id: "rot-3", pos: rectPoly[3] },
        ],
      };
      return;
    }

    const b = selectionBounds(sel);
    if (!b) {
      this.currentTransformBox = null;
      return;
    }
    const pad = 10 / ctx.view.scale; // 10px padding
    b.min.x -= pad;
    b.min.y -= pad;
    b.max.x += pad;
    b.max.y += pad;

    const handles: TransformHandle[] = [
      { type: "rotate", id: "rot-nw", pos: { x: b.min.x, y: b.max.y } },
      { type: "rotate", id: "rot-ne", pos: { x: b.max.x, y: b.max.y } },
      { type: "rotate", id: "rot-sw", pos: { x: b.min.x, y: b.min.y } },
      { type: "rotate", id: "rot-se", pos: { x: b.max.x, y: b.min.y } },
    ];
    this.currentTransformBox = { bounds: b, handles };
  }

  onPointerDown(e: ToolPointerEvent, ctx: ToolContext): void {
    if (e.button !== 0) return;
    this.downScreen = e.screen;
    this.dragStartWorld = e.worldRaw;

    this.updateTransformBox(ctx);

    if (ctx.doc.selected.length > 0) {
      const tb = this.currentTransformBox;
      if (tb) {
        let hit: string | null = null;
        let hitDist = Infinity;
        for (const h of tb.handles) {
          const d = dist(e.screen, ctx.view.worldToScreen(h.pos));
          if (d < 12 && d < hitDist) {
            hit = h.id;
            hitDist = d;
          }
        }
        if (hit) {
          this.mode = "dragRotate";
          ctx.pushHistory();
          this.dragSnapshot = ctx.doc.snapshot();
          this.originalBounds = tb.bounds;
          return;
        }
      }
    }

    let hitEntId: string | null = null;
    let entDist = Infinity;
    for (const ent of ctx.doc.entities) {
      const d = ent.distanceTo(e.worldRaw);
      const px = d * ctx.view.scale;
      if (px < 10 && px < entDist) {
        hitEntId = ent.id;
        entDist = px;
      }
    }

    if (hitEntId) {
      const ent = ctx.doc.entities.find((x) => x.id === hitEntId)!;
      const group = ctx.doc.selectionGroupOf(ent.id);
      const memberIds = picks(ctx.doc, ent.id);

      if (e.shiftKey) {
        if (group) {
          const groupSelected = memberIds.every(
            (id) => ctx.doc.entities.find((e) => e.id === id)?.selected,
          );
          for (const id of memberIds) {
            const ge = ctx.doc.entities.find((x) => x.id === id);
            if (ge) ge.selected = !groupSelected;
          }
        } else {
          ent.selected = !ent.selected;
        }
      } else {
        if (!ent.selected) {
          ctx.doc.clearSelection();
          if (group) {
            for (const id of memberIds) {
              const ge = ctx.doc.entities.find((x) => x.id === id);
              if (ge) ge.selected = true;
            }
          } else {
            ent.selected = true;
          }
        }
      }
      ctx.doc.emitChange();
      this.mode = "maybeSelect";
      return;
    }

    if (!e.shiftKey) ctx.doc.clearSelection();
    this.mode = "marquee";
    this.marqueeStart = e.worldRaw;
    this.marqueeEnd = e.worldRaw;
    ctx.requestRender();
  }

  onPointerMove(e: ToolPointerEvent, ctx: ToolContext): void {
    if (this.mode === "maybeSelect" && dist(e.screen, this.downScreen) > 4) {
      // Rotate tool doesn't drag entities, it just selects them. If you drag, it does nothing or maybe marquees.
      this.mode = "idle";
    }

    if (this.mode === "marquee") {
      this.marqueeEnd = e.worldRaw;
      ctx.requestRender();
    } else if (this.mode === "dragRotate" && this.dragSnapshot && this.originalBounds) {
      ctx.doc.restore(this.dragSnapshot);
      const ob = this.originalBounds;
      const cx = (ob.min.x + ob.max.x) / 2;
      const cy = (ob.min.y + ob.max.y) / 2;

      const startAngle = Math.atan2(this.dragStartWorld.y - cy, this.dragStartWorld.x - cx);
      const angle = dragRotation(startAngle, { x: cx, y: cy }, e.worldRaw, e.shiftKey);
      ctx.setHint(rotationReadout(angle, e.shiftKey));

      const moving = ctx.doc.movableSelection;
      const block = singleBlockOf(moving, ctx.doc) ?? editingBlockOf(moving, ctx.doc);
      if (block) rotateBlock(block, ctx.doc, cx, cy, angle);
      else
        applyRotate(moving, cx, cy, angle, (oldE, newE) => {
          const idx = ctx.doc.entities.findIndex((x) => x.id === oldE.id);
          if (idx >= 0) ctx.doc.entities[idx] = newE;
        });
      ctx.solve();
      ctx.requestRender();
    }
    this.updateTransformBox(ctx);
  }

  onPointerUp(_e: ToolPointerEvent, ctx: ToolContext): void {
    if (this.mode === "marquee") {
      // Simple marquee
      const x0 = Math.min(this.marqueeStart.x, this.marqueeEnd.x);
      const y0 = Math.min(this.marqueeStart.y, this.marqueeEnd.y);
      const x1 = Math.max(this.marqueeStart.x, this.marqueeEnd.x);
      const y1 = Math.max(this.marqueeStart.y, this.marqueeEnd.y);
      const rect = { min: { x: x0, y: y0 }, max: { x: x1, y: y1 } };

      for (const ent of ctx.doc.entities) {
        const eb = ent.bounds();
        if (
          eb.min.x >= rect.min.x &&
          eb.max.x <= rect.max.x &&
          eb.min.y >= rect.min.y &&
          eb.max.y <= rect.max.y
        ) {
          const group = ctx.doc.selectionGroupOf(ent.id);
          if (group) {
            for (const id of ctx.doc.selectionMemberIds(ent.id)) {
              const ge = ctx.doc.entities.find((x) => x.id === id);
              if (ge) ge.selected = true;
            }
          } else {
            ent.selected = true;
          }
        }
      }
      pickAdded(ctx.doc);
    } else if (this.mode === "dragRotate") {
      ctx.setHint(null);
      ctx.doc.emitChange();
    }

    this.mode = "idle";
    this.dragSnapshot = null;
    this.updateTransformBox(ctx);
    ctx.requestRender();
  }

  getOverlay(): ToolOverlay {
    return {
      previews: [],
      selectionRect:
        this.mode === "marquee"
          ? { a: this.marqueeStart, b: this.marqueeEnd, crossing: false }
          : null,
      transformBox: this.currentTransformBox,
    };
  }
}
