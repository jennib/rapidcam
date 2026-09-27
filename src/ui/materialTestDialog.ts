import { MATERIAL_TEST_DEFAULTS, type MaterialTestParams } from "../cam/materialTest";
import { t } from "../i18n";
import { registerModal } from "./modal";

type TestConfig = Omit<MaterialTestParams, "origin">;

/**
 * Collect parameters for the laser material-test grid. `onConfirm` receives the
 * swept ranges (the caller places the grid by supplying an `origin`).
 */
export function openMaterialTestDialog(onConfirm: (cfg: TestConfig) => void): void {
  document.getElementById("mtd-backdrop")?.remove();
  const d = { ...MATERIAL_TEST_DEFAULTS };

  const backdrop = document.createElement("div");
  backdrop.id = "mtd-backdrop";
  backdrop.className = "tp-backdrop";
  let unregister: () => void = () => {};
  const close = () => {
    unregister();
    backdrop.remove();
  };
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });

  const dialog = document.createElement("div");
  dialog.className = "tp-dialog npd-dialog";
  dialog.addEventListener("click", (e) => e.stopPropagation());
  backdrop.appendChild(dialog);

  const hdr = document.createElement("div");
  hdr.className = "tp-dialog-header";
  const titleEl = document.createElement("h3");
  titleEl.textContent = t("materialTest.title");
  hdr.appendChild(titleEl);
  dialog.appendChild(hdr);

  const body = document.createElement("div");
  body.className = "tp-dialog-body";
  dialog.appendChild(body);

  const note = document.createElement("p");
  note.className = "post-settings-note";
  note.textContent = t("materialTest.note");
  body.appendChild(note);

  const num = (label: string, get: () => number, set: (v: number) => void): HTMLElement => {
    const inp = document.createElement("input");
    inp.type = "number";
    inp.className = "dim";
    inp.step = "any";
    inp.value = String(get());
    inp.addEventListener("change", () => {
      const v = parseFloat(inp.value);
      if (Number.isFinite(v)) set(v);
    });
    const el = row(label, inp);
    body.appendChild(el);
    return el;
  };

  // Test type — engrave (fill squares) vs cut (trace outlines that drop out).
  const modeSel = document.createElement("select");
  modeSel.className = "unit";
  for (const [v, l] of [
    ["engrave", t("materialTest.modeEngrave")],
    ["cut", t("materialTest.modeCut")],
  ] as const) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = l;
    modeSel.appendChild(o);
  }
  modeSel.value = d.mode;
  body.appendChild(row(t("materialTest.testType"), modeSel));

  body.appendChild(sec(t("materialTest.powerSweep")));
  num(
    t("materialTest.minPower"),
    () => d.powerMin,
    (v) => {
      d.powerMin = clamp(v, 0, 100);
    },
  );
  num(
    t("materialTest.maxPower"),
    () => d.powerMax,
    (v) => {
      d.powerMax = clamp(v, 0, 100);
    },
  );
  num(
    t("materialTest.steps"),
    () => d.powerSteps,
    (v) => {
      d.powerSteps = Math.max(1, Math.round(v));
    },
  );

  body.appendChild(sec(t("materialTest.speedSweep")));
  num(
    t("materialTest.minSpeed"),
    () => d.speedMin,
    (v) => {
      d.speedMin = Math.max(1, v);
    },
  );
  num(
    t("materialTest.maxSpeed"),
    () => d.speedMax,
    (v) => {
      d.speedMax = Math.max(1, v);
    },
  );
  num(
    t("materialTest.steps"),
    () => d.speedSteps,
    (v) => {
      d.speedSteps = Math.max(1, Math.round(v));
    },
  );

  body.appendChild(sec(t("materialTest.grid")));
  num(
    t("materialTest.cellSize"),
    () => d.cellSize,
    (v) => {
      d.cellSize = Math.max(1, v);
    },
  );
  num(
    t("materialTest.gap"),
    () => d.gap,
    (v) => {
      d.gap = Math.max(0, v);
    },
  );
  const fillSpacingRow = num(
    t("materialTest.fillSpacing"),
    () => d.fillSpacing,
    (v) => {
      d.fillSpacing = Math.max(0.01, v);
    },
  );
  const passesRow = num(
    t("materialTest.passesPerCell"),
    () => d.cutPasses,
    (v) => {
      d.cutPasses = Math.max(1, Math.round(v));
    },
  );

  // Fill spacing applies to engrave; passes applies to cut. Show the relevant one.
  const applyMode = () => {
    const cut = d.mode === "cut";
    fillSpacingRow.style.display = cut ? "none" : "";
    passesRow.style.display = cut ? "" : "none";
  };
  modeSel.addEventListener("change", () => {
    d.mode = modeSel.value as "engrave" | "cut";
    applyMode();
  });
  applyMode();

  const labelsChk = document.createElement("input");
  labelsChk.type = "checkbox";
  labelsChk.className = "settings-checkbox";
  labelsChk.checked = d.labels;
  labelsChk.addEventListener("change", () => {
    d.labels = labelsChk.checked;
  });
  body.appendChild(row(t("materialTest.axisLabels"), labelsChk));

  const ftr = document.createElement("div");
  ftr.className = "tp-dialog-footer";
  const cancel = document.createElement("button");
  cancel.className = "btn";
  cancel.textContent = t("common.cancel");
  cancel.addEventListener("click", () => close());
  const create = document.createElement("button");
  create.className = "btn tp-apply-btn";
  create.textContent = t("materialTest.generate");
  create.addEventListener("click", () => {
    if (d.powerMax < d.powerMin) [d.powerMin, d.powerMax] = [d.powerMax, d.powerMin];
    if (d.speedMax < d.speedMin) [d.speedMin, d.speedMax] = [d.speedMax, d.speedMin];
    close();
    onConfirm(d);
  });
  ftr.appendChild(cancel);
  ftr.appendChild(create);
  dialog.appendChild(ftr);

  // Escape is handled globally by the modal manager; Enter submits.
  backdrop.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && document.activeElement !== cancel) create.click();
  });

  unregister = registerModal(backdrop, close);
  document.body.appendChild(backdrop);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function row(label: string, control: HTMLElement): HTMLElement {
  const g = document.createElement("div");
  g.className = "tp-field";
  const l = document.createElement("label");
  l.textContent = label;
  g.append(l, control);
  return g;
}

function sec(title: string): HTMLElement {
  const s = document.createElement("div");
  s.className = "tp-dialog-section-title";
  s.textContent = title;
  s.style.marginTop = "8px";
  return s;
}
