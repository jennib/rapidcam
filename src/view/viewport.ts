/**
 * Viewport / camera.
 *
 * Maps between WORLD coordinates (millimetres, Y-up — +Y points up like a CAD
 * drawing) and SCREEN coordinates (CSS pixels, Y-down — standard canvas).
 *
 *   screenX =  worldX * scale + tx
 *   screenY = -worldY * scale + ty
 *
 * `scale` is pixels-per-millimetre. Device-pixel-ratio is handled separately by
 * the renderer; everything here is in CSS pixels.
 *
 * ## Turned
 *
 * The view can be orbited ({@link Viewport.orbit}) to see how deep things are cut.
 * It has no perspective, so the drawing's plane reaches the screen by a plain 2x2
 * matrix about the middle of the view, whatever the angle. That gives a third set
 * of coordinates, PLANE pixels: where a point would be on screen looking straight
 * down. `worldToScreen` and `screenToWorld` work in plane pixels, and so does
 * everything built on them: snapping, hit tests, every tool. The turn is put on
 * once by the renderer (the canvas transform) and taken off once where a mouse
 * position comes in (`App.screenOf`). Only what is placed on the page itself, such
 * as a pop-up beside a point, needs {@link Viewport.worldOnScreen}. Looking
 * straight down, the two are the same.
 *
 * A job cut from both faces can also be turned {@link Viewport.over}, which mirrors
 * the drawing as the part itself is mirrored on the machine. That is in the same
 * matrix.
 */

import type { Vec2 } from "../core/vec2";
import type { Bounds } from "../model/entities";

/** Looking straight down on the drawing. */
const STRAIGHT_DOWN = Math.PI / 2;
/** The lowest the view goes. Nearer the horizon the drawing is a line, and nothing can be picked on it. */
export const MIN_PITCH = (12 * Math.PI) / 180;
/** See {@link Viewport.nearlyDown}. */
const SNAP = (4 * Math.PI) / 180;
/** This far off straight down, text lying on the drawing is no longer worth reading. */
const READABLE = (15 * Math.PI) / 180;
/** Flatter than this a mouse position says next to nothing about where on the plane it is. */
const EDGE_ON = Math.sin(MIN_PITCH);

/** The part turned over: about the line x = `at` ("h", left to right) or y = `at` ("v"). */
export interface TurnedOver {
  axis: "h" | "v";
  at: number;
  /** How far: 1 is as drawn, -1 is right over. */
  k: number;
}

export class Viewport {
  scale = 3; // px per mm
  tx = 0;
  ty = 0;

  /** Viewport size in CSS pixels. */
  width = 0;
  height = 0;

  /** How far round the view is turned, radians. */
  yaw = 0;
  /** How far above the horizon it looks from, radians. */
  pitch = STRAIGHT_DOWN;
  /** The lowest `pitch` may go. A round bar is looked at from below too. */
  lowest = MIN_PITCH;
  over: TurnedOver | null = null;
  /** How far a turned view has been moved across the screen, px. Straight down that is in tx, ty. */
  slide: Vec2 = { x: 0, y: 0 };

  worldToScreen(p: Vec2): Vec2 {
    return { x: p.x * this.scale + this.tx, y: -p.y * this.scale + this.ty };
  }
  screenToWorld(s: Vec2): Vec2 {
    return { x: (s.x - this.tx) / this.scale, y: (this.ty - s.y) / this.scale };
  }

  /** Seen from an angle, whichever face is up. */
  get tilted(): boolean {
    return this.yaw !== 0 || this.pitch !== STRAIGHT_DOWN;
  }
  /** False looking straight down on it as it is drawn. */
  get turned(): boolean {
    return this.tilted || this.over !== null;
  }

  /** How squarely the drawing is seen: 1 looking straight down, 0 once it is well turned. */
  get facing(): number {
    const off = Math.max(STRAIGHT_DOWN - this.pitch, Math.abs(this.yaw));
    return Math.max(0, 1 - off / READABLE) * Math.max(0, this.over?.k ?? 1);
  }

  /** Plane pixels to screen pixels, as a canvas transform `[a, b, c, d, e, f]`. */
  planeTransform(): [number, number, number, number, number, number] {
    if (!this.turned) return [1, 0, 0, 1, 0, 0];
    const cos = Math.cos(this.yaw);
    const sin = Math.sin(this.yaw);
    const squash = Math.sin(this.pitch);
    let [a, b, c, d] = [cos, squash * sin, -sin, squash * cos];
    const [mx, my] = [this.width / 2, this.height / 2];
    let e = mx - a * mx - c * my + this.slide.x;
    let f = my - b * mx - d * my + this.slide.y;
    if (this.over) {
      const { axis, at, k } = this.over;
      // Mirrored first, about its own line, then turned with the rest.
      if (axis === "h") {
        const line = at * this.scale + this.tx;
        [e, f] = [e + a * line * (1 - k), f + b * line * (1 - k)];
        [a, b] = [a * k, b * k];
      } else {
        const line = -at * this.scale + this.ty;
        [e, f] = [e + c * line * (1 - k), f + d * line * (1 - k)];
        [c, d] = [c * k, d * k];
      }
    }
    return [a, b, c, d, e, f];
  }
  planeToScreen(p: Vec2): Vec2 {
    const [a, b, c, d, e, f] = this.planeTransform();
    return { x: a * p.x + c * p.y + e, y: b * p.x + d * p.y + f };
  }
  screenToPlane(s: Vec2): Vec2 {
    if (!this.turned) return { x: s.x, y: s.y };
    const [a, b, c, d, e, f] = this.planeTransform();
    // sin(pitch), times how far over. MIN_PITCH keeps it off 0 for anything flat.
    let det = a * d - b * c;
    if (Math.abs(det) < EDGE_ON * 0.99) det = det < 0 ? -EDGE_ON : EDGE_ON;
    const [x, y] = [s.x - e, s.y - f];
    return { x: (d * x - c * y) / det, y: (a * y - b * x) / det };
  }

  /** Where a world point is on screen, for placing something of the page beside it. */
  worldOnScreen(p: Vec2): Vec2 {
    return this.planeToScreen(this.worldToScreen(p));
  }

  /** The part of the plane on screen, in plane pixels: the view itself, or the box round it when turned. */
  planeBox(): { x0: number; y0: number; x1: number; y1: number } {
    const [w, h] = [this.width, this.height];
    if (!this.turned) return { x0: 0, y0: 0, x1: w, y1: h };
    const at = [
      { x: 0, y: 0 },
      { x: w, y: 0 },
      { x: 0, y: h },
      { x: w, y: h },
    ].map((p) => this.screenToPlane(p));
    const xs = at.map((p) => p.x);
    const ys = at.map((p) => p.y);
    return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
  }

  /** Change how the view is turned, with the world point `about` staying where it is on screen. */
  private turning(about: Vec2, change: () => void): void {
    const held = this.worldOnScreen(about);
    change();
    this.settle(); // or, straight down now, the old slide would be put on top of the new
    const now = this.worldOnScreen(about);
    this.slide = { x: this.slide.x + held.x - now.x, y: this.slide.y + held.y - now.y };
    this.settle();
  }

  /** Looking straight down there is one way to say where the view is. */
  private settle(): void {
    if (this.turned) return;
    this.tx += this.slide.x;
    this.ty += this.slide.y;
    this.slide = { x: 0, y: 0 };
  }

  /** Look from `yaw`, `pitch`, with the world point `about` staying where it is on screen. */
  turnTo(yaw: number, pitch: number, about: Vec2): void {
    this.turning(about, () => {
      this.yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw)); // the short way round, for getting back
      this.pitch = Math.min(STRAIGHT_DOWN, Math.max(this.lowest, pitch));
    });
  }

  /** Turn the part over, or back (null), with `about` staying where it is on screen. */
  turnOver(over: TurnedOver | null, about: Vec2): void {
    this.turning(about, () => {
      this.over = over;
    });
  }

  /** This view of the face that is up: the same, less the mirroring. What a turned-over side's own cuts lie in. */
  ofFace(): Viewport {
    const v = Object.assign(new Viewport(), this);
    v.over = null;
    v.settle();
    return v;
  }

  /** Turn by a mouse drag of this many pixels. */
  orbit(dx: number, dy: number, about: Vec2): void {
    this.turnTo(this.yaw - dx * 0.006, this.pitch + dy * 0.006, about);
  }

  /** So close to straight down that an orbit let go here should end there. */
  get nearlyDown(): boolean {
    return STRAIGHT_DOWN - this.pitch < SNAP && Math.abs(this.yaw) < SNAP;
  }

  lookDown(about: Vec2): void {
    this.turning(about, () => {
      this.yaw = 0;
      this.pitch = STRAIGHT_DOWN;
      this.over = null;
    });
  }

  /** Convert a world length (mm) to screen pixels. */
  toScreenLen(mm: number): number {
    return mm * this.scale;
  }
  /** Convert a screen length (px) to world mm. */
  toWorldLen(px: number): number {
    return px / this.scale;
  }

  setSize(width: number, height: number): void {
    this.width = width;
    this.height = height;
  }

  /** Pan by a screen-pixel delta. */
  panBy(dxScreen: number, dyScreen: number): void {
    this.slide = { x: this.slide.x + dxScreen, y: this.slide.y + dyScreen };
    this.settle();
  }

  /** Zoom by `factor` while keeping what is under the screen point `pivot` fixed. */
  zoomAt(pivot: Vec2, factor: number): void {
    const scale = clampScale(this.scale * factor);
    const f = scale / this.scale;
    // Everything about the middle of the view, and then the difference to the pivot.
    const [mx, my] = [this.width / 2, this.height / 2];
    this.scale = scale;
    this.tx = mx + f * (this.tx - mx);
    this.ty = my + f * (this.ty - my);
    this.slide = {
      x: f * this.slide.x + (1 - f) * (pivot.x - mx),
      y: f * this.slide.y + (1 - f) * (pivot.y - my),
    };
    this.settle();
  }

  /**
   * Fit a world-bounds into the viewport with `marginPx` padding. Turned, the
   * material is in view too: that many mm of it `below` and `above` the drawing.
   */
  fit(b: Bounds, marginPx = 40, below = 0, above = 0): void {
    const w = Math.max(b.max.x - b.min.x, 1e-6);
    const h = Math.max(b.max.y - b.min.y, 1e-6);
    const availW = Math.max(this.width - marginPx * 2, 10);
    const availH = Math.max(this.height - marginPx * 2, 10);
    const cx = (b.min.x + b.max.x) / 2;
    const cy = (b.min.y + b.max.y) / 2;
    if (this.turned) {
      const cos = Math.abs(Math.cos(this.yaw));
      const sin = Math.abs(Math.sin(this.yaw));
      const seen = Math.cos(this.pitch);
      const high = Math.abs(Math.sin(this.pitch)) * (sin * w + cos * h) + seen * (below + above);
      this.scale = clampScale(Math.min(availW / (cos * w + sin * h), availH / high));
      const now = this.worldOnScreen({ x: cx, y: cy });
      this.slide = {
        x: this.slide.x + this.width / 2 - now.x,
        y: this.slide.y + this.height / 2 - now.y - (seen * (below - above) * this.scale) / 2,
      };
      return;
    }
    this.scale = clampScale(Math.min(availW / w, availH / h));

    // Centre (cx, cy) in the viewport.
    this.tx = this.width / 2 - cx * this.scale;
    this.ty = this.height / 2 + cy * this.scale;
  }

  /** Visible world rectangle (min has smaller x and y). */
  visibleWorldBounds(): Bounds {
    const box = this.planeBox();
    const a = this.screenToWorld({ x: box.x0, y: box.y0 });
    const b = this.screenToWorld({ x: box.x1, y: box.y1 });
    return {
      min: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) },
      max: { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) },
    };
  }
}

const MIN_SCALE = 0.02; // px/mm  (very zoomed out)
const MAX_SCALE = 400; // px/mm   (very zoomed in)
function clampScale(s: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));
}
