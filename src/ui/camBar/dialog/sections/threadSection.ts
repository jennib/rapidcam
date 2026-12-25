/**
 * Thread section: the thread a Thread toolpath cuts. It stands where Cut does, since
 * none of Cut's rows (passes down, allowance, start depth) mean anything to a thread
 * mill, which goes to the bottom first and works its way up. The Tool section stays:
 * a thread mill is a library cutter like any other.
 */
import { CAM_TERMS } from "../../../../cam/camTerms";
import { THREAD_SIZES } from "../../../../cam/thread";
import { knownSize, threadHoleSize } from "../../../../cam/threadOp";
import type { CoolantMode } from "../../../../cam/types";
import { getMachineHasCoolant } from "../../../../core/prefs";
import { formatLength } from "../../../../core/units";
import { t } from "../../../../i18n";
import type { CADDocument } from "../../../../model/document";
import { CircleEntity } from "../../../../model/entities";
import { dField, dSection, paramRow } from "../dialogDom";
import type { OpDialogEvents, OpState } from "../opDialogState";

const OWN_SIZE = "own";

export function buildThreadSection(
  doc: CADDocument,
  state: OpState,
  events: OpDialogEvents,
): { root: HTMLElement; update: () => void } {
  const sec = dSection(t("thread.title"));
  const u = doc.displayUnit;
  const len = (mm: number): string => `${formatLength(mm, u)} ${u}`;

  const sizeSel = document.createElement("select");
  sizeSel.className = "unit";
  sizeSel.dataset.testid = "thread-size";
  for (const [value, label] of [
    ...THREAD_SIZES.map((s) => [s.id, s.label]),
    [OWN_SIZE, t("thread.ownSize")],
  ]) {
    const o = document.createElement("option");
    o.value = value;
    o.textContent = label;
    sizeSel.appendChild(o);
  }
  sec.appendChild(dField(t("thread.size"), sizeSel, CAM_TERMS.threadSize));

  const note = document.createElement("div");
  note.className = "tp-type-pairs";
  note.dataset.testid = "thread-hole-note";

  const showSize = (): void => {
    const known = knownSize(state.threadDiameter, state.threadPitch);
    const formula = state.paramExprs.threadDiameter ?? state.paramExprs.threadPitch;
    sizeSel.value = known && formula === undefined ? known.id : OWN_SIZE;
    const hole = threadHoleSize(state.threadDiameter, state.threadPitch);
    const said = [t("thread.holeNote", { hole: len(hole) })];
    const picked = doc.entities.filter(
      (e): e is CircleEntity => e instanceof CircleEntity && state.entityIds.has(e.id),
    );
    const other = picked.find((c) => Math.abs(c.radius * 2 - hole) > 0.05);
    if (other) said.push(t("thread.holeOther", { hole: len(other.radius * 2) }));
    note.textContent = said.join(" ");
  };

  const row = (
    key: "threadDiameter" | "threadPitch" | "threadDepth" | "threadLarger" | "threadPasses",
    label: string,
    help: string,
    unit?: "len",
  ) =>
    paramRow(
      doc,
      state,
      key === "threadDepth" ? "depth" : key,
      label,
      () => state[key],
      (v) => {
        state[key] = v;
        showSize();
      },
      unit,
      { help, onChange: showSize },
    );

  const diameter = row("threadDiameter", t("thread.diameter", { unit: u }), CAM_TERMS.threadDiameter, "len");
  const pitch = row("threadPitch", t("thread.pitch", { unit: u }), CAM_TERMS.threadPitch, "len");
  const depth = row("threadDepth", t("thread.depth", { unit: u }), CAM_TERMS.threadDepth, "len");
  const larger = row("threadLarger", t("thread.larger", { unit: u }), CAM_TERMS.threadLarger, "len");
  const passes = row("threadPasses", t("thread.passes"), CAM_TERMS.threadPasses);

  sizeSel.addEventListener("change", () => {
    const s = THREAD_SIZES.find((x) => x.id === sizeSel.value);
    if (!s) return;
    diameter.setValue(s.diameter);
    pitch.setValue(s.pitch);
    showSize();
  });

  const handSel = document.createElement("select");
  handSel.className = "unit";
  handSel.dataset.testid = "thread-hand";
  for (const v of ["right", "left"] as const) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = t(`thread.${v}`);
    handSel.appendChild(o);
  }
  handSel.value = state.threadHand;
  handSel.addEventListener("change", () => {
    state.threadHand = handSel.value === "left" ? "left" : "right";
  });

  const springChk = document.createElement("input");
  springChk.type = "checkbox";
  springChk.className = "settings-checkbox";
  springChk.dataset.testid = "thread-spring";
  springChk.checked = state.threadSpringPass;
  springChk.addEventListener("change", () => {
    state.threadSpringPass = springChk.checked;
  });

  sec.append(
    diameter.el,
    pitch.el,
    note,
    depth.el,
    dField(t("thread.hand"), handSel, CAM_TERMS.threadHand),
    larger.el,
    passes.el,
    dField(t("thread.springPass"), springChk, CAM_TERMS.threadSpringPass),
  );

  let coolantSel: HTMLSelectElement | undefined;
  if (getMachineHasCoolant()) {
    coolantSel = document.createElement("select");
    coolantSel.className = "unit";
    for (const [v, label] of [
      ["off", t("toolpath.coolantNone")],
      ["mist", t("toolpath.coolantMist")],
      ["flood", t("toolpath.coolantFlood")],
    ]) {
      const o = document.createElement("option");
      o.value = v;
      o.textContent = label;
      coolantSel.appendChild(o);
    }
    const sel = coolantSel;
    sel.addEventListener("change", () => {
      state.coolant = sel.value as CoolantMode;
    });
    sec.appendChild(dField(t("toolpath.coolant"), sel));
  }

  const update = (): void => {
    for (const r of [diameter, pitch, depth, larger, passes]) r.syncView();
    if (coolantSel) coolantSel.value = state.coolant;
    showSize();
  };
  // The note compares the circles picked, so it follows the picking.
  events.onRefreshBeamLayer(showSize);
  update();
  return { root: sec, update };
}
