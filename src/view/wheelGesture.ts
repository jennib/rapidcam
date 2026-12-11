/**
 * What a `wheel` event on the design canvas means: pan or zoom.
 *
 * A browser hands a mouse wheel and a touchpad the same event type, so the
 * canvas has to tell them apart from the event itself:
 *
 * - **Pinch** on a touchpad arrives as a wheel event with `ctrlKey` set
 *   (Chrome, Edge and Firefox, Windows and macOS). So does Ctrl + mouse wheel.
 *   Both zoom.
 * - **Two-finger scroll** on a touchpad should PAN, the way Figma, LightBurn and
 *   every map do. Treating it as zoom left touchpad users no way to pan without
 *   knowing Space + drag.
 * - **Mouse wheel** zooms at the cursor, the CAD convention (AutoCAD, Fusion,
 *   Vectric).
 *
 * The tell for a touchpad: a horizontal component, a fractional delta, or a
 * small one. A mouse notch is a whole, large step — Chrome/Edge report ±100
 * (scaled by display zoom), and Firefox reports LINES (`deltaMode` 1) when the
 * page reads `deltaMode` first, which this does. A touchpad streams many small
 * pixel deltas.
 *
 * One gesture is one decision: a touchpad flick can end in a single large
 * delta that looks like a notch, so once a burst has shown touchpad evidence it
 * stays a pan until the events stop for {@link GESTURE_GAP_MS}.
 */

/** Events closer together than this belong to one gesture. */
export const GESTURE_GAP_MS = 200;

/** A pixel-mode delta below this (with no other evidence) is a touchpad. */
const SMALL_DELTA_PX = 50;

/** Zoom per pixel of delta for a mouse wheel (one notch ≈ 100 → ×0.86). */
const WHEEL_ZOOM_RATE = 0.0015;
/** Zoom per pixel of delta for a pinch, whose deltas are a few px each. */
const PINCH_ZOOM_RATE = 0.01;

/** The zoom factor one mouse notch out gives (a delta of 100 pixels). */
export const MOUSE_NOTCH_ZOOM = Math.exp(-100 * WHEEL_ZOOM_RATE);

const DOM_DELTA_PIXEL = 0;
const DOM_DELTA_LINE = 1;
/** Pixels per line when a line-mode event is panned (Shift + wheel in Firefox). */
const LINE_PX = 16;

export type WheelInput = Pick<
  WheelEvent,
  "deltaX" | "deltaY" | "deltaMode" | "ctrlKey" | "metaKey" | "shiftKey" | "timeStamp"
>;

export type WheelAction =
  | { kind: "pan"; dx: number; dy: number }
  | { kind: "zoom"; factor: number };

function looksLikeTouchpad(ev: WheelInput): boolean {
  if (ev.deltaMode !== DOM_DELTA_PIXEL) return false;
  if (ev.deltaX !== 0) return true;
  if (!Number.isInteger(ev.deltaY)) return true;
  return Math.abs(ev.deltaY) < SMALL_DELTA_PX;
}

/** Stateful: one per canvas, so a gesture's events are judged together. */
export class WheelGesture {
  private lastTime = Number.NEGATIVE_INFINITY;
  private touchpad = false;

  /** Classify one event. The caller applies the result to the viewport. */
  interpret(ev: WheelInput): WheelAction {
    // Read deltaMode before the deltas: Firefox then reports a mouse wheel in
    // lines rather than synthesised pixels, which is what tells it apart.
    const mode = ev.deltaMode;
    const evidence = looksLikeTouchpad(ev);

    if (ev.ctrlKey || ev.metaKey) {
      // Pinch (or Ctrl + wheel). Neither starts a pan burst.
      const rate = evidence ? PINCH_ZOOM_RATE : WHEEL_ZOOM_RATE;
      const dy = mode === DOM_DELTA_LINE ? ev.deltaY * (100 / 3) : ev.deltaY;
      return { kind: "zoom", factor: Math.exp(-dy * rate) };
    }

    const sameGesture = ev.timeStamp - this.lastTime < GESTURE_GAP_MS;
    this.lastTime = ev.timeStamp;
    this.touchpad = (sameGesture && this.touchpad) || evidence;

    // Shift + mouse wheel scrolls sideways everywhere else; here it pans.
    if (this.touchpad || ev.shiftKey) {
      const k = mode === DOM_DELTA_LINE ? LINE_PX : mode === DOM_DELTA_PIXEL ? 1 : 0;
      let dx = ev.deltaX * k;
      let dy = ev.deltaY * k;
      // A browser that does not swap Shift + wheel to horizontal itself.
      if (ev.shiftKey && dx === 0) [dx, dy] = [dy, 0];
      return { kind: "pan", dx: -dx, dy: -dy };
    }

    const dy = mode === DOM_DELTA_LINE ? ev.deltaY * (100 / 3) : ev.deltaY;
    return { kind: "zoom", factor: Math.exp(-dy * WHEEL_ZOOM_RATE) };
  }
}
