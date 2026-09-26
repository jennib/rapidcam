import type { CADDocument, LayerDef } from "../model/document";
import { uniqueId } from "../model/ids";
import { confirmDialog } from "./modal";
import { DEFAULTS, getAssociatedOperations, type LaserJobKind } from "../cam/types";
import { JOB_KIND_LABELS } from "../cam/laserJob";
import { loadPresets } from "../cam/laserPresets";
import { formatLength, fromMM, parseLength, toMM } from "../core/units";
import { STATE_ICONS } from "./stateIcons";
import { ContextMenu } from "./contextMenu";
import { toast } from "./toast";
import { blockSubtreeEntityIds } from "../model/blockTree";
import { getTreeDragPayload, setTreeDragPayload } from "./designTree";
import { onLocaleChange, t } from "../i18n";

export class LayersBar {
  private content!: HTMLElement;
  private listEl!: HTMLElement;
  private titleEl!: HTMLElement;
  private toggleBtn!: HTMLButtonElement;
  private addBtn!: HTMLButtonElement;
  private isCollapsed = false;
  private readonly menu = new ContextMenu();

  constructor(
    private host: HTMLElement,
    private doc: CADDocument,
    private pushHistory: () => void,
  ) {
    this.build();
    this.relabel();
    onLocaleChange(() => this.relabel());
    this.doc.onChange(() => this.render());
    this.render();
  }

  private build(): void {
    this.host.innerHTML = "";

    const header = document.createElement("div");
    header.className = "layers-header";

    this.titleEl = document.createElement("div");
    this.titleEl.className = "layers-title";
    this.titleEl.textContent = t("layers.title");
    header.appendChild(this.titleEl);

    this.toggleBtn = document.createElement("button");
    this.toggleBtn.className = "layers-toggle";
    this.toggleBtn.textContent = "›";
    this.toggleBtn.title = t("common.collapseExpand");
    this.toggleBtn.addEventListener("click", () => this.toggleCollapse());
    header.appendChild(this.toggleBtn);

    this.host.appendChild(header);

    this.content = document.createElement("div");
    this.content.className = "layers-content";

    this.listEl = document.createElement("div");
    this.listEl.style.display = "flex";
    this.listEl.style.flexDirection = "column";
    this.listEl.style.gap = "4px";
    this.listEl.style.marginBottom = "8px";
    this.content.appendChild(this.listEl);

    this.addBtn = document.createElement("button");
    this.addBtn.className = "btn";
    this.addBtn.textContent = t("layers.newLayer");
    this.addBtn.style.width = "100%";
    this.addBtn.onclick = () => {
      this.pushHistory();
      const newLayer: LayerDef = {
        id: uniqueId("layer"),
        name: `Layer ${this.doc.layers.length + 1}`,
        color: "#10b981", // default new layer color (emerald)
        visible: true,
        locked: false,
      };
      this.doc.layers.push(newLayer);
      this.doc.activeLayerId = newLayer.id;
      this.doc.emitChange();
    };
    this.content.appendChild(this.addBtn);

    this.host.appendChild(this.content);
  }

  relabel(): void {
    if (this.titleEl) this.titleEl.textContent = t("layers.title");
    if (this.toggleBtn) this.toggleBtn.title = t("common.collapseExpand");
    if (this.addBtn) this.addBtn.textContent = t("layers.newLayer");
    this.render();
  }

  private toggleCollapse(): void {
    this.isCollapsed = !this.isCollapsed;
    this.host.classList.toggle("collapsed", this.isCollapsed);
    this.host.addEventListener(
      "transitionend",
      () => {
        window.dispatchEvent(new Event("resize"));
      },
      { once: true },
    );
  }

  private render(): void {
    this.listEl.innerHTML = "";

    for (const layer of this.doc.layers) {
      // Sizing lives in .layer-row (style.css). The panel is ~225px and the row
      // carries up to seven controls; it was already at its limit on a mill, and
      // adding the beam toggle pushed Delete clean outside the panel.
      const row = document.createElement("div");
      row.className = "layer-row";
      row.style.backgroundColor =
        this.doc.activeLayerId === layer.id ? "rgba(255,255,255,0.1)" : "transparent";

      // Radio button for active layer
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "activeLayer";
      radio.checked = this.doc.activeLayerId === layer.id;
      radio.onclick = () => {
        this.doc.activeLayerId = layer.id;
        this.doc.emitChange();
      };
      row.appendChild(radio);

      // Colour picker. Styling lives in `.layer-color` — `border: none` alone
      // does NOT flatten an <input type="color">: the browser draws the swatch
      // inside its own padded wrapper, so at 20×20 most of the box was chrome
      // and the colour itself was a ~10px square. Two layers whose colours
      // differ (a white part, a grey centreline) both read as "grey square".
      const colorInp = document.createElement("input");
      colorInp.type = "color";
      colorInp.className = "layer-color";
      colorInp.value = layer.color;
      colorInp.title = t("layers.colorTip", { color: layer.color });
      colorInp.onchange = () => {
        this.pushHistory();
        layer.color = colorInp.value;
        this.doc.emitChange();
      };
      row.appendChild(colorInp);

      const nameInp = document.createElement("input");
      nameInp.type = "text";
      nameInp.value = layer.name;
      nameInp.className = "dim";
      nameInp.title = layer.name;
      nameInp.onchange = () => {
        this.pushHistory();
        layer.name = nameInp.value || "Layer";
        this.doc.emitChange();
      };
      row.appendChild(nameInp);

      // Visibility toggle (eye)
      const visBtn = document.createElement("button");
      visBtn.className = layer.visible ? "icon-btn" : "icon-btn off";
      visBtn.innerHTML = layer.visible ? STATE_ICONS.eye : STATE_ICONS.eyeOff;
      visBtn.title = layer.visible ? t("layers.hideLayer") : t("layers.showLayer");
      visBtn.onclick = () => {
        this.pushHistory();
        layer.visible = !layer.visible;
        this.doc.clearSelection(); // avoid selecting hidden entities
        this.doc.emitChange();
      };
      row.appendChild(visBtn);

      // Lock toggle
      const lockBtn = document.createElement("button");
      lockBtn.className = layer.locked ? "icon-btn on" : "icon-btn";
      lockBtn.innerHTML = layer.locked ? STATE_ICONS.lock : STATE_ICONS.unlock;
      lockBtn.title = layer.locked ? t("layers.unlockLayer") : t("layers.lockLayer");
      lockBtn.onclick = () => {
        this.pushHistory();
        layer.locked = !layer.locked;
        this.doc.clearSelection(); // avoid selecting locked entities
        this.doc.emitChange();
      };
      row.appendChild(lockBtn);

      // Fixture (workholding) toggle — closed shapes on a fixture layer are clamps
      // / keep-outs: not machined, and pre-flight flags any move that would hit one.
      const fixBtn = document.createElement("button");
      fixBtn.className = "icon-btn";
      fixBtn.innerHTML = STATE_ICONS.clamp;
      fixBtn.style.opacity = layer.fixture ? "1" : "0.35";
      fixBtn.title = layer.fixture ? t("layers.fixtureTipOn") : t("layers.fixtureTipOff");
      fixBtn.onclick = () => {
        this.pushHistory();
        layer.fixture = !layer.fixture;
        if (layer.fixture && !(layer.fixtureHeight && layer.fixtureHeight > 0))
          layer.fixtureHeight = 20;
        else if (!layer.fixture) layer.fixtureHeight = undefined;
        this.doc.emitChange();
      };
      row.appendChild(fixBtn);

      // Default clamp height above the stock top — shown only for a fixture
      // layer. In the project's display unit, not raw mm: this field wrote and
      // read `fixtureHeight` (which is always mm) directly, so in an inch
      // project typing 0.5 for half an inch stored half a MILLIMETRE — a clamp
      // reported as 50× shorter than it is, in the one place that exists to stop
      // the tool hitting it.
      if (layer.fixture) {
        const unit = this.doc.displayUnit;
        const htInp = document.createElement("input");
        htInp.type = "text";
        htInp.value = layer.fixtureHeight ? formatLength(layer.fixtureHeight, unit) : "";
        htInp.placeholder = "unset";
        htInp.className = "dim";
        htInp.style.width = "42px";
        htInp.title = t("layers.clampHeightTip", { unit });
        htInp.onchange = () => {
          this.pushHistory();
          const v = parseLength(htInp.value, unit);
          layer.fixtureHeight = v !== null && v > 0 ? v : undefined;
          this.doc.emitChange();
        };
        row.appendChild(htInp);
      }

      // Beam recipe toggle — laser documents only, and never on a fixture layer
      // (a clamp isn't cut, so power/speed for it would be meaningless).
      if (this.doc.isLaser && !layer.fixture) {
        const beamBtn = document.createElement("button");
        beamBtn.className = "icon-btn layer-beam-toggle";
        beamBtn.innerHTML = STATE_ICONS.bolt;
        beamBtn.style.opacity = layer.laser ? "1" : "0.35";
        beamBtn.title = layer.laser ? t("layers.beamTipOn") : t("layers.beamTipOff");
        beamBtn.onclick = () => {
          this.pushHistory();
          layer.laser = layer.laser
            ? undefined
            : // The same numbers a new operation would have used anyway, so
              // enabling a recipe changes nothing until the user tunes it. See
              // cam/laserPresets.ts for why nothing here ships pre-seeded with
              // material figures somebody might trust.
              {
                feedrate: DEFAULTS.feedrate,
                laserPower: DEFAULTS.laserPower,
                laserPasses: DEFAULTS.laserPasses,
              };
          this.doc.emitChange();
        };
        row.appendChild(beamBtn);
      }

      // Delete button
      const delBtn = document.createElement("button");
      delBtn.className = "icon-btn danger";
      delBtn.innerHTML = STATE_ICONS.bin;
      delBtn.title = t("layers.deleteLayer");
      delBtn.disabled = this.doc.layers.length <= 1;
      delBtn.style.opacity = delBtn.disabled ? "0.3" : "1";
      delBtn.onclick = () => void this.deleteLayer(layer);
      row.appendChild(delBtn);

      row.addEventListener("contextmenu", (ev) => this.showLayerMenu(ev, layer));

      row.addEventListener("dragover", (e) => {
        const payload = getTreeDragPayload();
        if (!payload) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        row.classList.add("drop-target");
      });
      row.addEventListener("dragleave", () => {
        row.classList.remove("drop-target");
      });
      row.addEventListener("drop", (e) => {
        e.preventDefault();
        row.classList.remove("drop-target");
        const payload = getTreeDragPayload();
        if (!payload) return;
        if (payload.type === "entity") {
          const ent = this.doc.entities.find((x) => x.id === payload.id);
          if (ent && ent.layerId !== layer.id) {
            this.pushHistory();
            const targets =
              ent.selected && this.doc.selected.length > 1 ? this.doc.selected : [ent];
            this.doc.moveEntitiesToLayer(targets, layer.id);
            toast(`Moved to ${layer.name}`);
          }
        } else if (payload.type === "group") {
          const g = this.doc.groups.find((x) => x.id === payload.id);
          if (g) {
            const memberIds = blockSubtreeEntityIds(this.doc, g);
            this.pushHistory();
            this.doc.moveEntitiesToLayer(memberIds, layer.id);
            toast(`Moved to ${layer.name}`);
          }
        }
        setTreeDragPayload(null);
      });

      this.listEl.appendChild(row);

      if (this.doc.isLaser && !layer.fixture && layer.laser)
        this.listEl.appendChild(this.beamRow(layer));
    }
  }

  private showLayerMenu(ev: MouseEvent, layer: LayerDef): void {
    ev.preventDefault();
    ev.stopPropagation();

    const selectedEnts = this.doc.selected;
    const canMoveSelection =
      selectedEnts.length > 0 && selectedEnts.some((e) => e.layerId !== layer.id);
    const entsOnLayer = this.doc.entitiesOnLayer(layer.id);

    this.menu.show(ev.clientX, ev.clientY, [
      {
        label: "Move Selection Here",
        enabled: canMoveSelection,
        onClick: () => {
          this.pushHistory();
          this.doc.moveEntitiesToLayer(selectedEnts, layer.id);
          toast(`Moved selection to ${layer.name}`);
        },
      },
      {
        label: "Select All on Layer",
        enabled: entsOnLayer.length > 0,
        onClick: () => {
          this.doc.clearSelection();
          for (const e of entsOnLayer) e.selected = true;
          this.doc.emitChange();
        },
      },
      {
        label: "Set as Active Layer",
        enabled: this.doc.activeLayerId !== layer.id,
        onClick: () => {
          this.doc.activeLayerId = layer.id;
          this.doc.emitChange();
        },
      },
      "sep",
      {
        label: "Delete Layer",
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
        this.doc.operations,
        entsOnLayer.map((e) => e.id),
      );
      const opsNote =
        ops.length > 0
          ? `\n\nWarning: ${entsOnLayer.length > 1 ? "Objects on this layer are" : "An object on this layer is"} associated with toolpath${ops.length > 1 ? "s" : ""}:\n${[...new Set(ops.map((o) => o.name))].map((n) => `• ${n}`).join("\n")}`
          : "";
      const ok = await confirmDialog({
        title: "Delete layer?",
        message: `Layer "${layer.name}" contains ${entsOnLayer.length} object${entsOnLayer.length > 1 ? "s" : ""}.\nDeleting the layer deletes them too.${opsNote}`,
        confirmLabel: "Delete",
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

    // Two short lines rather than one long one: the layers panel is ~210px wide,
    // and a single row of three fields plus their units overflowed — the power
    // field clipped "100" to "1(" and the passes suffix wrapped onto its own line.
    const line = (): HTMLElement => {
      const el = document.createElement("div");
      el.className = "layer-beam-line";
      wrap.appendChild(el);
      return el;
    };

    const num = (
      value: string,
      width: string,
      title: string,
      commit: (v: number) => void,
    ): HTMLInputElement => {
      const inp = document.createElement("input");
      inp.type = "number";
      inp.className = "dim";
      inp.value = value;
      inp.style.width = width;
      inp.title = title;
      inp.min = "0";
      inp.onchange = () => {
        const v = parseFloat(inp.value);
        if (!Number.isFinite(v) || v < 0) return void this.render(); // reject, restore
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
    kindSel.title =
      "What the geometry on this layer is for. Used by “Toolpaths from Layers”; " +
      "changing it does not retype toolpaths that already exist.";
    const none = document.createElement("option");
    none.value = "";
    none.textContent = "Tuning only (no job)";
    kindSel.appendChild(none);
    for (const [k, label] of Object.entries(JOB_KIND_LABELS)) {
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
      sideSel.title =
        "Which side of the line the kerf is taken from. Auto cuts outlines outside " +
        "and enclosed holes inside, so both finish at the size you drew.";
      for (const [v, label] of [
        ["", "Kerf: auto"],
        ["outside", "Kerf: outside"],
        ["inside", "Kerf: inside"],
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
      num(String(recipe.laserPower), "38px", "Beam power, % of machine maximum", (v) => {
        recipe.laserPower = Math.min(100, v);
      }),
      unitTag("%"),
      num(
        String(round3(fromMM(recipe.feedrate, unit))),
        "58px",
        `Cutting speed, ${unit}/min`,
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
      num(
        String(recipe.laserPasses),
        "38px",
        "How many times the beam re-traces each path",
        (v) => {
          recipe.laserPasses = Math.max(1, Math.round(v));
        },
      ),
      unitTag(recipe.laserPasses === 1 ? "pass" : "passes"),
    );

    // Fill from a saved recipe. Every kind is offered, labelled — a layer isn't
    // itself a cut or an engrave, so narrowing the list the way the toolpath
    // dialog does would hide the very preset the user saved for this colour.
    const presets = loadPresets();
    if (presets.length > 0) {
      const sel = document.createElement("select");
      sel.className = "dim layer-beam-preset";
      sel.title = "Fill power, speed and passes from a saved material preset";
      const placeholder = document.createElement("option");
      placeholder.value = "";
      placeholder.textContent = "Preset…";
      sel.appendChild(placeholder);
      for (const p of presets) {
        const o = document.createElement("option");
        o.value = p.id;
        o.textContent = `${p.name} (${p.kind})`;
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
