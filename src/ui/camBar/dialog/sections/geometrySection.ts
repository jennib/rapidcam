/**
 * Geometry section: entity/region picking, canvas pick-mode, and the live entity list.
 */

import {
  collectClosedLoops,
  groupLinesIntoClosedChains,
  pointInPolygon,
} from "../../../../cam/loops";
import { outlineGapFinding, profileHoleFinding } from "../../../../cam/lint";
import { checkOpMachinability, regionReach, undrawnJointFindings } from "../../../../cam/machinability";
import { interiorPoint, regionAtPoint } from "../../../../cam/regions";
import { textToContours } from "../../../../cam/textOutlines";
import { type CAMOperation, DEFAULTS } from "../../../../cam/types";
import { groupContoursIntoRegions } from "../../../../cam/vcarve";
import { formatLength } from "../../../../core/units";
import type { Vec2 } from "../../../../core/vec2";
import { t, tPlural } from "../../../../i18n";
import type { CADDocument, GroupDef } from "../../../../model/document";
import {
  ArcEntity,
  BezierEntity,
  type Entity,
  LineEntity,
  TextEntity,
} from "../../../../model/entities";
import { findContiguousChain, isValidFor, OP_SHAPE_OF_COMBO } from "../../../camBarHelpers";
import { describeEntity } from "../../../designTree";
import { lintMessage } from "../../../lintMessages";
import { toast } from "../../../toast";
import { dSection, dStackedField, lenU } from "../dialogDom";
import {
  effectiveToolDiameter,
  type OpDialogEvents,
  type OpState,
  usesRegionPick,
} from "../opDialogState";

export interface GeometrySectionController {
  root: HTMLElement;
  renderEntities: () => void;
  startPickMode: () => void;
  stopPickMode: () => void;
  getPickActive: () => boolean;
  cleanup: () => void;
  updateModeVisibility: () => void;
}

export function buildGeometrySection(
  doc: CADDocument,
  state: OpState,
  events: OpDialogEvents,
  /**
   * Tufting only: open Image to Tufting instead. Offered where the drawing is
   * empty, because "No geometry" is exactly where someone who came to tuft a
   * picture ends up looking — the panel button sits behind this dialog.
   */
  onStartFromPicture?: () => void,
  /** Clicks in the drawing are wanted for this now, and not for whatever tool is active. */
  onPicking?: () => void,
): GeometrySectionController {
  let renderEntities!: () => void;
  let pickModeActive = false;
  /** The picker `syncPickMode` last installed for: areas (true) or outlines. */
  let lastRegionMode = usesRegionPick(state);
  /** Whether the whole-document checkbox list is disclosed. Outlives a re-render. */
  let showAllGeometry = false;
  /**
   * Whether the PICKED-shapes list is disclosed. `null` until the user
   * explicitly clicks the toggle, at which point their choice outlives a
   * re-render exactly like {@link showAllGeometry}'s does — picking another
   * shape must not fold this back up under the cursor that is using it.
   * While `null`, {@link PICKED_LIST_COLLAPSE_THRESHOLD} decides it instead: a
   * handful of picked shapes is still useful to see at a glance (that was the
   * whole point of moving away from the old whole-document checkbox list),
   * but a raster trace's 130 "Closed polyline (N points)" rows is not a list
   * anyone reads — it is a wall the actual controls below it (Tool, Cut) used
   * to be scrolled past to reach.
   */
  let showPickedList: boolean | null = null;
  const PICKED_LIST_COLLAPSE_THRESHOLD = 6;
  let unsubPickMode: (() => void) | null = null;

  // geometry section
  const geoSec = dSection(t("toolpath.geometryTitle"));

  const modeSelect = document.createElement("select");
  // `unit` is the class every other dialog select carries, so this one gets the same
  // dark styling and the same field sizing. `d-input` had no rule anywhere.
  modeSelect.className = "unit tp-boundary-mode";
  // Plain words, not the implementation's. "Flood-fill Regions" and "Explicit
  // Entities" are both names for how the CODE finds the geometry; what the user
  // is choosing between is clicking inside a shape or clicking its outline.
  // The conventional term stays in parentheses so the concept is still
  // searchable — see the house rule on CAM vocabulary.
  modeSelect.innerHTML = `
    <option value="regions">${t("toolpath.floodFillRegions")}</option>
    <option value="entities">${t("toolpath.pickOutlines")}</option>
  `;
  modeSelect.value = state.pocketBoundaryMode;
  modeSelect.addEventListener("change", () => {
    state.pocketBoundaryMode = modeSelect.value as "regions" | "entities";
    if (state.pocketBoundaryMode === "regions") {
      state.entityIds.clear();
    } else {
      state.regionSeeds = [];
    }
    // Pick mode installs a DIFFERENT canvas handler per boundary mode, and a
    // pocket opens with pick mode already on — so switching mode without
    // restarting it left the previous mode's handler bound. Choosing
    // "Flood-fill Regions" and then clicking a face did nothing at all until you
    // toggled Pick off and on again, with no sign of why.
    lastRegionMode = usesRegionPick(state);
    if (pickModeActive) {
      stopPickMode();
      startPickMode();
    }
    renderEntities();
  });

  const modeRow = dStackedField(t("toolpath.whatToCut"), modeSelect);
  modeRow.style.display =
    state.combo === "pocket" || state.combo === "vcarve" || state.combo === "inlay" ? "" : "none";
  geoSec.appendChild(modeRow);

  // Geometry toolbar
  const geoBar = document.createElement("div");
  geoBar.style.cssText = "display:flex;gap:6px;margin-bottom:6px;";

  const pickBtn = document.createElement("button");
  pickBtn.className = "btn";
  pickBtn.title = t("geometry.pickTip");
  pickBtn.textContent = t("toolpath.pick");

  const fromSelBtn = document.createElement("button");
  fromSelBtn.className = "btn";
  fromSelBtn.style.flex = "1";
  fromSelBtn.title = t("geometry.fromSelTip");
  fromSelBtn.textContent = t("toolpath.fromSelection");
  // A click that adds nothing must say why. It used to return silently, and a
  // button that gives no sign it heard you reads as broken: two visitors
  // rage-clicked it eleven times between them.
  const explainNothingAdded = (selected: number, candidates: number) => {
    if (selected === 0) toast(t("toolpath.fromSelectionNone"));
    else if (candidates === 0) toast(t("toolpath.fromSelectionNoFit"));
    else toast(t("toolpath.fromSelectionAlready"));
  };
  fromSelBtn.addEventListener("click", () => {
    if (usesRegionPick(state)) {
      const docLoops = collectClosedLoops(doc.entities);
      const selectedEnts = doc.entities.filter((e) => e.selected);
      const selLoops = collectClosedLoops(selectedEnts.filter((e) => !(e instanceof TextEntity)));
      let added = 0;
      /** Closed shapes and text bodies in the selection, whether or not already seeded. */
      let candidates = 0;

      const addSeed = (p: Vec2, region: ReturnType<typeof regionAtPoint>) => {
        if (!region) return false;
        if (
          state.regionSeeds.some(
            (s) =>
              pointInPolygon(s, region.outer) &&
              !region.holes.some((h: Vec2[]) => pointInPolygon(s, h)),
          )
        )
          return false;
        state.regionSeeds.push(p);
        return true;
      };

      for (const loop of selLoops) {
        const p = interiorPoint(loop.verts);
        if (!p) continue;
        candidates++;
        if (addSeed(p, regionAtPoint(p, docLoops))) added++;
      }

      const texts = selectedEnts.filter((e): e is TextEntity => e instanceof TextEntity);
      for (const t of texts) {
        const regions = groupContoursIntoRegions(
          textToContours(t).map((c: { points: Vec2[] }) => c.points),
        );
        for (const r of regions) {
          const p = interiorPoint(r.outer, r.holes);
          if (!p) continue;
          candidates++;
          if (addSeed(p, regionAtPoint(p, docLoops))) added++;
        }
      }

      if (added > 0) renderEntities();
      else explainNothingAdded(selectedEnts.length, candidates);
      return;
    }
    let selected = 0;
    let candidates = 0;
    let added = 0;
    for (const e of doc.entities) {
      if (!e.selected) continue;
      selected++;
      if (e.isConstruction || !isValidFor(e, state.combo)) continue;
      candidates++;
      // Re-adding a shape is harmless, but it is not "adding": only a shape
      // that was not already in the toolpath counts as something the click did.
      if (!state.entityIds.has(e.id)) added++;
      state.entityIds.add(e.id);
    }
    if (added > 0) {
      if (pickModeActive) stopPickMode();
      renderEntities();
    } else explainNothingAdded(selected, candidates);
  });

  const clearBtn = document.createElement("button");
  clearBtn.className = "btn";
  clearBtn.textContent = t("toolpath.clear");
  clearBtn.addEventListener("click", () => {
    state.regionSeeds.length = 0;
    for (const id of state.entityIds) {
      const ent = doc.entities.find((x) => x.id === id);
      if (ent) ent.selected = false;
    }
    state.entityIds.clear();
    renderEntities();
  });

  geoBar.appendChild(pickBtn);
  geoBar.appendChild(fromSelBtn);
  geoBar.appendChild(clearBtn);
  geoSec.appendChild(geoBar);

  // Pick mode hint — visible only while pick mode is active
  const pickHint = document.createElement("div");
  pickHint.style.cssText =
    "display:none;font-size:11px;color:var(--accent);margin-bottom:6px;padding:4px 6px;" +
    "background:var(--panel-2);border-radius:4px;border:1px solid var(--accent-dim);";
  pickHint.textContent = t("geometry.pickHint");
  geoSec.appendChild(pickHint);

  const stopPickMode = () => {
    if (unsubPickMode) {
      unsubPickMode();
      unsubPickMode = null;
    }
    doc.regionPickHandler = null;
    doc.regionHoverHandler = null;
    doc.regionPickHoverFill = null;
    pickModeActive = false;
    pickBtn.classList.remove("active");
    pickHint.style.display = "none";
    doc.emitChange();
  };

  const startPickMode = () => {
    onPicking?.();
    pickModeActive = true;
    pickBtn.classList.add("active");
    pickHint.style.display = "block";

    if (usesRegionPick(state)) {
      // Flood-fill region pick: hover previews the enclosed face under the
      // cursor (any face of the planar arrangement, including those formed
      // by overlapping shapes); click toggles it.
      pickHint.textContent = t("geometry.pickAreaHint");
      doc.regionPickHandler = (world) => {
        const loops = collectClosedLoops(doc.entities);
        // If the click lands inside an already-picked region, remove that seed.
        const hit = state.regionSeeds.findIndex((seed) => {
          const r = regionAtPoint(seed, loops);
          return (
            r &&
            pointInPolygon(world, r.outer) &&
            !r.holes.some((h: Vec2[]) => pointInPolygon(world, h))
          );
        });
        if (hit >= 0) state.regionSeeds.splice(hit, 1);
        else if (regionAtPoint(world, loops)) state.regionSeeds.push({ ...world });
        else return true;
        renderEntities();
        return true;
      };
      doc.regionHoverHandler = (world) => {
        const loops = collectClosedLoops(doc.entities);
        const region = regionAtPoint(world, loops);
        doc.regionPickHoverFill = region ? [region.outer, ...region.holes] : null;
      };
      return;
    }

    pickHint.textContent = t("geometry.pickHint");
    for (const e of doc.entities) {
      if (!e.isConstruction && isValidFor(e, state.combo) && e.selected) state.entityIds.add(e.id);
    }
    renderEntities();
    unsubPickMode = doc.onChange(() => {
      let changed = false;
      for (const e of doc.entities) {
        if (!e.isConstruction && isValidFor(e, state.combo) && e.selected) {
          if (!state.entityIds.has(e.id)) {
            state.entityIds.add(e.id);
            changed = true;
          }
        }
      }
      if (changed) renderEntities();
    });
  };

  pickBtn.addEventListener("click", () => {
    if (pickModeActive) stopPickMode();
    else startPickMode();
  });

  const entityList = document.createElement("div");
  geoSec.appendChild(entityList);

  /**
   * "This tool cannot cut this geometry" for the bindings an area row cannot
   * speak for: an inside profile swallowed by its own cutter, and a pocket bound
   * by entity rather than by picked area. Region mode is deliberately excluded —
   * the per-area rows already say it, per area, and saying it twice in one dialog
   * reads as two different problems.
   *
   * Probe-op idiom borrowed from cutSection's `floorUnderThisOp`: the op being
   * edited is not in `doc.operations` (and on a new op does not exist at all), so
   * the check is handed a candidate built from the live dialog state.
   */
  const reachWarn = document.createElement("div");
  reachWarn.className = "tp-reach-warn";
  reachWarn.style.display = "none";
  geoSec.appendChild(reachWarn);

  const updateReachWarn = () => {
    const regionMode = usesRegionPick(state);
    const shape = OP_SHAPE_OF_COMBO[state.combo];
    if (regionMode || (shape.type !== "profile" && shape.type !== "pocket")) {
      reachWarn.style.display = "none";
      return;
    }
    const probe: CAMOperation = {
      ...DEFAULTS,
      id: "__reachProbe__",
      name: state.name || t("geometry.thisToolpath"),
      type: shape.type,
      side: shape.side,
      entityIds: [...state.entityIds],
      islandIds: [...state.islandIds],
      regions: undefined,
      toolType: state.toolType,
      diameter: effectiveToolDiameter(doc, state),
      toolId: state.toolId,
      depth: state.depth,
      cornerStyle: state.cornerStyle,
    };
    // A hole picked for an outside profile (the default, with everything imported selected) is the
    // commonest first mistake, and it is said here, beside the list, before Apply: the same finding
    // export would raise as an error, so the two cannot disagree.
    const hole = shape.type === "profile" && shape.side === "outside" ? profileHoleFinding(doc, probe) : null;
    // An outline with a gap too small to see is not a shape to the cutter: same reason, same place.
    const first = hole ?? outlineGapFinding(doc, probe);
    // Then a joint that is drawn as plain edges: the toolpath would cut exactly that.
    const undrawn = first ? [] : undrawnJointFindings(doc, probe.entityIds);
    const findings = first ? [first] : undrawn.length > 0 ? undrawn : checkOpMachinability(doc, probe);
    if (findings.length === 0) {
      reachWarn.style.display = "none";
      return;
    }
    // The finding opens with the op name in quotes, which is redundant beside
    // the name field two rows up — strip it and let the sentence start. Every
    // lintFindings template keeps that same `"{name}": ` opening (in every
    // language) so this regex strips it regardless of locale.
    reachWarn.textContent = t("geometry.warning", {
      message: lintMessage(findings[0]).replace(/^"[^"]*":\s*/, ""),
    });
    reachWarn.style.display = "";
  };

  // Pocket geometry: list of picked flood-fill regions (seed points whose
  // enclosed faces are recomputed from live geometry).
  const renderRegionList = () => {
    const loops = collectClosedLoops(doc.entities);
    const items = state.regionSeeds.map((seed) => ({ seed, region: regionAtPoint(seed, loops) }));
    // The bit that will actually cut, not the inline field — a library tool
    // overrides it, and a reach warning about the wrong cutter is worse than none.
    const dia = effectiveToolDiameter(doc, state);

    const highlight = new Set<string>();
    const fills: Vec2[][][] = [];
    for (const it of items) {
      if (!it.region) continue;
      for (const id of it.region.loopIds) highlight.add(id);
      fills.push([it.region.outer, ...it.region.holes]);
    }
    doc.toolpathHighlightIds = highlight;
    doc.regionPickFills = fills;
    doc.emitViewChange();

    const prevListScroll =
      entityList.querySelector<HTMLElement>(".tp-entity-list")?.scrollTop ?? entityList.scrollTop;
    const dialogBody = entityList.closest<HTMLElement>(".tp-dialog-body");
    const prevBodyScroll = dialogBody?.scrollTop ?? 0;

    entityList.innerHTML = "";
    if (items.length === 0) {
      const mt = document.createElement("div");
      mt.className = "tp-entity-empty";
      mt.textContent = pickModeActive ? t("geometry.noAreasPicking") : t("geometry.noAreasIdle");
      entityList.appendChild(mt);
      return;
    }

    const u = doc.displayUnit;
    items.forEach((it, idx) => {
      const row = document.createElement("div");
      row.className = `tp-entity-row${it.region ? "" : " tp-entity-disabled"}`;
      row.style.cssText = "display:flex;align-items:center;gap:8px;";

      const desc = document.createElement("div");
      desc.style.flex = "1";
      if (it.region) {
        let minX = Infinity,
          minY = Infinity,
          maxX = -Infinity,
          maxY = -Infinity;
        for (const v of it.region.outer) {
          if (v.x < minX) minX = v.x;
          if (v.x > maxX) maxX = v.x;
          if (v.y < minY) minY = v.y;
          if (v.y > maxY) maxY = v.y;
        }
        const size = `${formatLength(maxX - minX, u)} × ${formatLength(maxY - minY, u)}`;
        const isl =
          it.region.holes.length > 0
            ? ` — ${tPlural("geometry.areaIslands", it.region.holes.length)}`
            : "";
        desc.textContent = `${t("geometry.area", { n: idx + 1, size })}${isl}`;
        // An area the loaded bit cannot enter posts no motion at all, and the
        // 3-D preview honestly shows nothing — which reads as a broken preview
        // rather than a tool that does not fit. Say it beside the area, while
        // the tool is still one field away.
        const reach = regionReach(it.region.outer, it.region.holes, dia);
        if (reach !== "ok") {
          const warn = document.createElement("div");
          warn.className = "tp-area-warn";
          warn.textContent =
            reach === "dead"
              ? t("geometry.areaTooSmall", { d: lenU(dia, doc) })
              : t("geometry.areaTight", { d: lenU(dia, doc) });
          warn.title =
            reach === "dead" ? t("geometry.areaTooSmallTip") : t("geometry.areaTightTip");
          desc.appendChild(warn);
        }
      } else {
        desc.textContent = t("geometry.areaNotEnclosed", { n: idx + 1 });
        desc.style.opacity = "0.45";
      }

      // Hovering the row previews the region on the canvas.
      row.addEventListener("mouseenter", () => {
        doc.regionPickHoverFill = it.region ? [it.region.outer, ...it.region.holes] : null;
        doc.emitChange();
      });
      row.addEventListener("mouseleave", () => {
        doc.regionPickHoverFill = null;
        doc.emitChange();
      });

      const rmBtn = document.createElement("button");
      rmBtn.className = "btn";
      rmBtn.style.cssText = "padding:2px 8px;font-size:10px;";
      rmBtn.textContent = "✕";
      rmBtn.title = t("geometry.removeArea");
      rmBtn.addEventListener("click", () => {
        state.regionSeeds.splice(idx, 1);
        doc.regionPickHoverFill = null;
        renderEntities();
      });

      row.appendChild(desc);
      row.appendChild(rmBtn);
      entityList.appendChild(row);
    });
    entityList.scrollTop = prevListScroll;
    if (dialogBody) dialogBody.scrollTop = prevBodyScroll;
  };

  renderEntities = () => {
    events.emitRefreshBeamLayer();
    updateReachWarn();
    // Which list to draw follows the BOUNDARY MODE, not merely the op type.
    //
    // This used to render the area list for any pocket/v-carve/inlay whose pick
    // mode was armed, without asking which mode was armed — so a pocket set to
    // "pick the outlines yourself" showed the area list's empty message ("click
    // inside an enclosed area") directly under a hint saying "click entities on
    // the canvas", while `startPickMode` had correctly installed the ENTITY
    // handler. Two of the three surfaces agreed and the loudest one did not.
    const regionMode = usesRegionPick(state);
    if (regionMode && (state.regionSeeds.length > 0 || pickModeActive)) {
      renderRegionList();
      return;
    }
    doc.toolpathHighlightIds = new Set([...state.entityIds, ...state.islandIds]);
    doc.regionPickFills = null;
    doc.emitViewChange();

    const prevListScroll =
      entityList.querySelector<HTMLElement>(".tp-entity-list")?.scrollTop ?? entityList.scrollTop;
    const dialogBody = entityList.closest<HTMLElement>(".tp-dialog-body");
    const prevBodyScroll = dialogBody?.scrollTop ?? 0;

    entityList.innerHTML = "";

    // Show only entities valid for the current op type. The selection sets are
    // NOT pruned here — keeping invalid-for-this-combo entities means flipping
    // the op type (e.g. Cut↔Engrave) doesn't permanently lose them, and Apply
    // filters to the valid subset (see checkOpSelection).
    const ents = doc.entities.filter((e) => !e.isConstruction && isValidFor(e, state.combo));
    if (ents.length === 0) {
      const mt = document.createElement("div");
      mt.className = "tp-entity-empty";
      mt.textContent = t("geometry.noGeometry");
      entityList.appendChild(mt);
      if (onStartFromPicture) {
        const pic = document.createElement("button");
        pic.type = "button";
        pic.className = "btn tp-from-picture-btn";
        pic.dataset.testid = "geometry-from-picture";
        pic.style.cssText = "margin-top:8px;";
        pic.textContent = t("geometry.fromPicture");
        pic.title = t("geometry.fromPictureTip");
        pic.addEventListener("click", onStartFromPicture);
        entityList.appendChild(pic);
      }
      return;
    }

    // --- what this toolpath actually cuts -----------------------------------
    //
    // The picked shapes, not the document. This list used to be every valid
    // entity in the drawing, as checkboxes, grouped by layer — so a 200-entity
    // design produced a 200-row list inside a dialog body 727px tall, and the
    // three or four rows that were ticked had to be hunted for among them. The
    // area rows in region mode already worked the other way round and read far
    // better: say what is in the toolpath, and offer a way to add more.
    //
    // The full list is still reachable below, because picking by checkbox is
    // genuinely better for a shape the canvas makes hard to hit.
    const pickedRow = (id: string, set: Set<string>, kind: "boundary" | "island") => {
      const ent = doc.entities.find((x) => x.id === id);
      const row = document.createElement("div");
      row.className = `tp-entity-row tp-picked-row${ent ? "" : " tp-entity-disabled"}`;

      const desc = document.createElement("div");
      desc.style.flex = "1";
      // A picked entity the document no longer has is not a crash, it is a
      // stale reference — say so rather than rendering a blank row.
      desc.textContent = ent ? describeEntity(ent, doc.displayUnit) : t("geometry.shapeGone");
      if (!ent) desc.style.opacity = "0.45";
      if (kind === "island") {
        // A real space before the badge. The badge is spaced by CSS, so this is
        // invisible — but `textContent` is not, and without it the row reads as
        // "Circle 24.00 millisland" to anything that flattens the markup,
        // a screen reader included.
        desc.appendChild(document.createTextNode(" "));
        const tag = document.createElement("span");
        tag.className = "tp-island-tag";
        tag.textContent = t("geometry.island");
        tag.title = t("geometry.islandTip");
        desc.appendChild(tag);
      }

      // Hovering a row lights the shape on the canvas, the same affordance the
      // area rows have.
      row.addEventListener("mouseenter", () => {
        doc.toolpathHighlightIds = new Set([id]);
        doc.emitViewChange();
      });
      row.addEventListener("mouseleave", () => {
        doc.toolpathHighlightIds = new Set([...state.entityIds, ...state.islandIds]);
        doc.emitViewChange();
      });

      const rm = document.createElement("button");
      rm.className = "btn";
      rm.style.cssText = "padding:2px 8px;font-size:10px;";
      rm.textContent = "✕";
      rm.title = t("geometry.removeShape");
      rm.addEventListener("click", () => {
        set.delete(id);
        if (ent) ent.selected = false;
        renderEntities();
      });

      row.append(desc, rm);
      return row;
    };

    const picked = [...state.entityIds];
    const islands = [...state.islandIds];

    const summary = document.createElement("div");
    summary.className = "tp-picked-summary";
    summary.dataset.testid = "geometry-summary";
    const shapes = tPlural("geometry.shapes", picked.length);
    summary.textContent =
      islands.length > 0 ? `${shapes}, ${tPlural("geometry.islands", islands.length)}` : shapes;
    if (picked.length === 0) {
      summary.textContent = pickModeActive
        ? t("geometry.nothingPickedPicking")
        : t("geometry.nothingPickedIdle");
      summary.classList.add("tp-entity-empty");
    }
    entityList.appendChild(summary);

    const pickedRows = document.createElement("div");
    pickedRows.className = "tp-picked-rows";
    for (const id of picked) pickedRows.appendChild(pickedRow(id, state.entityIds, "boundary"));
    // Islands had NO user interface at all: `renderSection` was only ever called
    // for "boundary", so an op loaded from a file with islands showed them
    // nowhere while Apply faithfully wrote them back. Shown here, and removable.
    for (const id of islands) pickedRows.appendChild(pickedRow(id, state.islandIds, "island"));

    const totalPicked = picked.length + islands.length;
    if (totalPicked > PICKED_LIST_COLLAPSE_THRESHOLD) {
      if (showPickedList === null) showPickedList = false;
      const pickedToggle = document.createElement("button");
      pickedToggle.type = "button";
      pickedToggle.className = "tp-disclosure";
      pickedToggle.dataset.testid = "toggle-picked-list";
      const applyPickedToggle = () => {
        pickedRows.style.display = showPickedList ? "" : "none";
        pickedToggle.textContent = showPickedList
          ? t("geometry.hidePickedList")
          : tPlural("geometry.showPickedList", totalPicked);
      };
      pickedToggle.addEventListener("click", () => {
        showPickedList = !showPickedList;
        applyPickedToggle();
      });
      entityList.appendChild(pickedToggle);
      applyPickedToggle();
    } else {
      showPickedList = null; // back below the threshold — decide fresh next time it grows
    }
    entityList.appendChild(pickedRows);

    // Build entity → group reverse map
    const entityGroupMap = new Map<string, GroupDef>();
    for (const g of doc.groups) for (const eid of g.entityIds) entityGroupMap.set(eid, g);

    // Group entities by layer
    const byLayer = new Map<string, Entity[]>();
    for (const e of ents) {
      const arr = byLayer.get(e.layerId) ?? [];
      arr.push(e);
      byLayer.set(e.layerId, arr);
    }

    const makeEntityRow = (e: Entity, section: "boundary" | "island", indent = false) => {
      const thisSet = section === "boundary" ? state.entityIds : state.islandIds;
      const otherSet = section === "boundary" ? state.islandIds : state.entityIds;
      const inOther = otherSet.has(e.id);
      const disabled = inOther;

      const row = document.createElement("div");
      row.className = `tp-entity-row${disabled ? " tp-entity-disabled" : ""}`;
      row.style.cssText = `display:flex;align-items:center;${indent ? "padding-left:20px;" : ""}`;

      const lbl = document.createElement("label");
      lbl.style.cssText = `display:flex;align-items:center;gap:8px;flex:1;cursor:${disabled ? "default" : "pointer"};`;

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.className = "tp-entity-cb";
      cb.checked = thisSet.has(e.id);
      cb.disabled = disabled;
      cb.addEventListener("change", () => {
        if (cb.checked) {
          thisSet.add(e.id);
          otherSet.delete(e.id);
        } else {
          thisSet.delete(e.id);
          e.selected = false;
        }
        renderEntities();
      });

      const desc = document.createElement("span");
      desc.textContent = describeEntity(e, doc.displayUnit);
      if (inOther) {
        desc.style.opacity = "0.45";
        desc.title = t(
          section === "boundary" ? "geometry.assignedIslands" : "geometry.assignedBoundary",
        );
      }

      lbl.appendChild(cb);
      lbl.appendChild(desc);
      row.appendChild(lbl);

      if (
        section === "boundary" &&
        !inOther &&
        (e instanceof LineEntity || e instanceof ArcEntity || e instanceof BezierEntity)
      ) {
        const chainBtn = document.createElement("button");
        chainBtn.className = "btn";
        chainBtn.style.cssText = "padding:2px 6px;font-size:10px;";
        chainBtn.textContent = t("geometry.chain");
        chainBtn.title = t("geometry.chainTip");
        chainBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const chainIds = findContiguousChain(e.id, doc, state.combo);
          for (const id of chainIds) {
            state.entityIds.add(id);
            state.islandIds.delete(id);
          }
          renderEntities();
        });
        row.appendChild(chainBtn);
      }

      return row;
    };

    const makeChainRow = (chain: LineEntity[], section: "boundary" | "island") => {
      const thisSet = section === "boundary" ? state.entityIds : state.islandIds;
      const otherSet = section === "boundary" ? state.islandIds : state.entityIds;
      const allInOther = chain.every((e) => otherSet.has(e.id));
      const someInOther = chain.some((e) => otherSet.has(e.id));
      const disabled = allInOther || someInOther;
      const checked = !disabled && chain.every((e) => thisSet.has(e.id));
      const indeterminate = !disabled && !checked && chain.some((e) => thisSet.has(e.id));

      const row = document.createElement("div");
      row.className = `tp-entity-row${disabled ? " tp-entity-disabled" : ""}`;
      row.style.cssText = "display:flex;align-items:center;";

      const lbl = document.createElement("label");
      lbl.style.cssText = `display:flex;align-items:center;gap:8px;flex:1;cursor:${disabled ? "default" : "pointer"};`;

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.className = "tp-entity-cb";
      cb.checked = checked;
      cb.indeterminate = indeterminate;
      cb.disabled = disabled;
      cb.addEventListener("change", () => {
        for (const e of chain) {
          if (cb.checked) {
            thisSet.add(e.id);
            otherSet.delete(e.id);
          } else {
            thisSet.delete(e.id);
            e.selected = false;
          }
        }
        renderEntities();
      });

      const desc = document.createElement("span");
      desc.textContent = tPlural("geometry.closedPath", chain.length);
      if (disabled) {
        desc.style.opacity = "0.45";
        desc.title = t(
          section === "boundary" ? "geometry.assignedIslands" : "geometry.assignedBoundary",
        );
      }

      lbl.appendChild(cb);
      lbl.appendChild(desc);
      row.appendChild(lbl);
      return row;
    };

    const renderSection = (section: "boundary" | "island", container: HTMLElement) => {
      const thisSet = section === "boundary" ? state.entityIds : state.islandIds;
      const otherSet = section === "boundary" ? state.islandIds : state.entityIds;

      for (const layer of doc.layers) {
        const layerEnts = byLayer.get(layer.id) ?? [];
        if (layerEnts.length === 0) continue;

        const groupsInLayer = new Map<string, { group: GroupDef; ents: Entity[] }>();
        const ungroupedEnts: Entity[] = [];
        for (const e of layerEnts) {
          const g = entityGroupMap.get(e.id);
          if (g) {
            if (!groupsInLayer.has(g.id)) groupsInLayer.set(g.id, { group: g, ents: [] });
            groupsInLayer.get(g.id)!.ents.push(e);
          } else {
            ungroupedEnts.push(e);
          }
        }

        // Layer header (with toggle button on boundary section only)
        const lh = document.createElement("div");
        lh.style.cssText =
          "display:flex;justify-content:space-between;align-items:center;" +
          "padding:4px 8px;background:var(--panel);border-radius:4px;margin-top:8px;margin-bottom:4px;";
        const lhTitle = document.createElement("span");
        lhTitle.style.cssText = "font-size:11px;font-weight:700;color:var(--text);";
        lhTitle.textContent = layer.name;
        lh.appendChild(lhTitle);

        if (section === "boundary") {
          const lToggle = document.createElement("button");
          lToggle.className = "btn";
          lToggle.style.cssText = "padding:2px 6px;font-size:10px;";
          lToggle.textContent = t("geometry.toggle");
          lToggle.addEventListener("click", () => {
            const valid = layerEnts.filter(
              (e) => isValidFor(e, state.combo) && !otherSet.has(e.id),
            );
            const allChecked = valid.every((e) => thisSet.has(e.id));
            for (const e of valid) {
              if (allChecked) {
                thisSet.delete(e.id);
                e.selected = false;
              } else thisSet.add(e.id);
            }
            renderEntities();
          });
          lh.appendChild(lToggle);
        }
        container.appendChild(lh);

        // Groups
        for (const { group, ents: gEnts } of groupsInLayer.values()) {
          const validEnts = gEnts.filter((e) => isValidFor(e, state.combo));
          const available = validEnts.filter((e) => !otherSet.has(e.id));
          const isValid = validEnts.length > 0;
          const allChecked = available.length > 0 && available.every((e) => thisSet.has(e.id));
          const someChecked = available.some((e) => thisSet.has(e.id));

          const groupRow = document.createElement("div");
          groupRow.className = `tp-entity-row${isValid ? "" : " tp-entity-disabled"}`;
          groupRow.style.cssText = "display:flex;align-items:center;";

          const lbl = document.createElement("label");
          lbl.style.cssText = `display:flex;align-items:center;gap:8px;flex:1;cursor:${isValid ? "pointer" : "default"};`;

          const cb = document.createElement("input");
          cb.type = "checkbox";
          cb.className = "tp-entity-cb";
          cb.checked = allChecked;
          cb.indeterminate = someChecked && !allChecked;
          cb.disabled = !isValid;
          cb.addEventListener("change", () => {
            for (const e of available) {
              if (cb.checked) {
                thisSet.add(e.id);
                otherSet.delete(e.id);
              } else {
                thisSet.delete(e.id);
                e.selected = false;
              }
            }
            renderEntities();
          });

          const nameInput = document.createElement("input");
          nameInput.type = "text";
          nameInput.value = group.name;
          nameInput.placeholder = tPlural("geometry.groupPlaceholder", gEnts.length);
          nameInput.style.cssText =
            "background:transparent;border:none;border-bottom:1px solid var(--border);" +
            "color:var(--text);font:inherit;font-style:italic;width:160px;padding:0 2px;outline:none;";
          nameInput.addEventListener("change", () => {
            group.name = nameInput.value.trim();
          });
          nameInput.addEventListener("click", (ev) => ev.stopPropagation());

          lbl.appendChild(cb);
          lbl.appendChild(nameInput);
          groupRow.appendChild(lbl);
          container.appendChild(groupRow);
          for (const e of gEnts) container.appendChild(makeEntityRow(e, section, true));
        }

        // Ungrouped: group line entities into closed chains, render each chain as one item
        const ungroupedLines = ungroupedEnts.filter(
          (e): e is LineEntity => e instanceof LineEntity,
        );
        const ungroupedOther = ungroupedEnts.filter((e) => !(e instanceof LineEntity));
        const { chains: lineChains, singles: openLines } =
          groupLinesIntoClosedChains(ungroupedLines);
        for (const chain of lineChains) container.appendChild(makeChainRow(chain, section));
        if (section === "boundary")
          for (const e of openLines) container.appendChild(makeEntityRow(e, section));
        for (const e of ungroupedOther) container.appendChild(makeEntityRow(e, section));
      }
    };

    const makeSectionList = () => {
      const el = document.createElement("div");
      el.className = "tp-entity-list";
      return el;
    };

    // The whole-document list, behind a disclosure.
    //
    // Kept, rather than deleted, because the canvas is not always the better
    // pointer: a shape under another shape, a hairline, or a run of identical
    // parts is genuinely easier to tick off a list. It is no longer what the
    // section OPENS on, which was the complaint.
    //
    // The open/closed state lives outside `renderEntities` so that picking a
    // shape — which re-renders this whole subtree — does not fold the list up
    // again under the cursor that is still using it.
    const all = document.createElement("div");
    all.className = "tp-all-geometry";
    const allToggle = document.createElement("button");
    allToggle.type = "button";
    allToggle.className = "tp-disclosure";
    allToggle.dataset.testid = "show-all-geometry";
    const list = makeSectionList();
    const applyAll = () => {
      // `style.display`, not the `hidden` attribute: `.tp-entity-list` sets
      // `display: flex`, and a class selector outranks the user-agent's
      // `[hidden] { display: none }` — so the list rendered in full while
      // `list.hidden` reported true, which is a confusing thing to debug.
      list.style.display = showAllGeometry ? "" : "none";
      allToggle.textContent = showAllGeometry
        ? t("geometry.hideFullList")
        : tPlural("geometry.showAllShapes", ents.length);
    };
    // Nothing to disclose when every shape in the drawing is already in the
    // toolpath — the chips above can remove them, so the list would only repeat
    // what is already on screen.
    // Islands count as picked. Without them an op that holds every shape in the
    // drawing — a pocket and its two islands — still offered to show a list with
    // nothing in it left to add.
    all.style.display = ents.every((e) => state.entityIds.has(e.id) || state.islandIds.has(e.id))
      ? "none"
      : "";
    allToggle.addEventListener("click", () => {
      showAllGeometry = !showAllGeometry;
      applyAll();
    });
    all.append(allToggle, list);
    entityList.appendChild(all);
    renderSection("boundary", list);
    applyAll();
    list.scrollTop = prevListScroll;
    if (dialogBody) dialogBody.scrollTop = prevBodyScroll;
  };

  // The area rows carry a reach warning computed from the bit, which lives in
  // the tool section — without this the warning keeps describing the previous
  // cutter, and shrinking the bit to fix it appears to do nothing.
  /**
   * Keep the canvas handler on the picker the toolpath now uses.
   *
   * The boundary-mode dropdown restarts pick itself, but it is not the only
   * thing that moves `usesRegionPick`: the toolpath type does, and so does
   * Facing's target — "A drawn area" is picked by clicking inside it, the blank
   * and the spoilboard by nothing at all. Without this, choosing "A drawn area"
   * left the outline picker bound, and clicking inside the shape did nothing,
   * exactly the fault the dropdown's own restart was written for.
   */
  const syncPickMode = (): void => {
    const now = usesRegionPick(state);
    if (now === lastRegionMode) return;
    lastRegionMode = now;
    const facingWithNothingToPick = state.combo === "face" && !now;
    const wasActive = pickModeActive;
    if (wasActive) stopPickMode();
    // An area to flatten has no usable default, so arm the canvas for it, as a
    // new pocket does; the blank and the spoilboard take nothing from it.
    if (!facingWithNothingToPick && (wasActive || (now && state.regionSeeds.length === 0)))
      startPickMode();
    renderEntities();
  };

  const unsubToolChange = events.onCutGeometryChanged(() => {
    syncPickMode();
    if (state.regionSeeds.length > 0) renderEntities();
    updateReachWarn();
  });
  // The drawing can be edited while the form is open, and the cure for a warning
  // is often there: a joint's relief, a wider slot. Once it settles, not on every
  // step of a drag.
  let reachTimer: ReturnType<typeof setTimeout> | undefined;
  const unsubDocChange = doc.onChange(() => {
    clearTimeout(reachTimer);
    reachTimer = setTimeout(updateReachWarn, 150);
  });

  return {
    root: geoSec,
    renderEntities,
    startPickMode,
    stopPickMode,
    getPickActive: () => pickModeActive,
    cleanup: () => {
      if (unsubPickMode) unsubPickMode();
      unsubToolChange();
      unsubDocChange();
      clearTimeout(reachTimer);
    },
    updateModeVisibility: () => {
      modeRow.style.display =
        state.combo === "pocket" || state.combo === "vcarve" || state.combo === "inlay"
          ? ""
          : "none";
      syncPickMode();
    },
  };
}
