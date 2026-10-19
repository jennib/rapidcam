// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from "vitest";
import { FileMenu, type FileMenuCallbacks } from "../src/ui/fileMenu";
import { getExamples, type ExampleEntry } from "../src/io/examples";

const noop = () => {};

function callbacks(onOpenExample: (entry: ExampleEntry) => void): FileMenuCallbacks {
  return {
    onNew: noop,
    onStartScreen: noop,
    onOpen: noop,
    onCompare: noop,
    onSave: noop,
    onSaveAs: noop,
    onCopyFile: noop,
    onShareLink: noop,
    onSaveToHub: noop,
    onOpenRecent: noop,
    onOpenExample,
    onAiAssistant: noop,
    onImportSvg: noop,
    onImportDxf: noop,
    onImportImage: noop,
    onImportStl: noop,
    onExportSvg: noop,
    onExportDxf: noop,
    onExportStl: noop,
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

describe("File menu: Examples submenu", () => {
  let host: HTMLElement;
  let opened: ExampleEntry[];

  const fileButton = () => host.querySelector("button") as HTMLButtonElement;
  const dropdown = () => document.querySelector(".fmenu-dropdown") as HTMLElement;
  const flyout = () => document.querySelector<HTMLElement>(".fmenu-flyout");
  const examplesRow = () => rowNamed(dropdown(), "Examples");

  beforeEach(() => {
    document.body.innerHTML = "";
    host = document.createElement("div");
    document.body.appendChild(host);
    opened = [];
    new FileMenu(
      host,
      callbacks((entry) => opened.push(entry)),
    );
  });

  it("lists one Examples row in the File menu, not the examples themselves", () => {
    fileButton().click();
    const labels = rowsOf(dropdown()).map(rowLabel);
    expect(labels).toContain("Examples");
    for (const ex of getExamples()) expect(labels).not.toContain(ex.name);
    expect(flyout()).toBeNull();
  });

  it("opens every example, in library order, when the Examples row is hovered", () => {
    fileButton().click();
    hover(examplesRow());
    expect(flyout()).not.toBeNull();
    expect(rowsOf(flyout()!).map(rowLabel)).toEqual(getExamples().map((ex) => ex.name));
    expect(examplesRow().classList.contains("fmenu-item--open")).toBe(true);
  });

  it("opens the flyout on click as well, for touch screens", () => {
    fileButton().click();
    examplesRow().click();
    expect(flyout()).not.toBeNull();
  });

  it("opens the chosen example and closes both menus", () => {
    fileButton().click();
    hover(examplesRow());
    const [, second] = getExamples();
    rowNamed(flyout()!, second.name).click();
    expect(opened).toHaveLength(1);
    expect(opened[0]).toBe(second);
    expect(dropdown().style.display).toBe("none");
    expect(flyout()).toBeNull();
  });

  it("shuts the flyout when the pointer moves to another File row", () => {
    fileButton().click();
    hover(examplesRow());
    expect(flyout()).not.toBeNull();
    hover(rowNamed(dropdown(), "New Project"));
    expect(flyout()).toBeNull();
    expect(examplesRow().classList.contains("fmenu-item--open")).toBe(false);
  });

  it("shuts the flyout when the File menu closes", () => {
    fileButton().click();
    hover(examplesRow());
    fileButton().click();
    expect(flyout()).toBeNull();
    expect(dropdown().style.display).toBe("none");
  });
});
