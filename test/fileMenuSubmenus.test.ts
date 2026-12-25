// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from "vitest";
import { FileMenu, type FileMenuCallbacks } from "../src/ui/fileMenu";
import { getExamples } from "../src/io/examples";

/** Each callback records its name, so a test can see which one a click ran. */
function callbacks(calls: string[]): FileMenuCallbacks {
  const record = (name: string) => () => {
    calls.push(name);
  };
  return {
    onNew: record("new"),
    onStartScreen: record("startScreen"),
    onOpen: record("open"),
    onCompare: record("compare"),
    onSave: record("save"),
    onSaveAs: record("saveAs"),
    onCopyFile: record("copyFile"),
    onShareLink: record("shareLink"),
    onSaveToHub: record("saveToHub"),
    onOpenInDesktop: record("openInDesktop"),
    onOpenRecent: record("openRecent"),
    onOpenExample: (entry) => calls.push(`example:${entry.name}`),
    onImportSvg: record("importSvg"),
    onImportDxf: record("importDxf"),
    onImportImage: record("importImage"),
    onImportStl: record("importStl"),
    onExportSvg: record("exportSvg"),
    onExportDxf: record("exportDxf"),
    onExportStl: record("exportStl"),
    onSaveSetup: record("saveSetup"),
    onLoadSetup: record("loadSetup"),
  };
}

/** A row's label, without its shortcut or its submenu arrow. */
function rowLabel(row: HTMLElement): string {
  return (row.querySelector("span:not(.fmenu-arrow):not(.fmenu-kbd)")?.textContent ?? "").trim();
}

function rowsOf(menu: ParentNode): HTMLElement[] {
  return [...menu.querySelectorAll<HTMLElement>(".fmenu-item")];
}

function rowNamed(menu: ParentNode, label: string): HTMLElement {
  const row = rowsOf(menu).find((el) => rowLabel(el) === label);
  if (!row) throw new Error(`no row labelled "${label}"`);
  return row;
}

/** A pointer entering a row, which is what opens or shuts a flyout. */
function hover(row: HTMLElement): void {
  row.dispatchEvent(new Event("pointerenter"));
}

describe("File menu submenus", () => {
  let host: HTMLElement;
  let calls: string[];

  const fileButton = () => host.querySelector("button") as HTMLButtonElement;
  const dropdown = () => document.querySelector(".fmenu-dropdown") as HTMLElement;
  const flyout = () => document.querySelector<HTMLElement>(".fmenu-flyout");
  const submenuRow = (label: string) => rowNamed(dropdown(), label);
  const flyoutLabels = () => rowsOf(flyout()!).map(rowLabel);

  beforeEach(() => {
    document.body.innerHTML = "";
    host = document.createElement("div");
    document.body.appendChild(host);
    calls = [];
    new FileMenu(host, callbacks(calls));
  });

  it("lists Import, Export and Examples as rows, not the items under them", () => {
    fileButton().click();
    const labels = rowsOf(dropdown()).map(rowLabel);
    expect(labels).toContain("Import");
    expect(labels).toContain("Export");
    expect(labels).toContain("Examples");
    for (const item of ["Import SVG", "Export DXF", getExamples()[0].name]) {
      expect(labels).not.toContain(item);
    }
    expect(flyout()).toBeNull();
  });

  it("opens each submenu on hover, with its items in order", () => {
    fileButton().click();
    hover(submenuRow("Import"));
    expect(flyoutLabels()).toEqual([
      "Import SVG",
      "Import DXF",
      "Import Image…",
      "Import 3D Model (STL)…",
    ]);
    hover(submenuRow("Export"));
    expect(flyoutLabels()).toEqual(["Export SVG", "Export DXF", "Export 3D Mesh (STL)…"]);
    hover(submenuRow("Examples"));
    expect(flyoutLabels()).toEqual(getExamples().map((ex) => ex.name));
  });

  it("opens a submenu on click as well, for touch screens", () => {
    fileButton().click();
    submenuRow("Import").click();
    expect(flyoutLabels()).toContain("Import DXF");
  });

  it("runs the chosen import and closes both menus", () => {
    fileButton().click();
    hover(submenuRow("Import"));
    rowNamed(flyout()!, "Import DXF").click();
    expect(calls).toEqual(["importDxf"]);
    expect(dropdown().style.display).toBe("none");
    expect(flyout()).toBeNull();
  });

  it("runs the chosen export", () => {
    fileButton().click();
    hover(submenuRow("Export"));
    rowNamed(flyout()!, "Export DXF").click();
    expect(calls).toEqual(["exportDxf"]);
  });

  it("saves and loads the setup from My Setup", () => {
    for (const [label, call] of [
      ["Save My Setup…", "saveSetup"],
      ["Load My Setup…", "loadSetup"],
    ]) {
      fileButton().click();
      hover(submenuRow("My Setup"));
      rowNamed(flyout()!, label).click();
      expect(calls.pop()).toBe(call);
    }
  });

  it("opens the chosen example", () => {
    fileButton().click();
    hover(submenuRow("Examples"));
    const [, second] = getExamples();
    rowNamed(flyout()!, second.name).click();
    expect(calls).toEqual([`example:${second.name}`]);
    expect(flyout()).toBeNull();
  });

  it("keeps one flyout open, the one under the pointer", () => {
    fileButton().click();
    hover(submenuRow("Import"));
    hover(submenuRow("Export"));
    expect(document.querySelectorAll(".fmenu-flyout")).toHaveLength(1);
    expect(flyoutLabels()).toEqual(["Export SVG", "Export DXF", "Export 3D Mesh (STL)…"]);
    expect(submenuRow("Import").classList.contains("fmenu-item--open")).toBe(false);
    expect(submenuRow("Export").classList.contains("fmenu-item--open")).toBe(true);
  });

  it("shuts the flyout when the pointer moves to a plain row", () => {
    fileButton().click();
    hover(submenuRow("Import"));
    hover(rowNamed(dropdown(), "New Project"));
    expect(flyout()).toBeNull();
  });

  it("shuts the flyout when the File menu closes", () => {
    fileButton().click();
    hover(submenuRow("Export"));
    fileButton().click();
    expect(flyout()).toBeNull();
    expect(dropdown().style.display).toBe("none");
  });
});
