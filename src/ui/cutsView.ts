/**
 * The material under the drawing, turning the two together, and playing the cuts.
 *
 * A slider in the corner of the drawing says how strongly the stock shows under it,
 * with the cuts the toolpaths make. At 0 there is only the drawing, and nothing is
 * worked out. Beside it is a handle that turns the view; a right-button drag on the
 * drawing does the same. A job cut from both faces has a button for each, and
 * Simulate (cutsPlayer.ts) plays the cutting.
 *
 * Two rules about not surprising anyone:
 *
 * - **The view moves when the user moves it.** The one exception is that picking a
 *   drawing tool turns it back to straight down, which View ▸ Top View When Drawing
 *   switches off. Any turn the app makes is animated about the point being looked at.
 * - **The slider is where the user left it.** Turning the view with the slider at 0
 *   would show outlines on nothing, so the material comes in with the turn, slider
 *   and all, and goes out again on the way back.
 *
 * A banana can be laid on it for scale. It is not part of the material: the slider leaves
 * it alone, and the Select tool moves it.
 *
 * Round stock is drawn unrolled, and rolls up into the bar as the view turns. Nothing
 * flat fits on that, so the drawing goes out meanwhile and there is no picking on it.
 * Tufting has no material to cut, so it has none of this.
 */

import { captureError } from "../analytics";
import { bananaBalls } from "../cam/banana";
import { type Bar, CutsLayer } from "../cam/cutsLayer";
import { buildSideA, buildSideB, isTwoSided } from "../cam/flip";
import { defaultRotarySettings } from "../cam/klein";
import { checkOpMachinability } from "../cam/machinability";
import { onSeveralSheets, sheetDocument, sheetRects } from "../cam/nest/nestSheets";
import { rasterizeStockInWorker } from "../cam/rasterWorkerClient";
import { type HeightMap, rasterizeStock } from "../cam/stockRasterizer";
import { type CAMOperation, OP_EXPECTED_TO_CUT } from "../cam/types";
import { StorageKeys } from "../core/storageKeys";
import type { Vec2 } from "../core/vec2";
import { onLocaleChange, t, tPlural } from "../i18n";
import { serializeDoc } from "../io/fileio";
import { type CADDocument, stockBox, type StockRect } from "../model/document";
import type { Bounds } from "../model/entities";
import { axisTriad } from "../view/axisTriad";
import { type Disc, drawingOver, LINES_AND_CUTS, type Renderer } from "../view/renderer";
import { MIN_PITCH, type Viewport } from "../view/viewport";
import { sheetName } from "./boardNames";
import { CutsPlayer, type Program } from "./cutsPlayer";
import { lintMessage } from "./lintMessages";
import { toast } from "./toast";

/** After the last change, before the cuts are worked out again. */
const SETTLE_MS = 250;
/** Work shorter than this is not mentioned. */
const BUSY_AFTER_MS = 700;
const TURN_MS = 320;
/** Steeper than this, the sides of a cut hardly show. */
const SEEN_FROM_ABOVE = (70 * Math.PI) / 180;
/** Longer: the whole part goes round. */
const OVER_MS = 480;
/** On its edge a part turning over would be a line, and nothing could be worked out from that. */
const THINNEST = 0.02;
/** Where the handle turns the view to the first time. */
const FIRST_TURN = { yaw: (-30 * Math.PI) / 180, pitch: (42 * Math.PI) / 180 };
/** What "show the cuts" means until the slider says otherwise. */
const FIRST_AMOUNT = 0.6;
/**
 * Less than this is too faint to follow a cut by. Playing or turning brings the material
 * up from there, and it is never the amount to come back to.
 */
const FAINT = 0.5;
/** How strongly the material shows while it is cut, until the user says otherwise. */
const FIRST_SIMULATED = 1;
/** How far the slider comes down for drawing: the lines are what counts then. */
const WHILE_DRAWING = 0.25;
/** Tools that only look: they work on a turned view, and need no grid on it. */
const LOOKING_TOOLS: ReadonlySet<string> = new Set(["select", "measure"]);

export interface CutsPrefs {
  /** How strongly the material shows, 0 to 1, in a design that does not say. */
  amount: number;
  /** The last amount that was easy to see: what 0 comes back to. */
  last: number;
  /** Turn back to straight down when a drawing tool is picked. */
  autoTop: boolean;
}

/** Read what was stored. Anything unusable reads as its default. */
export function parseCutsPrefs(raw: string | null): CutsPrefs {
  let v: Partial<Record<keyof CutsPrefs, unknown>> | null = null;
  try {
    v = JSON.parse(raw ?? "null");
  } catch {
    // A damaged entry is no entry.
  }
  const share = (n: unknown): number | undefined =>
    typeof n === "number" && n >= 0 && n <= 1 ? n : undefined;
  const last = share(v?.last) ?? 0;
  return {
    amount: share(v?.amount) ?? 0,
    last: last >= FAINT ? last : FIRST_AMOUNT,
    autoTop: v?.autoTop !== false,
  };
}

function readPrefs(): CutsPrefs {
  try {
    return parseCutsPrefs(localStorage.getItem(StorageKeys.cutsView));
  } catch {
    return parseCutsPrefs(null);
  }
}

/** One sheet to work out: what cuts it, and where it lies in the drawing. */
interface CutsJob {
  ops: CAMOperation[];
  doc: CADDocument;
  rect: StockRect;
}

/** Everything the drawing shows as material: each sheet of a job on several, both sides of a two-sided one. */
export function cutsJobs(doc: CADDocument): CutsJob[] {
  if (hasTwoSides(doc))
    return [buildSideA(doc), buildSideB(doc)]
      .filter((side) => side !== null)
      .map((side) => ({ ...side, rect: stockBox(side.doc) }));
  if (!onSeveralSheets(doc)) return [{ ops: doc.operations, doc, rect: stockBox(doc) }];
  return sheetRects(doc).map((rect, k) => {
    const sheet = sheetDocument(doc, k);
    return { ops: sheet.operations, doc: sheet, rect };
  });
}

const hasTwoSides = (doc: CADDocument): boolean => isTwoSided(doc) && !doc.isRotary;

/** The bar a round job is cut from, as big as the drawing makes it. Null for flat stock. */
export function barOf(doc: CADDocument): Bar | null {
  if (!doc.isRotary) return null;
  const wraps = (doc.rotary ?? defaultRotarySettings(doc)).wrapAxis;
  const round = wraps === "x" ? doc.canvas.width : doc.canvas.height;
  return { radius: round / (2 * Math.PI), wraps };
}

/**
 * The toolpaths that take nothing off. One that cuts nothing on this sheet may cut on
 * another, and for some that is what they are for.
 */
export function cutNothing(
  sheets: readonly { ops: readonly CAMOperation[]; silent: readonly string[] }[],
): CAMOperation[] {
  const cut = new Set(
    sheets.flatMap((s) => s.ops.filter((op) => !s.silent.includes(op.id)).map((op) => op.id)),
  );
  const nothing = new Map<string, CAMOperation>();
  for (const s of sheets)
    for (const op of s.ops)
      if (!cut.has(op.id) && OP_EXPECTED_TO_CUT[op.type]) nothing.set(op.id, op);
  return [...nothing.values()];
}

/** Everything the cuts are made from. Selecting a shape does not change it. */
const contentKey = (doc: CADDocument): string =>
  JSON.stringify({ ...serializeDoc(doc, "", { embedImages: false }), cutsView: undefined });

const ease = (k: number): number => (k < 0.5 ? 2 * k * k : 1 - (2 - 2 * k) ** 2 / 2);

export interface CutsViewHost {
  doc: CADDocument;
  view: Viewport;
  /** The drawing's canvas, and the element it is in. */
  canvas: HTMLElement;
  host: HTMLElement;
  requestRender: () => void;
  /** Compare With shows two drawings, and neither one's cuts. */
  comparing: () => boolean;
  /** The user has set how strongly the cuts show: it belongs in the file. */
  settingChanged: () => void;
}

export class CutsView {
  private readonly prefs = readPrefs();
  /** The slider is at 0, and the material shows only because the view is turned. */
  private lifted = false;
  /** Where the handle turns the view to: where it was last turned to. */
  private lastTurn = { ...FIRST_TURN };
  private moving: { end: () => void; frame: number } | null = null;

  /** Undefined until first wanted; null when the browser cannot. */
  private layer: CutsLayer | null | undefined;
  private timer: number | null = null;
  private busyTimer: number | null = null;
  /** Bumped by every rebuild; an older one that is still going stops at its next sheet. */
  private run = 0;
  private doneKey: string | null = null;
  private sheetKeys: (string | undefined)[] = [];
  private silent: (string[] | undefined)[] = [];
  private readonly player: CutsPlayer;
  /** What the slider is at while the cutting is played: it has a setting of its own then. */
  private simulated = FIRST_SIMULATED;
  private wasPlaying = false;
  /**
   * The slider came down for drawing: high up, what is being drawn would not show.
   * Until the user moves it: going back up by itself would hide what was just drawn.
   */
  private lowered = false;
  /** How many shapes there were, or null while a design is being opened. */
  private shapes: number | null = null;
  /** Where a banana lies for scale. Only to look at: it is not in the file or the program. */
  private banana: Vec2 | null = null;
  /** The note put away last. It stays away until it says something else. */
  private dismissed = "";

  private readonly el = document.createElement("div");
  private readonly turnBtn = document.createElement("button");
  private readonly label = document.createElement("span");
  private readonly slider = document.createElement("input");
  private readonly value = document.createElement("output");
  private readonly sides = document.createElement("span");
  private readonly bananaBtn = document.createElement("button");
  private readonly note = document.createElement("div");

  constructor(private readonly on: CutsViewHost) {
    this.player = new CutsPlayer({
      doc: on.doc,
      programs: () => this.programs(),
      current: () => (hasTwoSides(on.doc) ? this.side : this.sheetInView()),
      begin: (p, hm) => this.begin(p, hm),
      cut: (k, heights, box) => this.layer?.patch(k, heights, box),
      tool: (k, at) => this.layer?.setTool(k, at),
      changed: () => this.playChanged(),
      redraw: () => {
        if (this.layer && !this.layer.canvas.hidden) this.layer.draw(on.view);
        else on.requestRender();
      },
      requestRender: on.requestRender,
    });
    this.build();
    on.doc.onChange(() => {
      this.countShapes();
      this.sameStock();
      this.refreshControl();
      this.schedule();
    });
    onLocaleChange(() => this.relabel());
    this.relabel();
    this.sameStock();
    this.refreshControl();
    this.schedule(0);
  }

  // --- what there is ----------------------------------------------------------

  /** False when there is no material to show. */
  get available(): boolean {
    return !this.on.doc.isTufting && !this.on.comparing();
  }
  get shown(): boolean {
    return this.available && (this.lifted || this.player.active || this.own > 0);
  }
  /** Seen from an angle. */
  get turned(): boolean {
    return this.on.view.tilted;
  }
  /** Showing a bar rather than a drawing: there is nothing to pick or draw on. */
  get rolled(): boolean {
    return this.on.doc.isRotary && this.on.view.tilted;
  }
  get playable(): boolean {
    const { doc } = this.on;
    return this.available && !doc.isRotary && doc.operations.length > 0;
  }
  get playing(): boolean {
    return this.player.active;
  }
  /** Which face of a two-sided job is up: 0 for side A, as drawn. */
  private get side(): 0 | 1 {
    return this.on.view.over ? 1 : 0;
  }
  get autoTop(): boolean {
    return this.prefs.autoTop;
  }
  toggleAutoTop(): void {
    this.prefs.autoTop = !this.prefs.autoTop;
    this.save();
  }

  /** Where the user has the slider for this drawing, when nothing is being played. */
  private get own(): number {
    const set = this.on.doc.cutsView?.show ?? this.prefs.amount;
    return this.lowered ? Math.min(set, WHILE_DRAWING) : set;
  }

  /** What the slider shows: how strongly the material is drawn, 0 to 1. */
  private get amount(): number {
    if (this.player.active) return this.simulated;
    const amount = this.own;
    // Turning brings the material up, but not over what was just drawn.
    const last = this.lowered ? Math.min(this.prefs.last, LINES_AND_CUTS) : this.prefs.last;
    const turned = 1 - this.on.view.facing;
    const towards = (full: number) => amount + (full - amount) * turned;
    // There is no drawing over a bar for it to let through.
    if (this.on.doc.isRotary) return this.shown ? towards(1) : 0;
    return this.lifted ? towards(last) : amount;
  }

  /** Whether there is a view to turn changed: another kind of stock, or Compare With. */
  refresh(): void {
    if (!this.available) {
      this.player.stop();
      this.landed();
    }
    this.refreshControl();
    this.schedule();
  }

  /** Another kind of stock is another kind of view: nothing of the old one may stay. */
  private sameStock(): void {
    const { view, doc } = this.on;
    const lowest = doc.isRotary ? -Math.PI / 2 : MIN_PITCH;
    if (view.lowest !== lowest) {
      this.finishTurn();
      this.landed();
      view.lowest = lowest;
      this.player.drop();
    }
    if (!view.over) return;
    if (!hasTwoSides(doc)) this.toTop();
    else if (!this.moving) view.turnOver(this.overAt(-1), this.middle());
  }

  /** How far round a job is that is turned over the way it is on the machine. */
  private overAt(k: number): NonNullable<Viewport["over"]> {
    const { doc } = this.on;
    const { x, y, width, height } = stockBox(doc);
    const axis = doc.flip?.axis ?? "h";
    return { axis, at: axis === "h" ? x + width / 2 : y + height / 2, k };
  }

  /** What to fit in the view to see all of `b`: how much of it is under the drawing and over it. */
  extent(b: Bounds): [Bounds, number, number] {
    const { doc } = this.on;
    const bar = this.rolled ? barOf(doc) : null;
    if (!bar) return [b, doc.stockThickness, 0];
    const { radius: r, wraps } = bar;
    const { width, height } = doc.canvas;
    const box =
      wraps === "x"
        ? { min: { x: width / 2 - r, y: 0 }, max: { x: width / 2 + r, y: height } }
        : { min: { x: 0, y: height / 2 - r }, max: { x: width, y: height / 2 + r } };
    return [box, r, r];
  }

  /** Draw the material for this frame. Returns what the drawing should allow for: see Renderer. */
  paint(tool: string): Pick<Renderer, "under" | "notes"> & { drawn: boolean } {
    const { view } = this.on;
    const amount = this.amount;
    if (this.layer) {
      this.layer.only = hasTwoSides(this.on.doc) ? this.sideUp() : null;
      this.layer.banana = this.bananaSeen ? this.bananaOnFace() : null;
    }
    const ready = this.shown && amount > 0 && !!this.layer?.ready;
    const banana = this.bananaDiscs();
    const under = ready || banana.length > 0;
    this.on.canvas.style.opacity = this.on.doc.isRotary ? String(view.facing) : "";
    if (this.layer) {
      this.layer.canvas.hidden = !under;
      this.layer.amount = ready ? amount : 0;
      if (under) this.layer.draw(view);
    }
    this.drawHandle();
    if (this.lifted || this.on.doc.isRotary) this.refreshControl();
    // A drawing tool needs the drawing and its grid, however far the slider is up and
    // whichever way the view is turned.
    const looking = LOOKING_TOOLS.has(tool);
    return {
      under: under
        ? {
            amount: ready ? amount : 0,
            drawing: ready && looking ? drawingOver(amount) : 1,
            ...(banana.length > 0 && { banana }),
          }
        : null,
      notes: looking ? view.facing : 1,
      drawn: !this.on.doc.isRotary || view.facing > 0,
    };
  }

  /** It would roll off a bar. */
  private get bananaSeen(): boolean {
    return this.banana !== null && this.available && !this.on.doc.isRotary;
  }

  /** Put a banana in the middle of the view, or take it away. */
  toggleBanana(): void {
    if (this.bananaSeen) {
      this.banana = null;
    } else {
      if (!this.ensureLayer()) {
        toast(t("cuts.noWebgl2"));
        return;
      }
      this.finishTurn();
      this.banana = this.middle();
    }
    this.refreshControl();
    this.on.requestRender();
  }

  /** Whether the banana is at this place on the canvas. */
  bananaAt(p: Vec2): boolean {
    return this.bananaDiscs().some((d) => Math.hypot(p.x - d.x, p.y - d.y) <= Math.max(d.r, 5));
  }

  /** Move the banana this far over the material, mm. */
  moveBanana(dx: number, dy: number): void {
    if (!this.banana) return;
    this.banana = { x: this.banana.x + dx, y: this.banana.y + dy };
    this.on.requestRender();
  }

  /** What the banana covers of the canvas, px. */
  private bananaDiscs(): Disc[] {
    const at = this.bananaSeen ? this.bananaOnFace() : null;
    if (!at) return [];
    const view = this.on.view.ofFace();
    const rise = view.turned ? Math.cos(view.pitch) * view.scale : 0;
    return bananaBalls().map((b) => {
      const { x, y } = view.worldOnScreen({ x: at.x + b.x, y: at.y + b.y });
      return { x, y: y - b.z * rise, r: b.r * view.scale };
    });
  }

  /** Where the banana is on the face that is up: side B has its own left and right. */
  private bananaOnFace(): Vec2 | null {
    const { banana, on } = this;
    const { over } = on.view;
    if (!banana || !over || !this.sideUp()) return banana;
    return over.axis === "h"
      ? { x: 2 * over.at - banana.x, y: banana.y }
      : { x: banana.x, y: 2 * over.at - banana.y };
  }

  /** The face to show: they change over when the part is on its edge. */
  private sideUp(): number {
    return (this.on.view.over?.k ?? 1) < 0 ? 1 : 0;
  }

  // --- the slider -------------------------------------------------------------

  /** Show the cuts, or put them away: the keyboard's end of the slider. */
  toggle(): void {
    if (!this.available) return;
    const { amount } = this;
    const back = this.player.active ? this.toSimulate() : this.prefs.last;
    this.setAmount(amount > 0 ? 0 : back);
    this.keepAmount(amount);
  }

  /** A new project starts as this user likes to look at one, and its file will say so. */
  startProject(): void {
    if (this.prefs.amount > 0) this.on.doc.cutsView = { show: this.prefs.amount };
  }

  /** How strongly the cutting is to be played: never too faint to follow. */
  private toSimulate(): number {
    const set = this.on.doc.cutsView?.simulate ?? 0;
    return set >= FAINT ? set : FIRST_SIMULATED;
  }

  /** The slider moves: the simulation's setting while one plays, the drawing's own if not. */
  private setAmount(amount: number): void {
    if (this.player.active) {
      this.simulated = amount;
    } else {
      const was = this.shown;
      this.lifted = this.lowered = false;
      this.prefs.amount = amount;
      this.on.doc.cutsView = { ...this.on.doc.cutsView, show: amount };
      if (this.shown !== was) this.schedule(0);
    }
    this.refreshControl();
    this.on.requestRender();
  }

  /**
   * The slider was let go. `clear`: what to come back to, if that was easy to see. Not
   * what a slider goes through on its way to 0.
   */
  private keepAmount(clear: number): void {
    const { doc } = this.on;
    if (clear >= FAINT) {
      if (this.player.active) doc.cutsView = { ...doc.cutsView, simulate: clear };
      else this.prefs.last = clear;
    }
    this.save();
    this.on.settingChanged();
  }

  private save(): void {
    try {
      localStorage.setItem(StorageKeys.cutsView, JSON.stringify(this.prefs));
    } catch {
      // Private browsing or a full store: it holds until the page closes.
    }
  }

  // --- turning ----------------------------------------------------------------

  /** The material has to be easy to see now, wherever the slider is. */
  private lift(): void {
    if (this.lifted || this.own >= FAINT || this.layer === null) return;
    const was = this.shown;
    this.lifted = true;
    if (!was) this.schedule(0);
  }

  /** The user has started to turn the view by hand. */
  beginTurn(): void {
    this.finishTurn();
    // Once it is turned, the slider is where the user wants it.
    if (!this.on.view.turned) this.lift();
  }

  turnBy(dx: number, dy: number): void {
    this.on.view.orbit(dx, dy, this.middle());
    this.on.requestRender();
  }

  endTurn(): void {
    const { view } = this.on;
    if (view.nearlyDown) this.straighten();
    // One worth coming back to: from nearly above, a click on the handle would show no depth.
    else if (view.pitch < SEEN_FROM_ABOVE) this.lastTurn = { yaw: view.yaw, pitch: view.pitch };
  }

  /** Straight down if the view is turned, and back to where it was turned to if not. */
  toggleTurn(): void {
    if (!this.available) return;
    this.finishTurn();
    if (this.turned) {
      this.straighten();
      return;
    }
    this.lift();
    this.moveTo(this.lastTurn.yaw, this.lastTurn.pitch);
  }

  /** Straight down on the face that is up. */
  private straighten(): void {
    this.finishTurn();
    this.moveTo(0, Math.PI / 2, () => {
      if (!this.side) this.landed();
    });
  }

  /** The drawing as it is drawn: straight down, side A up. */
  toTop(): void {
    this.finishTurn();
    const { view } = this.on;
    if (view.over) this.player.stop();
    if (view.turned || this.lifted) this.moveTo(0, Math.PI / 2, () => this.landed(), 1);
  }

  /** Turn the part over to its other face, as on the machine. */
  private showSide(side: 0 | 1): void {
    this.finishTurn();
    if (side === this.side) return;
    this.player.stop();
    this.lift();
    const { yaw, pitch } = this.on.view;
    this.moveTo(yaw, pitch, () => !side && !this.turned && this.landed(), side ? -1 : 1);
  }

  /** Bring the slider down, for something that is or will be only lines. */
  private showLines(): void {
    this.simulated = Math.min(this.simulated, WHILE_DRAWING);
    if (this.lowered) return;
    this.lowered = true;
    this.refreshControl();
    this.on.requestRender();
  }

  /** A new shape is not cut by anything yet: at the top of the slider it would not show. */
  private countShapes(): void {
    const { length } = this.on.doc.entities;
    if (this.shapes === null) return;
    if (length > this.shapes) this.showLines();
    this.shapes = length;
  }

  /** A tool was picked. */
  toolPicked(id: string): void {
    if (!LOOKING_TOOLS.has(id)) this.showLines();
    if ((this.prefs.autoTop || this.on.doc.isRotary) && !LOOKING_TOOLS.has(id)) this.toTop();
  }

  /** Looking straight down again: material that came in for the turn goes. */
  private landed(): void {
    this.on.view.lookDown(this.middle());
    if (!this.lifted || this.player.active) return;
    this.lifted = false;
    this.refreshControl();
    this.schedule();
  }

  /**
   * Turn there over a moment, so that where everything went can be followed. `k`: turn
   * the part over too, to its other face (-1) or back (1).
   */
  private moveTo(yaw: number, pitch: number, then?: () => void, k?: number): void {
    const { view } = this.on;
    const about = this.middle();
    const from = { yaw: view.yaw, pitch: view.pitch, k: view.over?.k ?? 1 };
    const over = k !== undefined && k !== from.k;
    const end = () => {
      this.moving = null;
      if (over) view.turnOver(k === 1 ? null : this.overAt(k), about);
      view.turnTo(yaw, pitch, about);
      then?.();
      this.refreshControl();
      this.on.requestRender();
    };
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      end();
      return;
    }
    const start = performance.now();
    const step = (now: number) => {
      const done = Math.min(1, Math.max(0, (now - start) / (over ? OVER_MS : TURN_MS)));
      if (done === 1) {
        end();
        return;
      }
      const e = ease(done);
      if (over) {
        // Seen from above, a part going round gets narrower by the cosine of how far it is.
        const wide = Math.cos(Math.PI * e) * from.k;
        view.turnOver(this.overAt(Math.abs(wide) < THINNEST ? THINNEST : wide), about);
      }
      view.turnTo(
        from.yaw + (yaw - from.yaw) * e,
        from.pitch + (pitch - from.pitch) * e,
        about,
      );
      this.on.requestRender();
      this.moving = { end, frame: requestAnimationFrame(step) };
    };
    this.moving = { end, frame: requestAnimationFrame(step) };
  }

  /** The user did something while the view was still moving: be where it was going. */
  finishTurn(): void {
    if (!this.moving) return;
    cancelAnimationFrame(this.moving.frame);
    this.moving.end();
  }

  /** The point to turn about: the middle of the view, or the nearest of the stock to it. */
  private middle(): Vec2 {
    const { view, doc } = this.on;
    // A bar turns about itself.
    if (doc.isRotary) return { x: doc.canvas.width / 2, y: doc.canvas.height / 2 };
    const c = view.screenToWorld(view.screenToPlane({ x: view.width / 2, y: view.height / 2 }));
    const rects = sheetRects(doc);
    const x0 = Math.min(...rects.map((r) => r.x));
    const y0 = Math.min(...rects.map((r) => r.y));
    const x1 = Math.max(...rects.map((r) => r.x + r.width));
    const y1 = Math.max(...rects.map((r) => r.y + r.height));
    return { x: Math.min(x1, Math.max(x0, c.x)), y: Math.min(y1, Math.max(y0, c.y)) };
  }

  // --- playing ----------------------------------------------------------------

  /** What can be played: every sheet, or the face that is up. */
  private programs(): Program[] {
    const { doc } = this.on;
    const jobs = cutsJobs(doc).map((job, sheet) => ({ ...job, sheet, name: "" }));
    if (hasTwoSides(doc)) return jobs.slice(this.side, this.side + 1);
    if (jobs.length === 1) return jobs;
    return jobs.map((job, k) => ({
      ...job,
      name: sheetName(doc, k + 1, jobs.length, job.doc.stockThickness),
    }));
  }

  /** What is in front of the user, as a document of its own: one sheet, or one side. */
  inView(): { ops: CAMOperation[]; doc: CADDocument } {
    const { doc } = this.on;
    if (hasTwoSides(doc)) return cutsJobs(doc)[this.side];
    return cutsJobs(doc)[onSeveralSheets(doc) ? this.sheetInView() : 0];
  }

  /** The sheet nearest the middle of the view. */
  private sheetInView(): number {
    const c = this.middle();
    let nearest = 0;
    let least = Infinity;
    sheetRects(this.on.doc).forEach((r, k) => {
      const dx = Math.max(r.x - c.x, 0, c.x - r.x - r.width);
      const dy = Math.max(r.y - c.y, 0, c.y - r.y - r.height);
      const d = Math.hypot(dx, dy);
      if (d < least) [nearest, least] = [k, d];
    });
    return nearest;
  }

  private begin(p: Program, hm: HeightMap): boolean {
    const layer = this.ensureLayer();
    if (!layer) {
      this.cannot();
      return false;
    }
    const job = cutsJobs(this.on.doc)[p.sheet];
    if (!job) return false;
    this.silent[p.sheet] = hm.silentOpIds ?? [];
    layer.setSheet(p.sheet, hm, job.rect);
    this.sheetKeys[p.sheet] = this.keyOf(job, p.sheet);
    this.run++; // one being worked out may be this sheet, and would be put over the playing
    this.doneKey = null;
    this.schedule(0);
    return true;
  }

  /** Play the job, or leave the playing. */
  togglePlay(): void {
    if (this.player.active) this.player.stop();
    else if (this.playable) this.player.toggle();
  }

  /** Playing started or stopped. */
  private playChanged(): void {
    const { active } = this.player;
    if (active && (!this.wasPlaying || this.simulated < FAINT)) this.simulated = this.toSimulate();
    this.wasPlaying = active;
    if (active) this.lift();
    else if (this.lifted && !this.on.view.turned) this.landed();
    this.refreshControl();
    this.on.requestRender();
  }

  // --- working the cuts out ---------------------------------------------------

  /** Another document is open. Its drawing must never be seen over the last one's cuts. */
  forget(): void {
    this.lowered = false;
    this.banana = null;
    // Its shapes are not new ones. It is opened in one go, right after this.
    this.shapes = null;
    window.setTimeout(() => {
      this.shapes = this.on.doc.entities.length;
    });
    this.finishTurn();
    this.player.drop();
    this.landed();
    this.stop();
    this.clear();
    this.schedule(0);
  }

  /** Nothing that was worked out counts any more. */
  private clear(): void {
    this.player.drop();
    this.layer?.trim(0);
    this.sheetKeys = [];
    this.silent = [];
    this.doneKey = null;
  }

  private stop(): void {
    this.run++;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    this.setBusy(false);
  }

  private schedule(delay = SETTLE_MS): void {
    if (!this.shown) {
      this.stop();
      return;
    }
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = null;
      this.rebuild().catch((e) => {
        // Nothing is better than cuts that are not this drawing's.
        captureError(e);
        this.clear();
        this.setBusy(false);
        this.on.requestRender();
      });
    }, delay);
  }

  private ensureLayer(): CutsLayer | null {
    if (this.layer === undefined) {
      this.layer = null; // stays that way if this fails: once is enough to be told
      this.layer = CutsLayer.create(() => {
        this.clear();
        this.schedule(0);
      });
      if (this.layer) this.on.host.prepend(this.layer.canvas);
    }
    return this.layer;
  }

  private cannot(): void {
    toast(t("cuts.noWebgl2"));
    this.setAmount(0);
  }

  /** One sheet's content. Side B's document differs from side A's, but not by much. */
  private keyOf(job: CutsJob, k: number): string {
    return `${k} ${contentKey(job.doc)}`;
  }

  private async rebuild(): Promise<void> {
    const layer = this.ensureLayer();
    if (!layer) {
      this.cannot();
      return;
    }
    const run = ++this.run;
    const whole = contentKey(this.on.doc);
    if (whole === this.doneKey) return;
    this.doneKey = null; // until every sheet is this version
    this.setBusy(true);
    layer.bar = barOf(this.on.doc);
    const jobs = cutsJobs(this.on.doc);
    for (const [k, job] of jobs.entries()) {
      const key = this.keyOf(job, k);
      if (this.sheetKeys[k] === key) continue; // the edit was on another sheet
      if (this.player.sheet === k) this.player.drop(); // what it plays is not the job any more
      const hm = await rasterizeStockInWorker(job.doc, job.ops).catch(() => null);
      // Changed, switched off or replaced meanwhile: a newer run has it, or none is wanted.
      if (run !== this.run) return;
      const map = hm ?? rasterizeStock(job.ops, job.doc);
      this.silent[k] = map.silentOpIds ?? [];
      layer.setSheet(k, map, job.rect);
      this.sheetKeys[k] = key;
      this.on.requestRender();
    }
    layer.trim(jobs.length);
    this.sheetKeys.length = this.silent.length = jobs.length;
    this.doneKey = whole;
    this.setBusy(false);
    this.say(jobs);
    this.on.requestRender();
  }

  /** Say so when the picture is behind the drawing, but only when it is for a while. */
  private setBusy(on: boolean): void {
    if (this.busyTimer !== null) window.clearTimeout(this.busyTimer);
    this.busyTimer = null;
    if (on) {
      this.busyTimer = window.setTimeout(() => this.showBusy(true), BUSY_AFTER_MS);
    } else this.showBusy(false);
  }

  private showBusy(on: boolean): void {
    this.el.setAttribute("aria-busy", String(on));
    this.refreshControl();
  }

  // --- the control ------------------------------------------------------------

  private build(): void {
    this.el.className = "cuts-control";

    this.turnBtn.type = "button";
    this.turnBtn.className = "cuts-turn";
    this.turnBtn.innerHTML = '<svg viewBox="-4 -4 52 52" aria-hidden="true"></svg>';
    this.bindHandle();

    const field = document.createElement("label");
    field.className = "cuts-field";
    this.slider.type = "range";
    this.slider.min = "0";
    this.slider.max = "100";
    this.slider.step = "1";
    this.slider.addEventListener("input", () => this.setAmount(Number(this.slider.value) / 100));
    // Where it is let go, not what it goes through on its way to 0.
    this.slider.addEventListener("change", () => this.keepAmount(this.amount));
    // The editor's keys are off while a control has the focus, so a mouse does not leave it there.
    this.slider.addEventListener("pointerup", () => this.slider.blur());
    field.append(this.label, this.slider, this.value);

    this.sides.className = "cuts-sides";
    for (const side of [0, 1] as const) {
      const b = document.createElement("button");
      b.type = "button";
      b.addEventListener("click", () => {
        this.showSide(side);
        b.blur();
      });
      this.sides.append(b);
    }

    this.bananaBtn.type = "button";
    this.bananaBtn.className = "cuts-banana";
    this.bananaBtn.textContent = "🍌"; // allowed by name in test/noEmojiIcons.test.ts
    this.bananaBtn.addEventListener("click", () => {
      this.toggleBanana();
      this.bananaBtn.blur(); // the editor's keys are off while a control has the focus
    });

    this.note.className = "cuts-note";
    this.on.host.appendChild(this.note);
    // Under the drawing, not over it.
    this.el.append(
      this.turnBtn,
      field,
      this.sides,
      this.bananaBtn,
      this.player.button,
      this.player.row,
    );
    this.on.host.after(this.el);
  }

  /** What the picture leaves out or cannot tell: see `cuts.*` in the dictionaries. */
  private say(jobs: CutsJob[]): void {
    const { doc } = this.on;
    const has = (type: CAMOperation["type"]) => doc.operations.some((op) => op.type === type);
    const lines: string[] = [];
    if (doc.operations.length === 0)
      lines.push(t(doc.isLaser ? "cuts.addToolpathLaser" : "cuts.addToolpathMill"));
    if (has("inlay")) lines.push(t("cuts.inlayBoardA"));
    // The height map keeps one height for each spot; see OP_EXPECTED_TO_CUT.
    if (has("thread")) lines.push(t("cuts.threadNote"));
    const nothing = cutNothing(jobs.map((j, k) => ({ ops: j.ops, silent: this.silent[k] ?? [] })));
    if (nothing.length > 0) lines.push(tPlural("cuts.silentOps", nothing.length));
    for (const op of nothing) {
      const why = checkOpMachinability(doc, op)[0];
      lines.push(
        why
          ? `${op.name}: ${lintMessage(why).replace(/^"[^"]*":\s*/, "")}`
          : t("cuts.nothingToCut", { name: op.name }),
      );
    }

    const text = lines.join("\n");
    if (text === this.note.dataset.text) return;
    this.note.dataset.text = text;
    this.note.classList.toggle("warn", nothing.length > 0);
    const close = document.createElement("button");
    close.type = "button";
    close.className = "cuts-close";
    close.textContent = "✕";
    close.title = t("common.close");
    close.setAttribute("aria-label", close.title);
    close.addEventListener("click", () => {
      this.dismissed = text;
      this.refreshControl();
    });
    const words = document.createElement("div");
    words.append(
      ...lines.map((line) => {
        const p = document.createElement("p");
        p.textContent = line;
        return p;
      }),
    );
    this.note.replaceChildren(words, close);
    this.refreshControl();
  }

  /** Drag the handle to turn the view, click it for straight down and back, arrows to nudge. */
  private bindHandle(): void {
    const b = this.turnBtn;
    let last: Vec2 | null = null;
    let dragged = false;
    b.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      last = { x: e.clientX, y: e.clientY };
      dragged = false;
      b.setPointerCapture(e.pointerId);
    });
    b.addEventListener("pointermove", (e) => {
      if (!last) return;
      const [dx, dy] = [e.clientX - last.x, e.clientY - last.y];
      if (!dragged) {
        if (Math.hypot(dx, dy) < 4) return;
        dragged = true;
        this.beginTurn();
      }
      last = { x: e.clientX, y: e.clientY };
      this.turnBy(dx, dy);
    });
    const done = () => {
      if (dragged) this.endTurn();
      last = null;
    };
    b.addEventListener("pointerup", done);
    b.addEventListener("pointercancel", done);
    b.addEventListener("click", () => {
      if (!dragged) this.toggleTurn();
      dragged = false;
      b.blur();
    });
    b.addEventListener("keydown", (e) => {
      const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!dir) return;
      // The arrows also nudge the selected shape.
      e.preventDefault();
      e.stopPropagation();
      this.beginTurn();
      this.turnBy(dir[0] * 20, dir[1] * 20);
      this.endTurn();
    });
  }

  private drawHandle(): void {
    const { yaw, pitch, over } = this.on.view;
    const svg = this.turnBtn.firstElementChild;
    const flipped = over && over.k < 0 ? over.axis : null;
    const now = `${yaw.toFixed(3)},${pitch.toFixed(3)},${flipped}`;
    if (!svg || this.turnBtn.dataset.angle === now) return;
    this.turnBtn.dataset.angle = now;
    svg.innerHTML = axisTriad(yaw, pitch, flipped);
    this.turnBtn.classList.toggle("turned", this.turned);
  }

  private relabel(): void {
    this.label.textContent = t("cuts.show");
    this.slider.title = t("cuts.showTip");
    this.turnBtn.title = t("cuts.turnTip");
    this.turnBtn.setAttribute("aria-label", t("cuts.turn"));
    for (const [k, side] of ["A", "B"].entries()) {
      const b = this.sides.children[k] as HTMLElement;
      b.textContent = t(`cuts.side${side}`);
      b.title = t(`cuts.side${side}Tip`);
    }
    this.bananaBtn.title = t("cuts.bananaTip");
    this.bananaBtn.setAttribute("aria-label", t("cuts.banana"));
    this.player.relabel();
    delete this.note.dataset.text;
    if (this.shown && this.doneKey) this.say(cutsJobs(this.on.doc));
    this.refreshControl();
  }

  private refreshControl(): void {
    this.el.hidden = !this.available;
    const pct = Math.round(this.amount * 100);
    this.slider.value = String(pct);
    this.slider.disabled = this.rolled; // a bar has no drawing over it to let through
    this.value.textContent = this.el.getAttribute("aria-busy") === "true" ? "…" : `${pct}%`;
    const { doc } = this.on;
    this.sides.hidden = !hasTwoSides(doc);
    const up = this.sideUp();
    for (const [k, b] of [...this.sides.children].entries()) {
      b.classList.toggle("active", k === up);
      b.setAttribute("aria-pressed", String(k === up));
    }
    this.bananaBtn.hidden = doc.isRotary;
    this.bananaBtn.classList.toggle("active", this.bananaSeen);
    this.bananaBtn.setAttribute("aria-pressed", String(this.bananaSeen));
    // The tool is not drawn on a bar.
    this.player.button.hidden = !this.playable;
    const { text = "" } = this.note.dataset;
    this.note.hidden = !this.available || !this.shown || text === "" || text === this.dismissed;
  }
}
