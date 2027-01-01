/**
 * The material with its cuts, drawn under the drawing (ui/cutsView.ts).
 *
 * A height map (stockRasterizer.ts) seen through the drawing's own viewport, turn and
 * all, so a cut lies exactly under the line it was made from, at any zoom and any angle.
 *
 * - **Every sheet at once**, side by side as the drawing has them.
 * - **No mesh in memory.** The surface is made in the vertex shader from the vertex
 *   number, one vertex to a screen pixel at the most and only for what is in view.
 *   Looking straight down heights cannot be seen, and a sheet is two triangles.
 *
 * The texture holds how deep each cell is CUT, not how high it stands: uncut is then
 * exactly 0 in the half-precision format big sheets are kept in.
 */

import type { Vec2 } from "../core/vec2";
import type { StockRect } from "../model/document";
import type { Viewport } from "../view/viewport";
import { BANANA_LENGTH, BANANA_STRIDE, BANANA_THICKNESS, bananaMesh } from "./banana";
import type { CellBox, ToolAt } from "./cutPlayback";
import {
  FRAG_BANANA,
  FRAG_SIDE,
  FRAG_TOOL,
  FRAG_TOP,
  TOOL_FACES,
  VERT_BANANA,
  VERT_SIDE,
  VERT_TOOL,
  VERT_TOP,
} from "./cutsShaders";
import { type HeightMap, LASER_BURN_DEPTH_MM } from "./stockRasterizer";
import { toolOutline } from "./toolOutline";

/** Sharper than this costs more than it shows. */
const MAX_DPR = 2;
/**
 * Vertices for what is in view of a sheet. From low down a lot of a big one is, and Firefox
 * draws nothing at all when asked for more than 30 million at once.
 */
const SHEET_VERTICES = 12_000_000;
/** Vertices for a whole bar. None of it can be left out: any part may come round to the front. */
const BAR_VERTICES = 1_000_000;

/** Round stock: the drawing is its surface, unrolled. */
export interface Bar {
  radius: number;
  /** Which way round it goes: X, with Y along the bar, or Y. */
  wraps: "x" | "y";
}

/** Cells a texture may hold at full precision. Above it, half: a big sheet's memory halves. */
const FULL_PRECISION_CELLS = 4_000_000;

interface Sheet {
  rect: StockRect;
  cut: WebGLTexture;
  mask: WebGLTexture;
  cellsW: number;
  cellsH: number;
  cellMM: number;
  stockT: number;
  laser: boolean;
}

/** Everything about one frame that is the same for every sheet. */
interface Frame {
  view: Viewport;
  turn: number[];
  depth: number[];
  over: number[];
  /** How far a bar is rolled up, 0 to 1. */
  rolled: number;
}

export class CutsLayer {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private top!: WebGLProgram;
  private side!: WebGLProgram;
  private tool!: WebGLProgram;
  private fruit!: WebGLProgram;
  /** The banana's triangles, once one has been wanted. */
  private peel: { vao: WebGLVertexArrayObject; count: number } | null = null;
  private where = new Map<WebGLProgram, Record<string, WebGLUniformLocation | null>>();
  /** By number. One that is not worked out yet is missing. */
  private sheets: (Sheet | undefined)[] = [];
  private cutter: { sheet: number; at: ToolAt; outline: [number, number][] } | null = null;
  /** Null for flat stock. */
  bar: Bar | null = null;
  /** How strongly the material is drawn, 0 to 1. */
  amount = 1;
  /** Where a banana lies, for scale. Null for none. It is solid, however faint the material is. */
  banana: Vec2 | null = null;
  /** Show this sheet alone: a job turned over has its two faces in the same place. */
  only: number | null = null;
  private lost = false;
  /** What is on the canvas, so an unchanged view is not drawn again. */
  private drawn = "";
  private version = 0;

  /**
   * Null when the browser has no WebGL 2.
   * `onRestored`: the graphics driver dropped everything and is back; load the sheets again.
   */
  static create(onRestored: () => void): CutsLayer | null {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2", { antialias: true, depth: true, alpha: true });
    return gl ? new CutsLayer(canvas, gl, onRestored) : null;
  }

  private constructor(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext, onRestored: () => void) {
    this.canvas = canvas;
    this.gl = gl;
    canvas.className = "cuts-layer";
    canvas.setAttribute("aria-hidden", "true");
    this.build();
    canvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault(); // or the browser never gives it back
      this.lost = true;
      this.sheets = [];
      this.cutter = null;
    });
    canvas.addEventListener("webglcontextrestored", () => {
      this.lost = false;
      this.where.clear();
      this.build();
      this.version++;
      onRestored();
    });
  }

  private build(): void {
    this.gl.getExtension("OES_texture_float_linear");
    this.top = this.program(VERT_TOP, FRAG_TOP);
    this.side = this.program(VERT_SIDE, FRAG_SIDE);
    this.tool = this.program(VERT_TOOL, FRAG_TOOL);
    this.fruit = this.program(VERT_BANANA, FRAG_BANANA);
    this.peel = null;
  }

  /** Whether there is anything to show. */
  get ready(): boolean {
    return this.only === null ? this.sheets.some(Boolean) : !!this.sheets[this.only];
  }

  /** Put sheet `k`'s height map in. The map's buffer is reused, so the caller gives it up. */
  setSheet(k: number, hm: HeightMap, rect: StockRect): void {
    if (this.lost) return;
    const gl = this.gl;
    const { gridW: w, gridH: h, stockT, data } = hm;
    let s = this.sheets[k];
    if (!s || s.cellsW !== w || s.cellsH !== h) {
      if (s) this.free(s);
      const linear = gl.getExtension("OES_texture_float_linear") !== null;
      const half = w * h > FULL_PRECISION_CELLS;
      s = {
        cut: this.texture(half ? gl.R16F : gl.R32F, w, h, 1, half || linear ? gl.LINEAR : gl.NEAREST),
        mask: this.texture(
          gl.R8,
          w,
          h,
          Math.floor(Math.log2(Math.max(w, h))) + 1,
          gl.LINEAR_MIPMAP_LINEAR,
        ),
      } as Sheet;
      this.sheets[k] = s;
    }
    s.rect = { x: rect.x, y: rect.y, width: hm.stockW, height: hm.stockH };
    s.cellsW = w;
    s.cellsH = h;
    s.cellMM = hm.cellMM ?? hm.stockW / Math.max(1, w - 1);
    s.stockT = stockT;
    s.laser = hm.laser ?? false;

    const mask = new Uint8Array(w * h);
    for (let i = 0; i < data.length; i++) {
      const cut = stockT - data[i];
      data[i] = cut;
      if (cut > 0.01) mask[i] = 255;
    }
    this.upload(s, { c0: 0, r0: 0, c1: w, r1: h }, data, mask);
  }

  /** Change some cells of a sheet that is in: `heights` is the whole of it, in mm. */
  patch(k: number, heights: Float32Array, box: CellBox): void {
    const s = this.sheets[k];
    if (this.lost || !s) return;
    const w = box.c1 - box.c0;
    const h = box.r1 - box.r0;
    const cut = new Float32Array(w * h);
    const mask = new Uint8Array(w * h);
    for (let r = 0, i = 0; r < h; r++) {
      let from = (box.r0 + r) * s.cellsW + box.c0;
      for (let c = 0; c < w; c++, i++) {
        const deep = s.stockT - heights[from++];
        cut[i] = deep;
        if (deep > 0.01) mask[i] = 255;
      }
    }
    this.upload(s, box, cut, mask);
  }

  private upload(s: Sheet, box: CellBox, cut: Float32Array, mask: Uint8Array): void {
    const gl = this.gl;
    const at = [box.c0, box.r0, box.c1 - box.c0, box.r1 - box.r0] as const;
    gl.bindTexture(gl.TEXTURE_2D, s.cut);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, ...at, gl.RED, gl.FLOAT, cut);
    gl.bindTexture(gl.TEXTURE_2D, s.mask);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); // rows of single bytes
    gl.texSubImage2D(gl.TEXTURE_2D, 0, ...at, gl.RED, gl.UNSIGNED_BYTE, mask);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.version++;
  }

  /** Show the cutter at work on sheet `k`, or put it away. */
  setTool(k: number, at: ToolAt | null): void {
    const laser = this.sheets[k]?.laser ?? false;
    const same = this.cutter?.at.tool === at?.tool ? this.cutter?.outline : undefined;
    this.cutter = at && { sheet: k, at, outline: same ?? toolOutline(at.tool, laser) };
    this.version++;
  }

  /** Keep the first `n` sheets. */
  trim(n: number): void {
    if (this.sheets.length <= n) return;
    for (const s of this.sheets.splice(n)) if (s) this.free(s);
    this.version++;
  }

  /** Draw what `view` shows. Cheap to call every frame: an unchanged picture is left alone. */
  draw(view: Viewport): void {
    const gl = this.gl;
    const material = this.ready && this.amount > 0;
    if (this.lost || !(material || this.banana)) return;
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    const w = Math.max(1, Math.round(view.width * dpr));
    const h = Math.max(1, Math.round(view.height * dpr));
    // A side's own cuts already lie the way they do once the part is turned over.
    const face = view.ofFace();
    const { width, height, scale, tx, ty, yaw, pitch, slide } = face;
    const { axis, at = 0, k = 1 } = view.over ?? {};
    const squash = Math.abs(k);
    const over = axis === "h" ? [at, 0, squash, 1] : [0, at, 1, squash];
    const rolled = this.bar ? 1 - view.facing : 0;
    const key = [dpr, width, height, scale, tx, ty, yaw, pitch, slide.x, slide.y, ...over];
    const bar = this.bar ? [this.bar.radius, this.bar.wraps] : [];
    const fruit = this.banana ? [this.banana.x, this.banana.y] : [];
    const drawn = [...key, ...bar, rolled, this.amount, this.only, this.version, "|", ...fruit].join();
    if (drawn === this.drawn) return;
    this.drawn = drawn;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }

    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);

    const turn = [
      Math.cos(yaw),
      Math.sin(yaw),
      face.turned ? Math.cos(pitch) : 0, // exactly 0, not 6e-17
      Math.sin(pitch),
    ];
    const frame = { view: face, turn, depth: this.depthRange(turn), over, rolled };
    // See-through as a whole: what is nearer replaces what it hides, and is then thinned.
    gl.enable(gl.BLEND);
    gl.blendColor(0, 0, 0, this.amount);
    gl.blendFunc(gl.CONSTANT_ALPHA, gl.ZERO);
    this.sheets.forEach((s, i) => {
      if (!material || !s || (this.only !== null && this.only !== i)) return;
      const mesh = rolled
        ? wholeMesh(s, 1 / (s.cellMM * scale * dpr))
        : meshInView(face, s, dpr, squash < 1);
      if (!mesh) return;
      this.use(this.top, s, frame);
      this.set(this.top, "uBurnDepth", LASER_BURN_DEPTH_MM);
      gl.uniform1i(this.at(this.top, "uLaserMode"), s.laser ? 1 : 0);
      gl.uniform1i(this.at(this.top, "uCutMask"), 1);
      gl.uniform3i(this.at(this.top, "uMesh"), mesh.col, mesh.row, mesh.step);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * (mesh.cols + 1), mesh.rows);
      // Straight down, its sides are out of sight.
      if (face.turned) this.drawSides(s, frame, mesh.step);
      if (this.cutter?.sheet === i) this.drawTool(s, frame, this.cutter.at, this.cutter.outline);
    });
    gl.disable(gl.BLEND);
    if (this.banana) this.drawBanana(frame, this.banana);
  }

  private drawBanana(frame: Frame, at: Vec2): void {
    const gl = this.gl;
    this.peel ??= this.loadBanana();
    this.use(this.fruit, null, frame);
    this.set(this.fruit, "uAt", at.x, at.y);
    gl.bindVertexArray(this.peel.vao);
    // Its shadow first. It darkens the material and nothing beside it. Only the skin that
    // faces the light throws it: the rest would be laid on top, and come out in blotches.
    gl.enable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
    this.set(this.fruit, "uShadow", 1);
    gl.drawArrays(gl.TRIANGLES, 0, this.peel.count);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    this.set(this.fruit, "uShadow", 0);
    gl.drawArrays(gl.TRIANGLES, 0, this.peel.count);
    gl.bindVertexArray(null); // everything else is made from the vertex number
  }

  private loadBanana(): { vao: WebGLVertexArrayObject; count: number } {
    const gl = this.gl;
    const mesh = bananaMesh();
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.STATIC_DRAW);
    for (const i of [0, 1, 2]) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 3, gl.FLOAT, false, BANANA_STRIDE * 4, i * 12);
    }
    gl.bindVertexArray(null);
    return { vao, count: mesh.length / BANANA_STRIDE };
  }

  private drawSides(s: Sheet, frame: Frame, step: number): void {
    const gl = this.gl;
    this.use(this.side, s, frame);
    const { bar } = this;
    this.set(this.side, "uBase", bar ? frame.rolled * (s.stockT - bar.radius) : 0);
    // A bar has its two ends; the edges it was rolled up from have met.
    for (const axis of bar ? [bar.wraps === "x" ? 0 : 1] : [0, 1]) {
      const steps = Math.ceil((axis === 0 ? s.cellsW : s.cellsH) / step);
      for (const far of [0, 1]) {
        // Lit from the front right, as the top is.
        const light = axis === 0 ? (far ? 0.55 : 1.05) : far ? 0.85 : 0.6;
        this.set(this.side, "uLight", bar ? 0.9 : light);
        gl.uniform3i(this.at(this.side, "uSide"), axis, far, step);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 2 * (steps + 1));
      }
    }
  }

  private drawTool(s: Sheet, frame: Frame, at: ToolAt, outline: [number, number][]): void {
    const gl = this.gl;
    this.use(this.tool, s, frame);
    this.set(this.tool, "uTip", at.x, at.y, at.tip);
    gl.uniform2fv(this.at(this.tool, "uOutline"), outline.flat());
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * (TOOL_FACES + 1), outline.length - 1);
  }

  /** The middle of the job along the line of sight, and 1 / (its reach from there). */
  private depthRange([cy, sy, cp, sp]: number[]): number[] {
    let lo = Infinity;
    let hi = -Infinity;
    const reach = (xs: number[], ys: number[], zs: number[]) => {
      for (const x of xs)
        for (const y of ys)
          for (const z of zs) {
            const d = cp * (sy * x - cy * y) + sp * z;
            lo = Math.min(lo, d);
            hi = Math.max(hi, d);
          }
    };
    if (this.banana) {
      const { x, y } = this.banana;
      const r = BANANA_LENGTH / 2 + BANANA_THICKNESS; // with its shadow
      reach([x - r, x + r], [y - r, y + r], [0, BANANA_THICKNESS]);
    }
    for (const s of this.sheets) {
      if (!s) continue;
      const { rect: r, stockT } = s;
      const { at, outline } = this.cutter ?? {};
      const above = at && outline ? at.tip + outline[outline.length - 1][0] - stockT : 0;
      const [down, up] = this.bar
        ? [-2 * this.bar.radius - stockT, this.bar.radius]
        : [-stockT, Math.max(0, above)];
      reach([r.x, r.x + r.width], [r.y, r.y + r.height], [down, up]);
    }
    return [(lo + hi) / 2, 1.9 / Math.max(1e-3, hi - lo)];
  }

  /** `s`: the sheet it is part of. Null for what lies on the drawing's plane, sheet or no sheet. */
  private use(p: WebGLProgram, s: Sheet | null, { view, turn, depth, over, rolled }: Frame): void {
    const gl = this.gl;
    gl.useProgram(p);
    this.set(p, "uView", view.scale, view.tx, view.ty);
    this.set(p, "uCanvas", view.width, view.height);
    this.set(p, "uSlide", view.slide.x, view.slide.y);
    this.set(p, "uTurn", ...turn);
    this.set(p, "uDepth", ...depth);
    this.set(p, "uOver", ...over);
    this.set(p, "uRoll", 0, 0, 0, 0);
    this.set(p, "uStockT", s?.stockT ?? 0);
    if (!s) return;
    this.set(p, "uRect", s.rect.x, s.rect.y, s.rect.width, s.rect.height);
    this.set(p, "uCells", s.cellsW, s.cellsH);
    this.set(p, "uCell", s.cellMM);
    const { bar } = this;
    if (bar) {
      const x = bar.wraps === "x";
      const middle = x ? s.rect.x + s.rect.width / 2 : s.rect.y + s.rect.height / 2;
      this.set(p, "uRoll", rolled / bar.radius, rolled * bar.radius, middle, x ? 1 : 0);
    }
    gl.uniform1i(this.at(p, "uHeightMap"), 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, s.cut);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, s.mask);
    gl.activeTexture(gl.TEXTURE0);
  }

  private at(p: WebGLProgram, name: string): WebGLUniformLocation | null {
    const known = this.where.get(p) ?? {};
    this.where.set(p, known);
    if (known[name] === undefined) known[name] = this.gl.getUniformLocation(p, name);
    return known[name];
  }

  private set(p: WebGLProgram, name: string, ...v: number[]): void {
    const gl = this.gl;
    const loc = this.at(p, name);
    if (v.length === 1) gl.uniform1f(loc, v[0]);
    else if (v.length === 2) gl.uniform2f(loc, v[0], v[1]);
    else if (v.length === 3) gl.uniform3f(loc, v[0], v[1], v[2]);
    else gl.uniform4f(loc, v[0], v[1], v[2], v[3]);
  }

  private texture(format: number, w: number, h: number, levels: number, min: number): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, levels, format, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, min === gl.NEAREST ? gl.NEAREST : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  private free(s: Sheet): void {
    this.gl.deleteTexture(s.cut);
    this.gl.deleteTexture(s.mask);
  }

  private program(vert: string, frag: string): WebGLProgram {
    const gl = this.gl;
    const p = gl.createProgram()!;
    for (const [type, src] of [
      [gl.VERTEX_SHADER, vert],
      [gl.FRAGMENT_SHADER, frag],
    ] as const) {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost())
        throw new Error(`Cuts shader: ${gl.getShaderInfoLog(sh)}`);
      gl.attachShader(p, sh);
      gl.deleteShader(sh); // goes with the program
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost())
      throw new Error(`Cuts shader: ${gl.getProgramInfoLog(p)}`);
    return p;
  }
}

/** The cells to make vertices for: the first column and row, how many cells to a step, and how many steps. */
interface Mesh {
  col: number;
  row: number;
  step: number;
  cols: number;
  rows: number;
}
type Cells = Pick<Sheet, "rect" | "cellsW" | "cellsH" | "cellMM" | "stockT">;

/** All of it, a vertex to every `cells` cells, or fewer if that is still too many. */
function wholeMesh({ cellsW, cellsH }: Cells, cells: number): Mesh {
  const most = Math.sqrt((cellsW * cellsH) / BAR_VERTICES);
  const step = Math.max(1, Math.floor(cells), Math.ceil(most));
  return { col: 0, row: 0, step, cols: Math.ceil(cellsW / step), rows: Math.ceil(cellsH / step) };
}

/** What of a sheet is in view, or null when none of it is. `all`: do not leave anything out. */
export function meshInView(view: Viewport, s: Cells, dpr: number, all = false): Mesh | null {
  const { rect } = s;
  const most = Math.max(s.cellsW, s.cellsH);
  let step = Math.min(most, Math.max(1, Math.floor(1 / (s.cellMM * view.scale * dpr))));
  if (all) return wholeMesh(s, view.turned ? step : most);
  const plane = view.visibleWorldBounds();
  // What stands `below` the plane shows lower on screen, so more of it is in view at
  // the top edge than the plane's own share: as far as the full thickness reaches.
  const drop = view.turned ? Math.cos(view.pitch) * s.stockT * view.scale : 0;
  const a = view.screenToPlane({ x: 0, y: 0 });
  const b = view.screenToPlane({ x: 0, y: -drop });
  const dx = (b.x - a.x) / view.scale;
  const dy = -(b.y - a.y) / view.scale;
  const x0 = Math.max(rect.x, plane.min.x + Math.min(0, dx));
  const x1 = Math.min(rect.x + rect.width, plane.max.x + Math.max(0, dx));
  const y0 = Math.max(rect.y, plane.min.y + Math.min(0, dy));
  const y1 = Math.min(rect.y + rect.height, plane.max.y + Math.max(0, dy));
  if (x0 >= x1 || y0 >= y1) return null;
  if (!view.turned) return { col: 0, row: 0, step: most, cols: 1, rows: 1 };
  const cells = ((x1 - x0) * (y1 - y0)) / s.cellMM ** 2;
  step = Math.max(step, Math.ceil(Math.sqrt((2 * cells) / SHEET_VERTICES)));
  // Whole steps from the corner, so the vertices stay put while the view moves.
  const from = (mm: number) => Math.floor(mm / s.cellMM / step) * step;
  const upTo = (mm: number, cells: number) =>
    Math.min(Math.ceil(cells / step), Math.ceil(mm / s.cellMM / step));
  const col = from(x0 - rect.x);
  const row = from(y0 - rect.y);
  return {
    col,
    row,
    step,
    cols: Math.max(1, upTo(x1 - rect.x, s.cellsW) - col / step),
    rows: Math.max(1, upTo(y1 - rect.y, s.cellsH) - row / step),
  };
}
