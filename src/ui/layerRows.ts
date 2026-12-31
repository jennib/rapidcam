/**
 * A layer in the Design Tree (ui/designTree.ts): what its row carries besides the name,
 * the eye and the lock every folder there has, and the lines under it.
 */

import { loadPresets } from "../cam/laserPresets";
import { expandOpPatternTargets } from "../cam/patternExpand";
import { DEFAULTS, getAssociatedOperations, type LaserJobKind } from "../cam/types";
import { formatLength, fromMM, parseLength, toMM } from "../core/units";
import { t, tPlural } from "../i18n";
import type { CADDocument, LayerDef } from "../model/document";
import { uniqueId } from "../model/ids";
import type { ContextMenu } from "./contextMenu";
import { jobKindLabels, presetKindLabel } from "./laserLabels";
import { confirmDialog } from "./modal";
import { STATE_ICONS } from "./stateIcons";
import { toast } from "./toast";

export class LayerRows {
  constructor(
    private readonly doc: CADDocument,
    private readonly pushHistory: () => void,
    private readonly menu: ContextMenu,
    /** Edit the layer's name in its row. */
    private readonly rename: (layer: LayerDef) => void,
    private readonly redraw: () => void,
  ) {}

  /** `LAYERS … + New Layer` */
  heading(): HTMLElement {
    const el = document.createElement("div");
    el.className = "tree-heading";
    const title = document.createElement("span");
    title.className = "tree-heading-title";
    title.textContent = t("layers.title");
    const add = document.createElement("button");
    add.className = "layer-add-btn";
    add.textContent = t("layers.newLayer");
    add.addEventListener("click", () => {
      this.pushHistory();
      const newLayer: LayerDef = {
        id: uniqueId("layer"),
        name: t("layers.newLayerName", { n: this.doc.layers.length + 1 }),
        color: "#10b981", // default new layer color (emerald)
        visible: true,
        locked: false,
      };
      this.doc.layers.push(newLayer);
      this.doc.activeLayerId = newLayer.id;
      this.doc.emitChange();
    });
    el.append(title, add);
    return el;
  }

  /** Put the layer's own controls into its folder row: `arrow | name | eye lock`. */
  dress(layer: LayerDef, row: HTMLElement): void {
    row.classList.add("layer-row");
    row.dataset.layer = layer.id;
    const active = this.doc.activeLayerId === layer.id;
    row.classList.toggle("active-layer", active);

    const label = row.querySelector(".tree-label-group") as HTMLElement;
    // With one layer there is nothing to choose.
    if (this.doc.layers.length > 1) {
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "activeLayer";
      radio.checked = active;
      radio.title = t("layers.setActive");
      radio.addEventListener("click", () => {
        this.doc.activeLayerId = layer.id;
        this.doc.emitChange();
      });
      label.before(radio);
    }
    label.before(this.colourInput(layer));

    const actions = row.querySelector(".tree-actions") as HTMLElement;
    // Laser documents only, and never on a workholding layer: a clamp isn't cut, so power
    // and speed for it would be meaningless.
    if (this.doc.isLaser && !layer.fixture) {
      const on = layer.laser !== undefined;
      actions.prepend(
        this.button(
          "layer-beam-toggle",
          STATE_ICONS.bolt,
          on,
          on ? "layers.beamTipOn" : "layers.beamTipOff",
          () => this.toggleBeam(layer),
        ),
      );
    }
    if (layer.fixture) {
      actions.prepend(
        this.button("layer-fixture-toggle", STATE_ICONS.clamp, true, "layers.fixtureTipOn", () =>
          this.toggleFixture(layer),
        ),
      );
    }
    const more = this.button("layer-more", "⋯", false, "layers.moreTip", () => {
      const r = more.getBoundingClientRect();
      this.showMenu(r.left, r.bottom + 2, layer);
    });
    more.setAttribute("aria-haspopup", "menu");
    actions.append(more);

    row.addEventListener("contextmenu", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      this.showMenu(ev.clientX, ev.clientY, layer);
    });
  }

  /** What stands under the row, folded or not. */
  under(layer: LayerDef): HTMLElement[] {
    if (layer.fixture) return [this.clampRow(layer)];
    return this.doc.isLaser && layer.laser ? [this.beamRow(layer)] : [];
  }

  private button(
    cls: string,
    icon: string,
    on: boolean,
    tip: string,
    onClick: () => void,
  ): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.className = `tree-action-btn ${cls}`;
    btn.classList.toggle("on", on);
    btn.innerHTML = icon;
    btn.title = t(tip);
    btn.setAttribute("aria-label", btn.title);
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      onClick();
    });
    return btn;
  }

  private colourInput(layer: LayerDef): HTMLInputElement {
    // Styling lives in `.layer-color`: `border: none` alone does NOT flatten an
    // <input type="color">, the browser draws the swatch inside its own padded wrapper.
    const inp = document.createElement("input");
    inp.type = "color";
    inp.className = "layer-color";
    inp.value = layer.color;
    inp.title = t("layers.colorTip", { color: layer.color });
    inp.addEventListener("change", () => {
      this.pushHistory();
      layer.color = inp.value;
      this.doc.emitChange();
    });
    return inp;
  }

  private toggleBeam(layer: LayerDef): void {
    this.pushHistory();
    layer.laser = layer.laser
      ? undefined
      : // The same numbers a new operation would have used anyway, so enabling a recipe
        // changes nothing until the user tunes it. See cam/laserPresets.ts for why nothing
        // here ships pre-seeded with material figures somebody might trust.
        {
          feedrate: DEFAULTS.feedrate,
          laserPower: DEFAULTS.laserPower,
          laserPasses: DEFAULTS.laserPasses,
        };
    this.doc.emitChange();
  }

  /**
   * Closed shapes on a workholding layer are clamps and keep-outs: not machined, and
   * pre-flight flags any move that would hit one.
   */
  private toggleFixture(layer: LayerDef): void {
    this.pushHistory();
    layer.fixture = !layer.fixture;
    if (!layer.fixture) layer.fixtureHeight = undefined;
    else if (!(layer.fixtureHeight && layer.fixtureHeight > 0)) layer.fixtureHeight = 20;
    this.doc.emitChange();
  }

  /**
   * Default clamp height above the stock top. In the project's display unit, not raw mm:
   * this field once wrote `fixtureHeight` (always mm) directly, so half an inch typed in an
   * inch project was stored as half a MILLIMETRE, in the one place that exists to stop the
   * tool hitting a clamp.
   */
  private clampRow(layer: LayerDef): HTMLElement {
    const unit = this.doc.displayUnit;
    const row = document.createElement("label");
    row.className = "layer-beam-row layer-clamp-row";
    const name = document.createElement("span");
    name.textContent = t("layers.clampHeight");
    const inp = document.createElement("input");
    inp.type = "text";
    inp.className = "dim";
    inp.dataset.key = `clamp:${layer.id}`;
    inp.value = layer.fixtureHeight ? formatLength(layer.fixtureHeight, unit) : "";
    inp.placeholder = t("common.unset");
    inp.title = t("layers.clampHeightTip", { unit });
    inp.addEventListener("change", () => {
      this.pushHistory();
      const v = parseLength(inp.value, unit);
      layer.fixtureHeight = v !== null && v > 0 ? v : undefined;
      this.doc.emitChange();
    });
    const tag = document.createElement("span");
    tag.textContent = unit;
    row.append(name, inp, tag);
    return row;
  }

  private showMenu(x: number, y: number, layer: LayerDef): void {
    const selectedEnts = this.doc.selected;
    const canMoveSelection =
      selectedEnts.length > 0 && selectedEnts.some((e) => e.layerId !== layer.id);
    const entsOnLayer = this.doc.entitiesOnLayer(layer.id);

    this.menu.show(x, y, [
      {
        label: t("layers.moveSelectionHere"),
        enabled: canMoveSelection,
        onClick: () => {
          this.pushHistory();
          this.doc.moveEntitiesToLayer(selectedEnts, layer.id);
          toast(t("layers.movedSelection", { layer: layer.name }));
        },
      },
      {
        label: t("layers.selectAllOnLayer"),
        enabled: entsOnLayer.length > 0,
        onClick: () => {
          this.doc.clearSelection();
          for (const e of entsOnLayer) e.selected = true;
          this.doc.emitChange();
        },
      },
      {
        label: t("layers.setActive"),
        enabled: this.doc.activeLayerId !== layer.id,
        onClick: () => {
          this.doc.activeLayerId = layer.id;
          this.doc.emitChange();
        },
      },
      "sep",
      { label: t("designTree.rename"), onClick: () => this.rename(layer) },
      {
        label: `${layer.fixture ? "✓ " : ""}${t("layers.workholding")}`,
        onClick: () => this.toggleFixture(layer),
      },
      {
        label: t("layers.deleteLayer"),
        enabled: this.doc.layers.length > 1,
        onClick: () => void this.deleteLayer(layer),
      },
    ]);
  }

  private async deleteLayer(layer: LayerDef): Promise<void> {
    if (this.doc.layers.length <= 1) return;

    // Through the document, so the count matches what actually goes: the
    // hidden origin entity sits on layer-0 and is not one of the user's
    // objects (it used to be counted, and then deleted).
    const entsOnLayer = this.doc.entitiesOnLayer(layer.id);
    if (entsOnLayer.length > 0) {
      const ops = getAssociatedOperations(
        this.doc.operations.map((op) => expandOpPatternTargets(op, this.doc)),
        entsOnLayer.map((e) => e.id),
      );
      const opsNote =
        ops.length > 0
          ? `\n\n${tPlural("layers.deleteOpsWarning", entsOnLayer.length)}\n${[...new Set(ops.map((o) => o.name))].map((n) => `• ${n}`).join("\n")}`
          : "";
      const ok = await confirmDialog({
        title: t("layers.deleteTitle"),
        message: `${tPlural("layers.deleteMessage", entsOnLayer.length, { name: layer.name })}${opsNote}`,
        confirmLabel: t("common.delete"),
        danger: true,
      });
      if (!ok) return;
    }

    this.pushHistory();
    this.doc.removeLayer(layer.id);
  }

  /**
   * The beam recipe editor for one layer: power, speed, passes, and a picker to
   * fill them from a saved material preset. Sits under its layer's row so the
   * relationship is obvious, and edits are live — every toolpath cutting this
   * layer picks the numbers up at export (cam/types.ts `resolveOpLaser`), which
   * is the point: re-tune once after a test cut, not once per operation.
   */
  private beamRow(layer: LayerDef): HTMLElement {
    const unit = this.doc.displayUnit;
    const wrap = document.createElement("div");
    wrap.className = "layer-beam-row";

    // Two short lines rather than one long one: the panel is ~210px wide,
    // and a single row of three fields plus their units overflowed — the power
    // field clipped "100" to "1(" and the passes suffix wrapped onto its own line.
    const line = (): HTMLElement => {
      const el = document.createElement("div");
      el.className = "layer-beam-line";
      wrap.appendChild(el);
      return el;
    };

    const num = (
      field: string,
      value: string,
      width: string,
      title: string,
      commit: (v: number) => void,
    ): HTMLInputElement => {
      const inp = document.createElement("input");
      inp.type = "number";
      inp.className = "dim";
      inp.dataset.key = `${field}:${layer.id}`;
      inp.value = value;
      inp.style.width = width;
      inp.title = title;
      inp.min = "0";
      inp.onchange = () => {
        const v = parseFloat(inp.value);
        if (!Number.isFinite(v) || v < 0) return void this.redraw(); // reject, restore
        this.pushHistory();
        commit(v);
        this.doc.emitChange();
      };
      return inp;
    };

    const recipe = layer.laser;
    if (!recipe) return wrap;

    const unitTag = (t: string) => {
      const s = document.createElement("span");
      s.textContent = t;
      return s;
    };

    // What this layer is FOR. Full-width and first, because it is the decision
    // the rest of the row serves — and unlike the numbers it is read when
    // toolpaths are BUILT, not applied live (see cam/laserJob.ts).
    const kindSel = document.createElement("select");
    kindSel.className = "dim layer-beam-kind";
    kindSel.title = t("laser.jobTip");
    const none = document.createElement("option");
    none.value = "";
    none.textContent = t("laser.tuningOnly");
    kindSel.appendChild(none);
    for (const [k, label] of Object.entries(jobKindLabels())) {
      const o = document.createElement("option");
      o.value = k;
      o.textContent = label;
      kindSel.appendChild(o);
    }
    kindSel.value = recipe.kind ?? "";
    kindSel.onchange = () => {
      this.pushHistory();
      recipe.kind = (kindSel.value || undefined) as LaserJobKind | undefined;
      this.doc.emitChange();
    };
    const kindLine = line();
    kindLine.appendChild(kindSel);

    // Kerf side, cut only. "Auto" reads the geometry: a contour enclosed by
    // another is a hole and is compensated the other way, so a plate and its
    // holes both finish at the drawn size. Overridable because there are jobs
    // (an inlay, a press-fit) where the user wants one direction throughout.
    if (recipe.kind === "cut") {
      const sideSel = document.createElement("select");
      sideSel.className = "dim layer-beam-side";
      sideSel.title = t("laser.kerfTip");
      for (const [v, label] of [
        ["", t("laser.kerfAuto")],
        ["outside", t("laser.kerfOutside")],
        ["inside", t("laser.kerfInside")],
      ] as const) {
        const o = document.createElement("option");
        o.value = v;
        o.textContent = label;
        sideSel.appendChild(o);
      }
      sideSel.value = recipe.side ?? "";
      sideSel.onchange = () => {
        this.pushHistory();
        recipe.side = (sideSel.value || undefined) as "outside" | "inside" | undefined;
        this.doc.emitChange();
      };
      line().appendChild(sideSel);
    }

    line().append(
      num("power", String(recipe.laserPower), "38px", t("laser.powerTip"), (v) => {
        recipe.laserPower = Math.min(100, v);
      }),
      unitTag("%"),
      num(
        "speed",
        String(round3(fromMM(recipe.feedrate, unit))),
        "58px",
        t("laser.speedTip", { unit }),
        (v) => {
          // Floor at 1, exactly as the toolpath dialog's feed field does. Zero
          // is not a slow cut: it emits `F0`, which a controller rejects or
          // stalls on, and it makes the run-time estimate non-finite. This was
          // the only route in the app to such a program — the dialog clamps and
          // the file schema forbids it (exclusiveMinimum 0).
          recipe.feedrate = Math.max(1, toMM(v, unit));
        },
      ),
      unitTag(`${unit}/min`),
    );

    const second = line();
    second.append(
      num("passes", String(recipe.laserPasses), "38px", t("laser.passesTip"), (v) => {
        recipe.laserPasses = Math.max(1, Math.round(v));
      }),
      unitTag(tPlural("laser.passUnit", recipe.laserPasses)),
    );

    // Fill from a saved recipe. Every kind is offered, labelled — a layer isn't
    // itself a cut or an engrave, so narrowing the list the way the toolpath
    // dialog does would hide the very preset the user saved for this colour.
    const presets = loadPresets();
    if (presets.length > 0) {
      const sel = document.createElement("select");
      sel.className = "dim layer-beam-preset";
      sel.title = t("laser.presetTip");
      const placeholder = document.createElement("option");
      placeholder.value = "";
      placeholder.textContent = t("laser.presetPlaceholder");
      sel.appendChild(placeholder);
      for (const p of presets) {
        const o = document.createElement("option");
        o.value = p.id;
        o.textContent = t("laser.presetOption", { name: p.name, kind: presetKindLabel(p.kind) });
        sel.appendChild(o);
      }
      sel.onchange = () => {
        const p = presets.find((x) => x.id === sel.value);
        if (!p) return;
        this.pushHistory();
        // Copied by value, exactly as the toolpath dialog applies one: the
        // document must not hold a reference to a recipe living in this
        // browser's localStorage.
        layer.laser = {
          feedrate: p.feedrate,
          laserPower: p.laserPower,
          laserPasses: p.laserPasses,
          ...(p.kerfWidth !== undefined ? { kerfWidth: p.kerfWidth } : {}),
          ...(p.airAssist !== undefined ? { airAssist: p.airAssist } : {}),
        };
        this.doc.emitChange();
      };
      second.appendChild(sel);
    }

    return wrap;
  }
}

/** Trim float noise from a unit conversion without hiding a real decimal. */
function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}
