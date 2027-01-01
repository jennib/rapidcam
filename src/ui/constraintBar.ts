/**
 * Constraints toolbar. Each button applies a constraint to the CURRENT selection
 * (whole entities via entity-select, point DOFs via point-select), then triggers
 * a solve.
 *
 * Only the buttons that fit the selection are shown, each with its name, the way
 * SolidWorks' Add Relations panel does it. The bar used to show all of them
 * always: with one rectangle picked, 19 of 20 were greyed out. "Fits" is about
 * the KIND of thing selected; whether the maths allows it is only found out by
 * pressing, and refused out loud.
 *
 * One button is not a constraint and is always there: Variables. A variable is
 * what drives a dimension, and its panel sits under Properties, where a selected
 * shape can push it out of sight, and is not on the Toolpaths tab at all.
 */

import { dist } from "../core/vec2";
import { onLocaleChange, t } from "../i18n";
import {
  type Constraint,
  type ConstraintType,
  type Geo,
  lineRefEntityId,
  makeConstraint,
  measureAngleBetweenLines,
  resolveLineGeom,
  seedConstraintPoints,
  segmentRef,
  tangentContactOutsideArcSweep,
} from "../model/constraints";
import { type CADDocument, STOCK_ENTITY_ID } from "../model/document";
import {
  type CircleEntity,
  type Entity,
  type LineEntity,
  PolylineEntity,
  RectEntity,
  RECT_EDGE_KEYS,
} from "../model/entities";
import { constraintJacobianRankChange, type SolveResult } from "../solver/solver";
import { CONSTRAINT_ICONS } from "./constraintIcons";
import { constraintLabel } from "./modelLabels";

/** The constraints that have a button, in the order they are shown. */
const BUTTONS: ConstraintType[] = [
  "coincident",
  "horizontal",
  "vertical",
  "parallel",
  "perpendicular",
  "equal",
  "concentric",
  "tangent",
  "pointOnLine",
  "pointOnArc",
  "midpoint",
  "symmetric",
  "collinear",
  "pointOnCircle",
  "angle",
  "fixedPoint",
  "fixed",
];

type BuildResult = { ok: true; constraints: Constraint[] } | { ok: false; error: string };

/** Validate the current selection for `type` and, if valid, produce constraints. */
export function buildConstraintsFor(type: ConstraintType, doc: CADDocument): BuildResult {
  const ents = doc.selected;
  const lines = ents.filter((e) => e.type === "line");
  const circles = ents.filter((e) => e.type === "circle");
  const arcs = ents.filter((e) => e.type === "arc");
  const circular = [...circles, ...arcs];
  const stockPts = doc.selectedPoints.filter((p) => p.entityId === STOCK_ENTITY_ID);
  let pts = doc.selectedPoints.filter((p) => p.entityId !== STOCK_ENTITY_ID);
  const ids = (es: Entity[]) => es.map((e) => e.id);

  // Resolve the transient side index to a persistent key before saving a constraint.
  const lineRefs: string[] = [
    ...lines.map((l) => l.id),
    ...doc.selectedSegments.map((s) => {
      // Encode the segment by its START vertex's stable id, so the constraint
      // survives later edits that renumber vertices.
      const poly = doc.entities.find((e) => e.id === s.entityId);
      if (poly instanceof RectEntity) return segmentRef(poly.id, RECT_EDGE_KEYS[s.index]);
      const startId = poly instanceof PolylineEntity ? poly.vertexIds[s.index] : String(s.index);
      return segmentRef(s.entityId, startId);
    }),
  ];

  for (const sp of stockPts) {
    if (sp.key === "mid_l" || sp.key === "bl" || sp.key === "tl")
      lineRefs.push(`${STOCK_ENTITY_ID}#left`);
    else if (sp.key === "mid_r" || sp.key === "br" || sp.key === "tr")
      lineRefs.push(`${STOCK_ENTITY_ID}#right`);
    else if (sp.key === "mid_t") lineRefs.push(`${STOCK_ENTITY_ID}#top`);
    else if (sp.key === "mid_b") lineRefs.push(`${STOCK_ENTITY_ID}#bottom`);
  }

  // A midpoint remains a point for coincidence, but can name its side for line operations.
  const lineOnly = ["parallel", "perpendicular", "equal", "collinear", "angle", "tangent"].includes(
    type,
  );
  const pointAndLine = (type === "pointOnLine" || type === "midpoint") && pts.length === 2;
  if (lineOnly || pointAndLine) {
    const sides = pts.filter(
      (p) =>
        RECT_EDGE_KEYS.some((key) => key === p.key) &&
        doc.entities.find((e) => e.id === p.entityId) instanceof RectEntity,
    );
    // With one unambiguous side, the other point is the one to constrain.
    // Never reinterpret a pair of rectangle midpoints based on click order.
    if (pointAndLine && sides.length === 1) pts = pts.filter((p) => p !== sides[0]);
    for (const p of sides) {
      const ref = segmentRef(p.entityId, p.key);
      if (!lineRefs.includes(ref)) lineRefs.push(ref);
    }
  }

  const ok = (constraints: Constraint[]): BuildResult => ({ ok: true, constraints });
  const err = (error: string): BuildResult => ({ ok: false, error });

  switch (type) {
    case "coincident":
      if (pts.length === 2) return ok([makeConstraint("coincident", { points: [pts[0], pts[1]] })]);
      if (circles.length === 1 && lines.length === 1) {
        const circ = circles[0] as CircleEntity;
        const line = lines[0] as LineEntity;
        const key = dist(circ.center, line.a) <= dist(circ.center, line.b) ? "a" : "b";
        return ok([
          makeConstraint("coincident", {
            points: [
              { entityId: circ.id, key: "c" },
              { entityId: line.id, key },
            ],
          }),
        ]);
      }
      return err(t("constraintHints.errCoincident"));

    case "horizontal":
    case "vertical":
      // Picking an endpoint also selects its parent line. Explicit points take priority.
      if (pts.length === 2) return ok([makeConstraint(type, { points: [pts[0], pts[1]] })]);
      // Rectangles are axis-aligned. Turning one side onto the other axis
      // would satisfy the equation only by collapsing the rectangle.
      if (
        lineRefs.length === 1 &&
        doc.entities.find((e) => e.id === lineRefEntityId(lineRefs[0])) instanceof RectEntity
      )
        return err(t("constraintHints.errLineOrPoints"));
      if (lineRefs.length === 1) return ok([makeConstraint(type, { entities: [lineRefs[0]] })]);
      return err(t("constraintHints.errLineOrPoints"));

    case "parallel":
    case "perpendicular":
      return lineRefs.length === 2
        ? ok([makeConstraint(type, { entities: lineRefs })])
        : err(t("constraintHints.errTwoLines"));

    case "equal":
      if (lineRefs.length === 2) return ok([makeConstraint("equal", { entities: lineRefs })]);
      if (circular.length === 2) return ok([makeConstraint("equal", { entities: ids(circular) })]);
      return err(t("constraintHints.errEqual"));

    case "concentric":
      return circular.length === 2
        ? ok([makeConstraint("concentric", { entities: ids(circular) })])
        : err(t("constraintHints.errTwoCircles"));

    case "tangent": {
      if (lineRefs.length === 1 && circular.length === 1)
        return ok([makeConstraint("tangent", { entities: [lineRefs[0], circular[0].id] })]);
      if (circular.length === 2)
        return ok([makeConstraint("tangent", { entities: ids(circular) })]);
      return err(t("constraintHints.errTangent"));
    }

    case "pointOnLine": {
      const targetLines =
        pts.length === 1
          ? lineRefs.filter((l) => lineRefEntityId(l) !== pts[0].entityId)
          : lineRefs;
      return pts.length === 1 && targetLines.length === 1
        ? ok([makeConstraint("pointOnLine", { points: [pts[0]], entities: [targetLines[0]] })])
        : err(t("constraintHints.errPointOnLine"));
    }

    case "pointOnArc":
    case "pointOnCircle": {
      // The picked point also selects its owner. Constraining a centre to
      // its own circumference would shrink the radius to zero.
      const targets = (type === "pointOnArc" ? arcs : circles).filter(
        (e) => e.id !== pts[0]?.entityId,
      );
      return pts.length === 1 && targets.length === 1
        ? ok([makeConstraint(type, { points: [pts[0]], entities: [targets[0].id] })])
        : err(
            t(
              type === "pointOnArc"
                ? "constraintHints.errPointOnArc"
                : "constraintHints.errPointOnCircle",
            ),
          );
    }

    case "midpoint": {
      const targetLines =
        pts.length === 1
          ? lineRefs.filter((l) => lineRefEntityId(l) !== pts[0].entityId)
          : lineRefs;
      if (pts.length === 1 && targetLines.length === 1)
        return ok([makeConstraint("midpoint", { points: [pts[0]], entities: [targetLines[0]] })]);
      // Two-point variant: the first selected point becomes the midpoint of
      // the other two (e.g. circle centre + two opposite rectangle corners).
      if (pts.length === 3 && ents.every((e) => pts.some((p) => p.entityId === e.id)))
        return ok([makeConstraint("midpoint", { points: [pts[0], pts[1], pts[2]] })]);
      return err(t("constraintHints.errMidpoint"));
    }

    case "symmetric": {
      // A line selected through an endpoint is not a separately picked axis.
      const axes = lineRefs.filter((ref) => !pts.some((p) => p.entityId === ref));
      return pts.length === 2 && axes.length === 1
        ? ok([makeConstraint("symmetric", { points: [pts[0], pts[1]], entities: axes })])
        : err(t("constraintHints.errSymmetric"));
    }

    case "collinear":
      return lineRefs.length === 2
        ? ok([makeConstraint("collinear", { entities: lineRefs })])
        : err(t("constraintHints.errTwoLines"));

    case "angle": {
      if (lineRefs.length !== 2) return err(t("constraintHints.errTwoLines"));
      const byId = new Map(doc.entities.map((e) => [e.id, e]));
      const geo: Geo = (id) => byId.get(id);
      const g1 = resolveLineGeom(geo, lineRefs[0]);
      const g2 = resolveLineGeom(geo, lineRefs[1]);
      if (!g1 || !g2) return err(t("constraintHints.errTwoLines"));
      const angle = measureAngleBetweenLines(g1, g2);
      return ok([makeConstraint("angle", { entities: lineRefs, params: [angle] })]);
    }

    case "fixedPoint": {
      if (pts.length < 1) return err(t("constraintHints.errPoints"));
      const constraints: Constraint[] = [];
      for (const pt of pts) {
        const ent = doc.entities.find((e) => e.id === pt.entityId);
        if (!ent) continue;
        try {
          const pos = ent.getPoint(pt.key);
          constraints.push(makeConstraint("fixedPoint", { points: [pt], params: [pos.x, pos.y] }));
        } catch {
          /* skip invalid point refs */
        }
      }
      return constraints.length > 0 ? ok(constraints) : err(t("constraintHints.errPoints"));
    }

    case "fixed": {
      if (!ents.length) return err(t("constraintHints.errEntities"));
      const targets = ents.filter(
        (e) =>
          !doc.isLinkedCopy(e.id) &&
          !doc.constraints.some((c) => c.type === "fixed" && c.entities.includes(e.id)),
      );
      return targets.length
        ? ok(targets.map((e) => makeConstraint("fixed", { entities: [e.id] })))
        : err(t("constraintHints.alreadyImplied"));
    }

    case "center":
      // Not creatable from the Constraints bar — it's emitted by the Center /
      // Align command (which knows the mover and reference). Kept for exhaustiveness.
      return err(t("constraintHints.errCenter"));
  }
}

export class ConstraintBar {
  private typeButtons: { type: ConstraintType; el: HTMLButtonElement; name: HTMLElement }[] = [];
  /** Says what to do when no button is shown. */
  private hintEl!: HTMLElement;
  private msgEl!: HTMLElement;
  private labelEl!: HTMLElement;
  private varsBtn: HTMLButtonElement | null = null;

  constructor(
    private host: HTMLElement,
    private doc: CADDocument,
    private onSolve: () => SolveResult | null,
    private pushHistory: () => void,
    private undo: () => void,
    /** Bring the Variables panel into view; the button is there only when this is. */
    private showVariables?: () => void,
  ) {
    this.build();
    this.relabel();
    onLocaleChange(() => this.relabel());
    this.doc.onChange(() => this.refresh());
    this.refresh();
  }

  private build(): void {
    const { showVariables } = this;
    if (showVariables) {
      // First, so that no constraint coming or going ever moves it. Not a `.cbtn`:
      // those are painted the colour of the constraint they create.
      this.varsBtn = document.createElement("button");
      this.varsBtn.className = "vars-btn";
      this.varsBtn.textContent = "ƒx";
      this.varsBtn.addEventListener("click", () => showVariables());
      this.host.appendChild(this.varsBtn);
    }

    const label = document.createElement("span");
    label.className = "cb-label";
    label.textContent = "Constraints";
    this.host.appendChild(label);
    this.labelEl = label;

    for (const type of BUTTONS) {
      const btn = document.createElement("button");
      btn.className = "cbtn";
      btn.innerHTML = CONSTRAINT_ICONS[type];
      const name = document.createElement("span");
      name.className = "cbtn-name";
      btn.appendChild(name);
      btn.addEventListener("click", () => this.apply(type));
      this.host.appendChild(btn);
      this.typeButtons.push({ type, el: btn, name });
    }

    this.hintEl = document.createElement("span");
    this.hintEl.className = "cb-hint";
    this.host.appendChild(this.hintEl);

    const existingMsg = document.getElementById("constraint-msg");
    if (existingMsg) {
      this.msgEl = existingMsg;
    } else {
      this.msgEl = document.createElement("span");
      this.msgEl.className = "cb-msg";
      this.host.appendChild(this.msgEl);
    }
  }

  relabel(): void {
    if (this.labelEl) {
      this.labelEl.textContent = t("constraints.title");
    }
    if (this.varsBtn) {
      this.varsBtn.title = t("variables.openTip");
      this.varsBtn.setAttribute("aria-label", t("variables.title"));
    }
    for (const { type, el, name } of this.typeButtons) {
      const label = constraintLabel(type);
      name.textContent = label;
      el.title = `${label} — ${t(`constraints.${type}Tip`)}`;
      el.setAttribute("aria-label", label);
    }
    if (this.hintEl) this.refresh();
  }

  private apply(type: ConstraintType): void {
    const res = buildConstraintsFor(type, this.doc);
    if (!res.ok) {
      this.message(res.error, "error");
      return;
    }

    // Fix removes variables instead of adding equations. Its rank change is
    // always zero, even for a completely free shape.
    if (type !== "fixed") {
      const { variables, rankWithout, rankWith } = constraintJacobianRankChange(
        this.doc,
        res.constraints,
      );
      const rankIncrease = rankWith - rankWithout;
      const effectiveDof = variables - rankWithout;

      if (rankIncrease === 0) {
        this.message(t("constraintHints.alreadyImplied"), "error");
        return;
      }
      if (rankIncrease > effectiveDof) {
        this.message(
          t("constraintHints.wouldOverConstrain", { dof: effectiveDof, rank: rankIncrease }),
          "error",
        );
        return;
      }
    }
    this.pushHistory();
    // Seeding moves real geometry. Refusals and Undo must preserve the original points.
    seedConstraintPoints(this.doc, res.constraints);
    for (const c of res.constraints) this.doc.addConstraint(c);
    this.doc.clearSelection();
    const solveRes = this.onSolve();

    if (solveRes && !solveRes.converged) {
      this.undo();
      this.message(t("constraintHints.conflicts"), "error");
      return;
    }

    // Non-blocking warning: a line↔arc tangent whose contact point falls outside
    // the arc's sweep is valid but the visible arc won't actually touch the line.
    const geo: Geo = (() => {
      const m = new Map(this.doc.entities.map((e) => [e.id, e]));
      return (id) => m.get(id);
    })();
    if (res.constraints.some((c) => tangentContactOutsideArcSweep(c, geo))) {
      this.message(t("constraintHints.tangentOutsideSweep"), "warn");
      return;
    }

    this.message(t("constraintHints.added", { type: constraintLabel(type).toLowerCase() }), "ok");
  }

  private refresh(): void {
    const hasSelection =
      this.doc.selected.length > 0 ||
      this.doc.selectedPoints.length > 0 ||
      this.doc.selectedSegments.length > 0;
    let shown = 0;
    for (const { type, el } of this.typeButtons) {
      const fits = hasSelection && buildConstraintsFor(type, this.doc).ok;
      el.hidden = !fits;
      if (fits) shown++;
    }
    this.hintEl.hidden = shown > 0;
    this.hintEl.textContent = t(hasSelection ? "constraints.noneFit" : "constraints.pick");
    // Cleared when the selection goes away, so a message about geometry you are
    // no longer holding cannot linger.
    if (!hasSelection) {
      this.msgEl.textContent = "";
      this.msgEl.className = "cb-msg";
    }
  }

  private message(text: string, kind: "error" | "ok" | "warn"): void {
    this.msgEl.textContent = text;
    this.msgEl.className = `cb-msg ${kind}`;
  }
}
