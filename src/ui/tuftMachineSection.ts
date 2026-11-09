/**
 * The tufting gun's half of Machine Settings: where the needle goes in and
 * out, how the gun turns, and how it is switched on and off.
 *
 * Machine configuration, stored per computer (core/prefs.ts) and never in a
 * design — the same gun tufts every rug. Every label says what the setting
 * does to the machine, with the G-code word beside it, because these are the
 * numbers someone reads off their own build.
 */

import {
  formatStops,
  parseStops,
  sanitizeTuftMachine,
  type TuftMachine,
} from "../cam/tufting/tuftMachine";
import { formatLength, parseLength, type Unit } from "../core/units";
import { t } from "../i18n";

export interface TuftMachineSection {
  root: HTMLElement;
  /** The settings as entered, or null when one of them can't be used (and is marked). */
  read(): TuftMachine | null;
}

function row(label: string, control: HTMLElement, tip?: string): HTMLElement {
  const field = document.createElement("div");
  field.className = "post-settings-field post-settings-row";
  const lab = document.createElement("label");
  lab.textContent = label;
  field.append(lab, control);
  if (tip) field.title = tip;
  return field;
}

function input(value: string, width = "90px"): HTMLInputElement {
  const i = document.createElement("input");
  i.type = "text";
  i.value = value;
  i.className = "unit post-settings-select";
  i.style.width = width;
  return i;
}

function check(label: string, checked: boolean, tip: string): { row: HTMLElement; box: HTMLInputElement } {
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = checked;
  const r = document.createElement("label");
  r.className = "post-settings-check";
  const text = document.createElement("span");
  text.textContent = label;
  r.append(box, text);
  r.title = tip;
  return { row: r, box };
}

export function buildTuftMachineSection(stored: unknown, du: Unit): TuftMachineSection {
  const m0 = sanitizeTuftMachine(stored);
  const root = document.createElement("div");
  root.className = "post-settings-tufting";

  const heading = document.createElement("h3");
  heading.className = "post-settings-section-title";
  heading.textContent = t("tufting.machineHeading");

  // Z positions are lengths the owner measures on the machine, so they follow
  // the drawing's unit like the bed does; stored in mm either way.
  const workZ = input(formatLength(m0.workZ, du));
  const clearZ = input(formatLength(m0.clearZ, du));
  const plunge = input(String(m0.plungeFeed));

  const turnSel = document.createElement("select");
  turnSel.className = "unit post-settings-select";
  for (const [v, key] of [
    ["stops", "tufting.turnStops"],
    ["free", "tufting.turnFree"],
  ] as const) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = t(key);
    turnSel.appendChild(o);
  }
  turnSel.value = m0.turn;

  const aZeroSel = document.createElement("select");
  aZeroSel.className = "unit post-settings-select";
  for (const [v, key] of [
    ["right", "tufting.aZeroRight"],
    ["left", "tufting.aZeroLeft"],
  ] as const) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = t(key);
    aZeroSel.appendChild(o);
  }
  aZeroSel.value = m0.aZeroLeft ? "left" : "right";

  const stops = input(formatStops(m0.stops), "170px");
  const aMin = input(String(m0.aMin));
  const aMax = input(String(m0.aMax));
  const lift = input(String(m0.liftAngle));

  const pivot = check(t("tufting.pivotInCloth"), m0.pivotInCloth, t("tufting.pivotInClothTip"));
  const stopToTurn = check(t("tufting.stopGunToTurn"), m0.stopGunToTurn, t("tufting.stopGunToTurnTip"));
  const applyPivot = (): void => {
    stopToTurn.box.disabled = !pivot.box.checked;
  };
  pivot.box.addEventListener("change", applyPivot);
  applyPivot();
  const turnFeed = input(String(m0.turnFeed));
  const yUp = check(t("tufting.yUpOnly"), m0.yUpOnly, t("tufting.yUpOnlyTip"));
  const mirror = check(t("tufting.mirror"), m0.mirror, t("tufting.mirrorTip"));
  const gunOn = input(m0.gunOn, "170px");
  const gunOff = input(m0.gunOff, "170px");
  gunOn.placeholder = t("tufting.gunByHand");
  gunOff.placeholder = t("tufting.gunByHand");
  const delay = input(String(m0.gunDelay));
  const offDelay = input(String(m0.gunOffDelay));

  const yarnSel = document.createElement("select");
  yarnSel.className = "unit post-settings-select";
  yarnSel.dataset.testid = "tuft-yarn-change";
  for (const [v, key] of [
    ["pause", "tufting.yarnChangePause"],
    ["m6", "tufting.yarnChangeM6"],
  ] as const) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = t(key);
    yarnSel.appendChild(o);
  }
  yarnSel.value = m0.yarnChange;

  const stopsRow = row(t("tufting.stops"), stops, t("tufting.stopsTip"));
  const freeRows = [
    row(t("tufting.aMin"), aMin),
    row(t("tufting.aMax"), aMax),
    row(t("tufting.liftAngle"), lift, t("tufting.liftAngleTip")),
  ];
  const note = document.createElement("p");
  note.className = "post-settings-note";
  const applyAZero = (): void => {
    note.textContent = t(aZeroSel.value === "left" ? "tufting.angleNoteLeft" : "tufting.angleNote");
  };
  aZeroSel.addEventListener("change", applyAZero);
  applyAZero();

  root.append(
    heading,
    row(t("tufting.workZ", { unit: du }), workZ, t("tufting.workZTip")),
    row(t("tufting.clearZ", { unit: du }), clearZ, t("tufting.clearZTip")),
    row(t("tufting.plungeFeed"), plunge, t("tufting.plungeFeedTip")),
    row(t("tufting.turn"), turnSel, t("tufting.turnTip")),
    row(t("tufting.aZero"), aZeroSel, t("tufting.aZeroTip")),
    stopsRow,
    ...freeRows,
    note,
    pivot.row,
    stopToTurn.row,
    row(t("tufting.turnFeed"), turnFeed, t("tufting.turnFeedTip")),
    yUp.row,
    mirror.row,
    row(t("tufting.gunOn"), gunOn, t("tufting.gunOnTip")),
    row(t("tufting.gunOff"), gunOff, t("tufting.gunOnTip")),
    row(t("tufting.gunDelay"), delay, t("tufting.gunDelayTip")),
    row(t("tufting.gunOffDelay"), offDelay, t("tufting.gunOffDelayTip")),
    row(t("tufting.yarnChange"), yarnSel, t("tufting.yarnChangeTip")),
  );

  const applyTurn = (): void => {
    const free = turnSel.value === "free";
    stopsRow.style.display = free ? "none" : "";
    for (const r of freeRows) r.style.display = free ? "" : "none";
  };
  turnSel.addEventListener("change", applyTurn);
  applyTurn();

  const mark = (el: HTMLInputElement, bad: boolean): void => {
    el.style.outline = bad ? "2px solid var(--danger,#e05555)" : "";
  };
  const num = (el: HTMLInputElement): number | null => {
    const v = Number(el.value.trim());
    const ok = el.value.trim() !== "" && Number.isFinite(v);
    mark(el, !ok);
    return ok ? v : null;
  };
  const len = (el: HTMLInputElement): number | null => {
    const v = parseLength(el.value, du);
    mark(el, v === null);
    return v;
  };

  return {
    root,
    read(): TuftMachine | null {
      const w = len(workZ);
      const c = len(clearZ);
      const pf = num(plunge);
      const lo = num(aMin);
      const hi = num(aMax);
      const la = num(lift);
      const dl = num(delay);
      const odl = num(offDelay);
      const tf = num(turnFeed);
      if (tf !== null && tf < 0) mark(turnFeed, true);
      if (tf === null || tf < 0) return null;
      const free = turnSel.value === "free";
      const st = parseStops(stops.value);
      mark(stops, !free && st.length === 0);
      // The needle has to come out of the cloth to travel: in and out at the
      // same Z would drag it between every run.
      const sameZ = w !== null && c !== null && Math.abs(w - c) < 0.01;
      mark(clearZ, c === null || sameZ);
      if (w === null || c === null || sameZ || pf === null || dl === null || odl === null) return null;
      if (free && lo !== null && hi !== null) mark(aMax, hi <= lo);
      if (free ? lo === null || hi === null || la === null || hi <= lo : st.length === 0) return null;
      return sanitizeTuftMachine({
        workZ: w,
        clearZ: c,
        plungeFeed: pf,
        turn: free ? "free" : "stops",
        aZeroLeft: aZeroSel.value === "left",
        stops: st.length > 0 ? st : m0.stops,
        aMin: lo ?? m0.aMin,
        aMax: hi ?? m0.aMax,
        liftAngle: la ?? m0.liftAngle,
        pivotInCloth: pivot.box.checked,
        stopGunToTurn: stopToTurn.box.checked,
        turnFeed: tf,
        yUpOnly: yUp.box.checked,
        mirror: mirror.box.checked,
        gunOn: gunOn.value,
        gunOff: gunOff.value,
        gunDelay: dl,
        gunOffDelay: odl,
        yarnChange: yarnSel.value === "m6" ? "m6" : "pause",
      });
    },
  };
}
