// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  WebGLPreview,
  revealTimeline,
  markerProfile,
  toolDescription,
} from "../src/cam/webglPreview";
import type { HeightMap, RasterEvent } from "../src/cam/stockRasterizer";
import type { StockFrame } from "../src/cam/toolpathAnimation";

describe("WebGLPreview resource cleanup and dispose()", () => {
  let host: HTMLDivElement;
  let mockGL: Record<string, any>;
  let loseContextMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);

    loseContextMock = vi.fn();
    const attachedShadersMap = new Map<any, any[]>();

    mockGL = {
      VERTEX_SHADER: 1,
      FRAGMENT_SHADER: 2,
      COMPILE_STATUS: 3,
      LINK_STATUS: 4,
      TEXTURE_2D: 3553,
      R32F: 33326,
      RED: 6403,
      FLOAT: 5126,
      STATIC_DRAW: 35044,
      ARRAY_BUFFER: 34962,
      ELEMENT_ARRAY_BUFFER: 34963,
      TRIANGLES: 4,
      UNSIGNED_INT: 5125,
      UNSIGNED_SHORT: 5123,
      COLOR_BUFFER_BIT: 16384,
      DEPTH_BUFFER_BIT: 256,
      DEPTH_TEST: 2929,
      TEXTURE_MIN_FILTER: 10241,
      TEXTURE_MAG_FILTER: 10240,
      TEXTURE_WRAP_S: 10242,
      TEXTURE_WRAP_T: 10243,
      CLAMP_TO_EDGE: 33071,
      LINEAR: 9729,
      NEAREST: 9728,
      TEXTURE0: 33984,
      TEXTURE1: 33985,
      R8: 33321,
      UNSIGNED_BYTE: 5121,
      UNPACK_ALIGNMENT: 3317,
      LINEAR_MIPMAP_LINEAR: 9987,
      activeTexture: vi.fn(),
      pixelStorei: vi.fn(),
      generateMipmap: vi.fn(),
      createProgram: vi.fn(() => {
        const prog = { id: Symbol("program") };
        attachedShadersMap.set(prog, []);
        return prog;
      }),
      createShader: vi.fn(() => ({ id: Symbol("shader") })),
      shaderSource: vi.fn(),
      compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => true),
      attachShader: vi.fn((prog, sh) => {
        const list = attachedShadersMap.get(prog) ?? [];
        list.push(sh);
        attachedShadersMap.set(prog, list);
      }),
      detachShader: vi.fn((prog, sh) => {
        const list = attachedShadersMap.get(prog) ?? [];
        attachedShadersMap.set(
          prog,
          list.filter((s) => s !== sh),
        );
      }),
      getAttachedShaders: vi.fn((prog) => attachedShadersMap.get(prog) ?? []),
      linkProgram: vi.fn(),
      getProgramParameter: vi.fn(() => true),
      createTexture: vi.fn(() => ({ id: Symbol("texture") })),
      bindTexture: vi.fn(),
      texImage2D: vi.fn(),
      texStorage2D: vi.fn(),
      texSubImage2D: vi.fn(),
      texParameteri: vi.fn(),
      createVertexArray: vi.fn(() => ({ id: Symbol("vao") })),
      bindVertexArray: vi.fn(),
      createBuffer: vi.fn(() => ({ id: Symbol("buffer") })),
      bindBuffer: vi.fn(),
      bufferData: vi.fn(),
      getAttribLocation: vi.fn(() => 0),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),
      getUniformLocation: vi.fn(() => ({ id: Symbol("uniform") })),
      uniform1i: vi.fn(),
      uniform1f: vi.fn(),
      uniform2f: vi.fn(),
      uniform3f: vi.fn(),
      uniformMatrix4fv: vi.fn(),
      uniform4f: vi.fn(),
      viewport: vi.fn(),
      clearColor: vi.fn(),
      clear: vi.fn(),
      enable: vi.fn(),
      useProgram: vi.fn(),
      drawElements: vi.fn(),
      deleteVertexArray: vi.fn(),
      deleteBuffer: vi.fn(),
      deleteTexture: vi.fn(),
      deleteProgram: vi.fn(),
      deleteShader: vi.fn(),
      getExtension: vi.fn((name: string) => {
        if (name === "WEBGL_lose_context") return { loseContext: loseContextMock };
        if (name === "OES_texture_float_linear") return {};
        return null;
      }),
    };

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((type: string) => {
      if (type === "webgl2") return mockGL as any;
      return null;
    });
  });

  it("attaches DOM elements and creates resources on construction", () => {
    const preview = new WebGLPreview(host);
    // canvas, resetBtn, scrub, statusEl, tool label, axis triad. Counting
    // them is what caught the triad being attached and never removed.
    expect(host.children.length).toBe(6);
    expect(preview.isDisposed).toBe(false);
    expect(mockGL.createProgram).toHaveBeenCalledTimes(4); // flat, box, cyl, marker
  });

  it("draws the tool marker when a toolpath is set", () => {
    const preview = new WebGLPreview(host);
    const hm: HeightMap = {
      gridW: 10,
      gridH: 10,
      stockW: 100,
      stockH: 100,
      stockT: 10,
      data: new Float32Array(100).fill(10),
    };
    preview.render(hm);
    preview.setToolpath([
      { pos: { x: 0, y: 5, z: 0 }, rapid: false },
      { pos: { x: 10, y: 5, z: 0 }, rapid: false },
    ]);

    // The marker path sets a flat colour (uniform4f) that nothing else uses.
    expect(mockGL.uniform4f).toHaveBeenCalled();
  });

  it("setReveal uploads an uncut field and draws the marker", () => {
    const preview = new WebGLPreview(host);
    const hm: HeightMap = {
      gridW: 10,
      gridH: 10,
      stockW: 100,
      stockH: 100,
      stockT: 10,
      data: new Float32Array(100).fill(10),
    };
    preview.render(hm);

    const uploadsBefore = mockGL.texSubImage2D.mock.calls.length;
    const frame: StockFrame = { sx: 0, sy: 0, stockW: 100, stockH: 100, stockT: 10 };
    const events: RasterEvent[] = [
      { kind: "stamp", apply: () => {}, x0: 50, y0: 50, x1: 50, y1: 50, tip: 5 },
      { kind: "stamp", apply: () => {}, x0: 60, y0: 60, x1: 60, y1: 60, tip: 5 },
    ];
    preview.setReveal(events, frame);

    // The reveal uploads the uncut field (one extra texSubImage2D) and draws the marker.
    expect(mockGL.texSubImage2D.mock.calls.length).toBeGreaterThan(uploadsBefore);
    expect(mockGL.uniform4f).toHaveBeenCalled();
  });

  it("switches the marker shape when the reveal crosses into another tool", () => {
    const preview = new WebGLPreview(host);
    const hm: HeightMap = {
      gridW: 10,
      gridH: 10,
      stockW: 100,
      stockH: 100,
      stockT: 10,
      data: new Float32Array(100).fill(10),
    };
    preview.render(hm);

    const frame: StockFrame = { sx: 0, sy: 0, stockW: 100, stockH: 100, stockT: 10 };
    const events: RasterEvent[] = [
      {
        kind: "stamp",
        apply: () => {},
        x0: 20,
        y0: 50,
        x1: 20,
        y1: 50,
        tip: 5,
        tool: { toolType: "end-mill", diameter: 6, type: "profile" },
      },
      {
        kind: "stamp",
        apply: () => {},
        x0: 80,
        y0: 50,
        x1: 80,
        y1: 50,
        tip: 5,
        tool: { toolType: "ball-nose", diameter: 6, type: "profile" },
      },
    ];
    preview.setReveal(events, frame);

    const bufferDeletesBefore = mockGL.deleteBuffer.mock.calls.length;
    preview.seekReveal(1); // jump to the end → the ball-nose tool

    // Rebuilding the marker mesh for the second tool deletes and re-creates its buffers.
    expect(mockGL.deleteBuffer.mock.calls.length).toBeGreaterThan(bufferDeletesBefore);
  });

  it("shows a corner label naming the cutter, and updates it on a tool change", () => {
    const preview = new WebGLPreview(host);
    const hm: HeightMap = {
      gridW: 10,
      gridH: 10,
      stockW: 100,
      stockH: 100,
      stockT: 10,
      data: new Float32Array(100).fill(10),
    };
    preview.render(hm);

    const label = host.querySelector(".webgl-tool-label") as HTMLDivElement;
    expect(label.style.display).toBe("none");

    const frame: StockFrame = { sx: 0, sy: 0, stockW: 100, stockH: 100, stockT: 10 };
    preview.setReveal(
      [
        {
          kind: "stamp",
          apply: () => {},
          x0: 20,
          y0: 50,
          x1: 20,
          y1: 50,
          tip: 5,
          tool: { toolType: "end-mill", diameter: 6, type: "profile" },
        },
        {
          kind: "stamp",
          apply: () => {},
          x0: 80,
          y0: 50,
          x1: 80,
          y1: 50,
          tip: 5,
          tool: { toolType: "v-bit", diameter: 12, vAngle: 60, type: "profile" },
        },
      ],
      frame,
    );
    expect(label.style.display).toBe("block");
    expect(label.textContent).toBe("⌀6mm End Mill");

    preview.seekReveal(1); // → the v-bit
    expect(label.textContent).toBe("⌀12mm V-Bit 60°");
  });

  it("tracks and cleans up previous mesh buffers when rebuilt with new dimensions", () => {
    const preview = new WebGLPreview(host);
    const hm1: HeightMap = {
      gridW: 10,
      gridH: 10,
      stockW: 100,
      stockH: 100,
      stockT: 10,
      data: new Float32Array(100).fill(10),
    };
    preview.render(hm1);

    const initialBufferDeletions = mockGL.deleteBuffer.mock.calls.length;

    // Render with different grid size to trigger mesh rebuild
    const hm2: HeightMap = {
      gridW: 20,
      gridH: 20,
      stockW: 100,
      stockH: 100,
      stockT: 10,
      data: new Float32Array(400).fill(10),
    };
    preview.render(hm2);

    expect(mockGL.deleteBuffer.mock.calls.length).toBeGreaterThan(initialBufferDeletions);
    expect(mockGL.deleteVertexArray).toHaveBeenCalled();
  });

  it("disposes all GPU resources, DOM elements, and listeners on dispose()", () => {
    const preview = new WebGLPreview(host);
    const hm: HeightMap = {
      gridW: 10,
      gridH: 10,
      stockW: 100,
      stockH: 100,
      stockT: 10,
      data: new Float32Array(100).fill(10),
    };
    preview.render(hm);

    preview.dispose();

    expect(preview.isDisposed).toBe(true);
    expect(host.children.length).toBe(0); // canvas, resetBtn, statusEl removed
    expect(mockGL.deleteTexture).toHaveBeenCalled();
    expect(mockGL.deleteVertexArray).toHaveBeenCalled();
    expect(mockGL.deleteBuffer).toHaveBeenCalled();
    expect(mockGL.deleteProgram).toHaveBeenCalledTimes(4);
    expect(mockGL.deleteShader).toHaveBeenCalled();
    expect(mockGL.detachShader).toHaveBeenCalled();
    expect(loseContextMock).toHaveBeenCalledTimes(1);

    // Double dispose should be a safe no-op
    expect(() => preview.dispose()).not.toThrow();

    // Calling render after dispose should be a no-op and not throw
    expect(() => preview.render(hm)).not.toThrow();
  });

  const flatHm = (): HeightMap => ({
    gridW: 10,
    gridH: 10,
    stockW: 100,
    stockH: 100,
    stockT: 10,
    data: new Float32Array(100).fill(10),
  });

  it("uploads each animation frame without reallocating the height texture", () => {
    const preview = new WebGLPreview(host);
    preview.render(flatHm());

    const frame: StockFrame = { sx: 0, sy: 0, stockW: 100, stockH: 100, stockT: 10 };
    const events: RasterEvent[] = [
      { kind: "stamp", apply: () => {}, x0: 10, y0: 10, x1: 10, y1: 10, tip: 5 },
      { kind: "stamp", apply: () => {}, x0: 20, y0: 20, x1: 20, y1: 20, tip: 5 },
      { kind: "stamp", apply: () => {}, x0: 30, y0: 30, x1: 30, y1: 30, tip: 5 },
      { kind: "stamp", apply: () => {}, x0: 40, y0: 40, x1: 40, y1: 40, tip: 5 },
    ];
    preview.setReveal(events, frame);

    // Baseline once the grid is established. Every upload past here is a frame.
    // Height uploads are the FLOAT ones: each frame also refreshes the byte-wide
    // cut mask (see `withSubPixelCuts`), which this count must not mistake for one.
    const heightWrites = () =>
      mockGL.texSubImage2D.mock.calls.filter((c: unknown[]) => c[7] === mockGL.FLOAT).length;
    const storageBefore = mockGL.texStorage2D.mock.calls.length;
    const texturesBefore = mockGL.createTexture.mock.calls.length;
    const writesBefore = heightWrites();
    const maskMipsBefore = mockGL.generateMipmap.mock.calls.length;

    const FRAMES = 20;
    for (let i = 1; i <= FRAMES; i++) preview.seekReveal(i / FRAMES);

    // Positive control: those frames really did upload a height field each, and
    // the cut mask with it (so a cut the reveal has not reached is not tinted).
    expect(heightWrites()).toBe(writesBefore + FRAMES);
    expect(mockGL.generateMipmap.mock.calls.length).toBe(maskMipsBefore + FRAMES);
    // The fix: the storage behind them was allocated once, not per frame. This is
    // what a mobile driver was answering by dropping the context — 20 frames used
    // to mean 20 fresh allocations of the whole R32F field.
    expect(mockGL.texStorage2D.mock.calls.length).toBe(storageBefore);
    expect(mockGL.createTexture.mock.calls.length).toBe(texturesBefore);
    // And the reallocating call is gone from the upload path altogether.
    expect(mockGL.texImage2D).not.toHaveBeenCalled();
  });

  it("reallocates the height texture only when the grid size changes", () => {
    const preview = new WebGLPreview(host);
    preview.render(flatHm());
    const storageAfterFirst = mockGL.texStorage2D.mock.calls.length;

    // Same grid → reuses the storage (height texture and cut mask alike).
    preview.render(flatHm());
    expect(mockGL.texStorage2D.mock.calls.length).toBe(storageAfterFirst);

    // Different grid → immutable storage cannot be resized, so a new texture.
    preview.render({
      gridW: 20,
      gridH: 20,
      stockW: 200,
      stockH: 200,
      stockT: 10,
      data: new Float32Array(400).fill(10),
    });
    // Different grid → one new height texture and one new cut mask, the mask with
    // a full mip chain (20 cells → levels 20, 10, 5, 2, 1).
    expect(mockGL.texStorage2D.mock.calls.length).toBe(storageAfterFirst + 2);
    expect(mockGL.texStorage2D).toHaveBeenCalledWith(mockGL.TEXTURE_2D, 1, mockGL.R32F, 20, 20);
    expect(mockGL.texStorage2D).toHaveBeenLastCalledWith(mockGL.TEXTURE_2D, 5, mockGL.R8, 20, 20);
  });

  it("cancels webglcontextlost so the browser will restore, and rebuilds on restore", () => {
    const preview = new WebGLPreview(host);
    preview.render(flatHm());
    const canvas = host.querySelector("canvas") as HTMLCanvasElement;

    const lost = new Event("webglcontextlost", { cancelable: true });
    canvas.dispatchEvent(lost);

    // Load-bearing: an uncancelled event means the browser never tries to give the
    // context back, which is the permanent white rectangle the report described.
    expect(lost.defaultPrevented).toBe(true);
    expect(preview.isContextLost).toBe(true);

    mockGL.createProgram.mockClear();
    mockGL.texStorage2D.mockClear();
    canvas.dispatchEvent(new Event("webglcontextrestored"));

    expect(preview.isContextLost).toBe(false);
    // Every GL object from the dead context is gone, so all four programs and the
    // height texture must be built again — a restore that rebuilt nothing would
    // draw nothing.
    expect(mockGL.createProgram).toHaveBeenCalledTimes(4);
    expect(mockGL.texStorage2D).toHaveBeenCalled();
    expect(mockGL.drawElements).toHaveBeenCalled();
  });

  it("stops claiming to be restoring once a restore is clearly not coming", () => {
    vi.useFakeTimers();
    try {
      const preview = new WebGLPreview(host);
      preview.render(flatHm());
      const canvas = host.querySelector("canvas") as HTMLCanvasElement;
      const status = host.querySelector(".webgl-status") as HTMLElement;

      canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
      expect(status.textContent).toContain("restoring");

      // Cancelling the lost event asks the browser for a restore; it does not
      // promise one. A message still saying "restoring" minutes later is the UI
      // asserting something false, and hides the only action left to the user.
      vi.advanceTimersByTime(4000);
      expect(status.textContent).not.toContain("restoring");
      expect(status.textContent).toContain("Reload");
      expect(preview.isContextLost).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the reload prompt away when the restore does arrive", () => {
    vi.useFakeTimers();
    try {
      const preview = new WebGLPreview(host);
      preview.render(flatHm());
      const canvas = host.querySelector("canvas") as HTMLCanvasElement;
      const status = host.querySelector(".webgl-status") as HTMLElement;

      canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
      canvas.dispatchEvent(new Event("webglcontextrestored"));
      // Positive control: the restore really did happen, so a quiet status below
      // means the timer was cancelled and not that the loss never registered.
      expect(preview.isContextLost).toBe(false);

      vi.advanceTimersByTime(10_000);
      expect(status.textContent ?? "").not.toContain("Reload");
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops the animation loop while the context is lost", () => {
    const preview = new WebGLPreview(host);
    preview.render(flatHm());
    const frame: StockFrame = { sx: 0, sy: 0, stockW: 100, stockH: 100, stockT: 10 };
    preview.setReveal(
      [
        { kind: "stamp", apply: () => {}, x0: 10, y0: 10, x1: 10, y1: 10, tip: 5 },
        { kind: "stamp", apply: () => {}, x0: 20, y0: 20, x1: 20, y1: 20, tip: 5 },
      ],
      frame,
    );

    const canvas = host.querySelector("canvas") as HTMLCanvasElement;
    canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));

    // play() must not spin a per-frame draw against a dead context.
    const drawsBefore = mockGL.drawElements.mock.calls.length;
    preview.play();
    expect(mockGL.drawElements.mock.calls.length).toBe(drawsBefore);
  });

  it("caps the drawing buffer at 2x device pixel ratio", () => {
    Object.defineProperty(host, "clientWidth", { value: 1000, configurable: true });
    Object.defineProperty(host, "clientHeight", { value: 500, configurable: true });
    const originalDpr = window.devicePixelRatio;

    // A 3x panel (the class of tablet in the report) is clamped...
    Object.defineProperty(window, "devicePixelRatio", { value: 3, configurable: true });
    const dense = new WebGLPreview(host);
    const denseCanvas = host.querySelector("canvas") as HTMLCanvasElement;
    expect(denseCanvas.width).toBe(2000);
    expect(denseCanvas.height).toBe(1000);
    dense.dispose();

    // ...while anything at or under the cap is still honoured in full, so the
    // clamp cannot be passing by ignoring devicePixelRatio altogether.
    Object.defineProperty(window, "devicePixelRatio", { value: 1.5, configurable: true });
    const modest = new WebGLPreview(host);
    const modestCanvas = host.querySelector("canvas") as HTMLCanvasElement;
    expect(modestCanvas.width).toBe(1500);
    modest.dispose();

    Object.defineProperty(window, "devicePixelRatio", {
      value: originalDpr,
      configurable: true,
    });
  });
});

describe("revealTimeline", () => {
  const ev = (over: Partial<RasterEvent>): RasterEvent => ({
    kind: "stamp",
    apply: () => {},
    x0: 0,
    y0: 0,
    x1: 0,
    y1: 0,
    tip: 10,
    feedrate: 600,
    ...over,
  });

  it("times a move at its own feed rate", () => {
    // 60 mm at 600 mm/min (10 mm/s) = 6 s.
    const t = revealTimeline([ev({ kind: "sweep", x0: 0, y0: 0, x1: 60, y1: 0, feedrate: 600 })]);
    expect(t.cum[0]).toBeCloseTo(6, 5);
    expect(t.total).toBeCloseTo(6, 5);
  });

  it("scales a plunge by the change in tool-tip height", () => {
    // A 30 mm cut at 600 mm/min (3 s), then a drill stamp whose tip drops 3 mm
    // (7 → 4) at 300 mm/min (5 mm/s) = 0.6 s — 3.6 s total.
    const t = revealTimeline([
      ev({ kind: "sweep", x0: 0, y0: 0, x1: 30, y1: 0, tip: 7, feedrate: 600 }),
      ev({ kind: "stamp", x0: 30, y0: 0, x1: 30, y1: 0, tip: 4, feedrate: 300 }),
    ]);
    expect(t.cum[0]).toBeCloseTo(3, 5);
    expect(t.total).toBeCloseTo(3.6, 5);
  });

  it("floors a zero-length stamp to a non-zero duration", () => {
    const t = revealTimeline([ev({ feedrate: 600 })]);
    expect(t.total).toBeGreaterThan(0);
  });
});

describe("markerProfile", () => {
  it("draws a beam head for a laser instead of a degenerate cutter", () => {
    expect(markerProfile({ toolType: "end-mill", diameter: 0 }, true)).toEqual([
      [0, 0.6],
      [3, 0.6],
    ]);
  });

  it("gives an end mill a flat disc of its tool radius", () => {
    expect(markerProfile({ toolType: "end-mill", diameter: 6 }, false)[0]).toEqual([0, 3]);
  });

  it("collapses a diameter-0 mill to a point (the case the laser branch avoids)", () => {
    const profile = markerProfile({ toolType: "end-mill", diameter: 0 }, false);
    expect(Math.max(...profile.map(([, r]) => r))).toBe(0);
  });
});

describe("toolDescription", () => {
  it("names an end mill with its diameter", () => {
    expect(toolDescription({ toolType: "end-mill", diameter: 6 }, false)).toBe("⌀6mm End Mill");
  });

  it("names a v-bit with its angle", () => {
    expect(toolDescription({ toolType: "v-bit", diameter: 12, vAngle: 60 }, false)).toBe(
      "⌀12mm V-Bit 60°",
    );
  });

  it("names a drill with its tip angle", () => {
    expect(toolDescription({ toolType: "drill", diameter: 8, tipAngle: 118 }, false)).toBe(
      "⌀8mm Drill 118°",
    );
  });

  it("reads a laser as a beam, not a cutter", () => {
    expect(toolDescription({ toolType: "end-mill", diameter: 0 }, true)).toBe("Laser");
  });

  it("returns empty for no tool", () => {
    expect(toolDescription(undefined, false)).toBe("");
  });
});
