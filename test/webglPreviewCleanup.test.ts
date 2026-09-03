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
      activeTexture: vi.fn(),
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
    expect(host.children.length).toBe(5); // canvas, resetBtn, scrub, statusEl, tool label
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

    const uploadsBefore = mockGL.texImage2D.mock.calls.length;
    const frame: StockFrame = { sx: 0, sy: 0, stockW: 100, stockH: 100, stockT: 10 };
    const events: RasterEvent[] = [
      { kind: "stamp", apply: () => {}, x0: 50, y0: 50, x1: 50, y1: 50, tip: 5 },
      { kind: "stamp", apply: () => {}, x0: 60, y0: 60, x1: 60, y1: 60, tip: 5 },
    ];
    preview.setReveal(events, frame);

    // The reveal uploads the uncut field (one extra texImage2D) and draws the marker.
    expect(mockGL.texImage2D.mock.calls.length).toBeGreaterThan(uploadsBefore);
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
