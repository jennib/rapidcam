// @vitest-environment happy-dom
/**
 * File ▸ Open in Desktop App, in the browser: a copy of the open design is
 * downloaded for the desktop app to open, and the design here is left alone.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import desktop from "../electron-builder.config.mjs";
import { parseRcam } from "../src/io/fileio";
import { ProjectManager } from "../src/io/projectManager";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { FileMenu, type FileMenuCallbacks } from "../src/ui/fileMenu";
import { openInDesktopApp } from "../src/ui/openInDesktopDialog";

const ROW = "Open in Desktop App…";
let downloads: { name: string; blob: Blob }[];

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
  downloads = [];
  const blobs = new Map<string, Blob>();
  vi.spyOn(URL, "createObjectURL").mockImplementation((b) => {
    const url = `blob:test/${blobs.size}`;
    blobs.set(url, b as Blob);
    return url;
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push({ name: this.download, blob: blobs.get(this.href)! });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as unknown as { rcamDesktop?: object }).rcamDesktop;
});

function project() {
  const doc = new CADDocument({ width: 300, height: 200 });
  const pm = new ProjectManager(doc, {
    onDocumentChange: () => {},
    onDirtyChanged: () => {},
    onSolve: () => {},
    onFitView: () => {},
    onCloseEditors: () => {},
    onDiagnostics: () => {},
  });
  pm.currentFileName = "kitchen";
  doc.add(new RectEntity({ x: 10, y: 10 }, { x: 110, y: 60 }));
  return { doc, pm };
}

describe("the copy", () => {
  test("is the open design, under its own name", async () => {
    const { doc, pm } = project();
    expect(pm.downloadForDesktop()).toBe("kitchen.rcam");
    expect(downloads.map((d) => d.name)).toEqual(["kitchen.rcam"]);
    const file = parseRcam(await downloads[0].blob.text());
    const ids = (file.entities as { id: string }[]).map((e) => e.id);
    expect(ids).toContain(doc.entities.at(-1)!.id);
  });

  test("has the type the desktop installers register, not JSON's", () => {
    project().pm.downloadForDesktop();
    const [association] = desktop.fileAssociations as { ext: string; mimeType: string }[];
    expect(association.ext).toBe("rcam");
    expect(downloads[0].blob.type).toBe(association.mimeType);
  });

  test("is not a save: unsaved work here stays marked as unsaved", () => {
    const { pm } = project();
    pm.markDirty();
    expect(pm.isDirty, "control").toBe(true);
    pm.downloadForDesktop();
    expect(pm.isDirty).toBe(true);
    expect(pm.currentFileName).toBe("kitchen");
  });
});

describe("the dialog", () => {
  const dialog = () => document.querySelector<HTMLElement>(".open-in-desktop");
  const button = (label: string) =>
    [...dialog()!.querySelectorAll("button")].find((b) => b.textContent === label)!;

  test("saves the copy at once, names it, and says where to find it", () => {
    const save = vi.fn(() => "kitchen.rcam");
    openInDesktopApp(save);
    expect(save).toHaveBeenCalledTimes(1);
    expect(dialog()!.textContent).toContain("kitchen.rcam");
    expect(dialog()!.textContent).toContain("list of downloads");
    expect(dialog()!.querySelector("a")!.href).toBe("https://rcamhub.com/download");
  });

  test("Save the copy again does, and Close closes", () => {
    const save = vi.fn(() => "kitchen.rcam");
    openInDesktopApp(save);
    button("Save the copy again").click();
    expect(save).toHaveBeenCalledTimes(2);
    expect(dialog()).not.toBeNull();
    button("Close").click();
    expect(dialog()).toBeNull();
  });

  test("Firefox's own way to skip a step is told to Firefox only", () => {
    openInDesktopApp(() => "a.rcam");
    expect(dialog()!.textContent).not.toContain("Always Open Similar Files");
    button("Close").click();
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 Gecko/20100101 Firefox/153.0");
    openInDesktopApp(() => "a.rcam");
    expect(dialog()!.textContent).toContain("Always Open Similar Files");
  });
});

describe("the File menu", () => {
  function rows() {
    const run = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const cb = new Proxy({ onOpenInDesktop: run } as Partial<FileMenuCallbacks>, {
      get: (o, k) => o[k as keyof FileMenuCallbacks] ?? (() => {}),
    }) as FileMenuCallbacks;
    new FileMenu(host, cb);
    host.querySelector("button")!.click();
    return { run, items: [...document.querySelectorAll<HTMLElement>(".fmenu-item")] };
  }

  test("has it in the browser", () => {
    const { run, items } = rows();
    items.find((i) => i.textContent === ROW)!.click();
    expect(run).toHaveBeenCalledTimes(1);
  });

  test("does not have it inside the desktop app", () => {
    (window as unknown as { rcamDesktop: object }).rcamDesktop = { platform: "test" };
    const labels = rows().items.map((i) => i.textContent);
    expect(labels.some((l) => l?.startsWith("Save to rcamhub")), "control: the menu built").toBe(true);
    expect(labels).not.toContain(ROW);
  });
});
