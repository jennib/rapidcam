// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDefaultOrigin, setDefaultOrigin } from "../src/core/prefs";
import { StorageKeys } from "../src/core/storageKeys";
import { getExamples } from "../src/io/examples";
import { applyFile, serializeDoc } from "../src/io/fileio";
import { ProjectManager } from "../src/io/projectManager";
import { CADDocument, type MachineKind, type OriginDef } from "../src/model/document";
import { type NewProjectConfig, openNewProjectDialog } from "../src/ui/newProjectDialog";
import { showMachineSettingsDialog } from "../src/ui/postSettingsDialog";

const LEFT_FRONT_TOP: OriginDef = { x: "left", y: "front", z: "top" };
const CENTRE_BED: OriginDef = { x: "center", y: "center", z: "bed" };

beforeEach(() => localStorage.clear());

describe("a file keeps its own zero", () => {
  const open = (file: ReturnType<typeof serializeDoc>): OriginDef => {
    const doc = new CADDocument({ width: 100, height: 100 });
    doc.origin = { ...CENTRE_BED };
    applyFile(doc, file);
    return doc.origin;
  };
  const file = serializeDoc(new CADDocument({ width: 100, height: 100 }), "part");

  it("the one it says", () => {
    expect(open({ ...file, origin: { x: "right", y: "back", z: "top" } })).toEqual({
      x: "right",
      y: "back",
      z: "top",
    });
  });

  it("and front left top when it says nothing, not the zero of the drawing before it", () => {
    const { origin: _, ...silent } = file;
    expect(open(silent as typeof file)).toEqual(LEFT_FRONT_TOP);
  });
});

describe("the zero of a new drawing", () => {
  it("is front left top until it is set, and anything unreadable counts as not set", () => {
    expect(getDefaultOrigin()).toEqual(LEFT_FRONT_TOP);
    for (const junk of ["", "middle-front-top", "left-front", "left-front-up"]) {
      localStorage.setItem(StorageKeys.machineDefaultOrigin, junk);
      expect(getDefaultOrigin(), junk).toEqual(LEFT_FRONT_TOP);
    }
    localStorage.setItem(StorageKeys.defaultProjectSettings, "{not json");
    expect(getDefaultOrigin()).toEqual(LEFT_FRONT_TOP);
  });

  it("carries over one saved in New Project before, until Machine Settings has its own", () => {
    localStorage.setItem(
      StorageKeys.defaultProjectSettings,
      JSON.stringify({ width: 300, origin: CENTRE_BED }),
    );
    expect(getDefaultOrigin()).toEqual(CENTRE_BED);
    setDefaultOrigin({ x: "right", y: "back", z: "top" });
    expect(getDefaultOrigin()).toEqual({ x: "right", y: "back", z: "top" });
  });
});

const pick = (label: string) =>
  document.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
const shown = (el: HTMLElement) => el.closest<HTMLElement>(".post-settings-row")!.style.display;

describe("Machine Settings", () => {
  const open = (kind: MachineKind = "mill") => {
    document.body.innerHTML = "";
    const doc = new CADDocument({ width: 100, height: 100 });
    doc.machineKind = kind;
    const pushHistory = vi.fn();
    showMachineSettingsDialog({ doc, pushHistory });
    return { doc, pushHistory };
  };
  const save = () =>
    document.querySelector<HTMLButtonElement>(".post-settings-buttons .btn-primary")!.click();

  it("sets it for new drawings, and leaves the open drawing's zero alone", () => {
    const { doc, pushHistory } = open();
    pick("Zero on new drawings").value = "center-back";
    pick("Z0 on new drawings").value = "bed";
    save();
    expect(getDefaultOrigin()).toEqual({ x: "center", y: "back", z: "bed" });
    expect(doc.origin).toEqual(LEFT_FRONT_TOP);
    expect(pushHistory).not.toHaveBeenCalled();
    open();
    expect(pick("Zero on new drawings").selectedOptions[0].textContent).toBe(
      "Middle of the stock's back edge",
    );
  });

  it("stores nothing when it was not touched", () => {
    open();
    save();
    expect(localStorage.getItem(StorageKeys.machineDefaultOrigin)).toBeNull();
  });

  it("asks for the height on flat milling only, and keeps it for the others", () => {
    setDefaultOrigin(CENTRE_BED);
    for (const [kind, zero, height] of [
      ["mill", "", ""],
      ["laser", "", "none"],
      ["mill-rotary", "", "none"],
      ["tufting", "none", "none"],
    ] as const) {
      open(kind);
      expect(shown(pick("Zero on new drawings")), kind).toBe(zero);
      expect(shown(pick("Z0 on new drawings")), kind).toBe(height);
      save();
      expect(getDefaultOrigin(), kind).toEqual(CENTRE_BED);
    }
  });
});

describe("New Project", () => {
  const start = (initial: Partial<NewProjectConfig> = {}) => {
    document.body.innerHTML = "";
    const made = vi.fn<(cfg: NewProjectConfig) => void>();
    openNewProjectDialog(initial, made);
    const selects = [...document.querySelectorAll<HTMLSelectElement>("#npd-backdrop select")];
    const having = (value: string) =>
      selects.find((s) => [...s.options].some((o) => o.value === value))!;
    const set = (value: string) => {
      having(value).value = value;
      having(value).dispatchEvent(new Event("change"));
    };
    const create = () => {
      document.querySelector<HTMLButtonElement>("#npd-backdrop .tp-apply-btn")!.click();
      return made.mock.calls[0][0].origin;
    };
    return { set, create };
  };

  it("starts from the machine's zero, not from one saved with an old stock size", () => {
    localStorage.setItem(
      StorageKeys.defaultProjectSettings,
      JSON.stringify({ origin: { x: "right", y: "back", z: "top" } }),
    );
    setDefaultOrigin(CENTRE_BED);
    expect(start().create()).toEqual(CENTRE_BED);
  });

  it("gives the height back after a look at a cylinder, which has only one", () => {
    setDefaultOrigin(CENTRE_BED);
    const p = start();
    p.set("mill-rotary");
    p.set("laser");
    p.set("mill");
    expect(p.create()).toEqual(CENTRE_BED);
  });

  it("Save as default sets the machine's zero, so the two never disagree", () => {
    setDefaultOrigin(CENTRE_BED);
    const p = start();
    p.set("right");
    document.querySelector<HTMLInputElement>("#npd-backdrop .settings-checkbox")!.checked = true;
    p.create();
    expect(getDefaultOrigin()).toEqual({ x: "right", y: "center", z: "bed" });
  });

  it("saving a cylinder does not change the height for flat stock", () => {
    setDefaultOrigin(CENTRE_BED);
    const p = start();
    p.set("mill-rotary");
    document.querySelector<HTMLInputElement>("#npd-backdrop .settings-checkbox")!.checked = true;
    expect(p.create().z).toBe("top");
    expect(getDefaultOrigin()).toEqual(CENTRE_BED);
  });
});

describe("opening something that exists", () => {
  it("every example keeps the zero in its file", () => {
    setDefaultOrigin(CENTRE_BED);
    const doc = new CADDocument({ width: 100, height: 100 });
    const pm = new ProjectManager(doc, {
      onDocumentChange: () => {},
      onDirtyChanged: () => {},
      onSolve: () => {},
      onFitView: () => {},
      onCloseEditors: () => {},
      onDiagnostics: () => {},
    });
    const examples = getExamples();
    expect(examples.length).toBeGreaterThan(5);
    for (const e of examples) {
      doc.origin = getDefaultOrigin();
      pm.loadDocument(e.file, e.name);
      expect(doc.origin, e.name).toEqual(e.file.origin ?? LEFT_FRONT_TOP);
    }
  });
});
