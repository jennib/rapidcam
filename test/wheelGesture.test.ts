import { describe, expect, it } from "vitest";
import {
  GESTURE_GAP_MS,
  MOUSE_NOTCH_ZOOM,
  type WheelInput,
  WheelGesture,
} from "../src/view/wheelGesture";

function wheel(over: Partial<WheelInput>): WheelInput {
  return {
    deltaX: 0,
    deltaY: 0,
    deltaMode: 0,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    timeStamp: 0,
    ...over,
  };
}

describe("WheelGesture", () => {
  it("pans on a touchpad two-finger scroll (small pixel deltas)", () => {
    const g = new WheelGesture();
    const a = g.interpret(wheel({ deltaY: 12, timeStamp: 1000 }));
    expect(a).toEqual({ kind: "pan", dx: -0, dy: -12 });
  });

  it("pans sideways on a horizontal touchpad scroll", () => {
    const g = new WheelGesture();
    const a = g.interpret(wheel({ deltaX: 30, deltaY: 0, timeStamp: 1000 }));
    expect(a).toEqual({ kind: "pan", dx: -30, dy: -0 });
  });

  it("pans on fractional deltas (a touchpad at non-100% display scale)", () => {
    const g = new WheelGesture();
    expect(g.interpret(wheel({ deltaY: 112.5, timeStamp: 1000 })).kind).toBe("pan");
  });

  it("zooms on a Chrome/Edge mouse notch (whole ±100 pixels)", () => {
    const g = new WheelGesture();
    const a = g.interpret(wheel({ deltaY: 100, timeStamp: 1000 }));
    expect(a.kind).toBe("zoom");
    if (a.kind === "zoom") expect(a.factor).toBeLessThan(1); // scroll down = zoom out
  });

  it("MOUSE_NOTCH_ZOOM is what a mouse notch out actually zooms (the 3D preview scales from it)", () => {
    const a = new WheelGesture().interpret(wheel({ deltaY: 100, timeStamp: 1000 }));
    expect(a).toEqual({ kind: "zoom", factor: MOUSE_NOTCH_ZOOM });
  });

  it("zooms on a Firefox mouse notch (line mode) at the same rate as Chrome's", () => {
    const ff = new WheelGesture().interpret(wheel({ deltaY: 3, deltaMode: 1, timeStamp: 1000 }));
    const cr = new WheelGesture().interpret(wheel({ deltaY: 100, timeStamp: 1000 }));
    expect(ff.kind).toBe("zoom");
    if (ff.kind === "zoom" && cr.kind === "zoom") expect(ff.factor).toBeCloseTo(cr.factor, 6);
  });

  it("zooms on a pinch (ctrlKey + small deltas), faster per pixel than the wheel", () => {
    const g = new WheelGesture();
    const a = g.interpret(wheel({ deltaY: -5, ctrlKey: true, timeStamp: 1000 }));
    expect(a.kind).toBe("zoom");
    if (a.kind === "zoom") {
      expect(a.factor).toBeGreaterThan(1);
      expect(a.factor).toBeCloseTo(Math.exp(0.05), 6);
    }
  });

  it("zooms on Ctrl + mouse wheel at the ordinary wheel rate", () => {
    const a = new WheelGesture().interpret(wheel({ deltaY: 100, ctrlKey: true, timeStamp: 1000 }));
    const b = new WheelGesture().interpret(wheel({ deltaY: 100, timeStamp: 1000 }));
    expect(a).toEqual(b);
  });

  it("keeps a touchpad flick panning when it ends in a large notch-like delta", () => {
    const g = new WheelGesture();
    g.interpret(wheel({ deltaY: 8, timeStamp: 1000 }));
    g.interpret(wheel({ deltaY: 40, timeStamp: 1016 }));
    const big = g.interpret(wheel({ deltaY: 100, timeStamp: 1032 }));
    expect(big).toEqual({ kind: "pan", dx: -0, dy: -100 });
  });

  it("lets the mouse wheel zoom again once the touchpad gesture has ended", () => {
    const g = new WheelGesture();
    g.interpret(wheel({ deltaY: 8, timeStamp: 1000 }));
    const later = g.interpret(wheel({ deltaY: 100, timeStamp: 1000 + GESTURE_GAP_MS + 1 }));
    expect(later.kind).toBe("zoom");
  });

  it("pans sideways on Shift + mouse wheel, whichever axis the browser reports", () => {
    // Firefox leaves the delta on Y in line mode; Chrome moves it to X.
    const ff = new WheelGesture().interpret(
      wheel({ deltaY: 3, deltaMode: 1, shiftKey: true, timeStamp: 1000 }),
    );
    expect(ff).toEqual({ kind: "pan", dx: -48, dy: -0 });
    const cr = new WheelGesture().interpret(wheel({ deltaX: 100, shiftKey: true, timeStamp: 1000 }));
    expect(cr).toEqual({ kind: "pan", dx: -100, dy: -0 });
  });
});
