// @vitest-environment happy-dom
/**
 * CAM ▸ Image to Tufting in the running UI: where the button shows, and the
 * dialog driven from a picked picture to the layers and fills it adds.
 *
 * The decode itself needs a real browser (createImageBitmap + canvas), so it is
 * replaced by a picture made in the test; everything after it is the real dialog.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CADDocument } from "../src/model/document";
import { closeAllModals } from "../src/ui/modal";
import { openImageTuftDialog, yarnsFromRows } from "../src/ui/imageTuftDialog";
import { RectEntity } from "../src/model/entities";
import { openOpDialog } from "../src/ui/camBar/dialog/opDialog";
import { mountCamBar } from "./support/camBar";

const picked = vi.hoisted(() => ({ value: null as null | { name: string; width: number; height: number; rgba: Uint8ClampedArray } }));
vi.mock("../src/core/imageManager", async (orig) => ({
  ...(await orig<typeof import("../src/core/imageManager")>()),
  decodeImageFileColour: async () => {
    if (!picked.value) throw new Error("not a picture");
    return picked.value;
  },
}));

/** 60×40: a red square holding a blue square, on white. */
function flag() {
  const w = 60;
  const h = 40;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const blue = x >= 25 && x < 35 && y >= 15 && y < 25;
      const red = x >= 10 && x < 50 && y >= 5 && y < 35;
      rgba.set(blue ? [30, 60, 200, 255] : red ? [220, 30, 30, 255] : [255, 255, 255, 255], (y * w + x) * 4);
    }
  return { name: "flag", width: w, height: h, rgba };
}

function tuftDoc(): CADDocument {
  const doc = new CADDocument({ width: 600, height: 400 });
  doc.machineKind = "tufting";
  return doc;
}

const dialog = (): HTMLElement => {
  const d = document.querySelector<HTMLElement>(".image-tuft-dialog");
  if (!d) throw new Error("dialog not open");
  return d;
};
const byTestId = <T extends HTMLElement>(id: string): T => {
  const el = dialog().querySelector<T>(`[data-testid="${id}"]`);
  if (!el) throw new Error(`no ${id}`);
  return el;
};

/** Pick a file the way a person does: set the input's files, fire change, let the decode settle. */
async function pick(): Promise<void> {
  const input = dialog().querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("no file input");
  Object.defineProperty(input, "files", { value: [new File(["x"], "flag.png")], configurable: true });
  input.dispatchEvent(new Event("change"));
  await vi.waitFor(() => expect(byTestId("image-tuft-yarns").children.length).toBeGreaterThan(0));
}

beforeEach(() => {
  picked.value = flag();
});
afterEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
});

describe("the Image to Tufting button", () => {
  const button = (doc: CADDocument): HTMLElement | null => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    mountCamBar(host, doc);
    return host.querySelector<HTMLElement>(".cam-image-tuft-btn");
  };

  it("shows on a tufting machine and nowhere else", () => {
    expect(button(tuftDoc())?.style.display).toBe("");
    expect(button(new CADDocument({ width: 200, height: 150 }))?.style.display).toBe("none");
    const laser = new CADDocument({ width: 200, height: 150 });
    laser.machineKind = "laser";
    expect(button(laser)?.style.display).toBe("none");
  });

  it("opens the dialog, with nothing to create until a picture is picked", () => {
    button(tuftDoc())?.click();
    expect(byTestId<HTMLButtonElement>("image-tuft-create").disabled).toBe(true);
  });
});

describe("the dialog", () => {
  it("lists a yarn per colour found, and creates a layer and a Tuft fill for each", async () => {
    const doc = tuftDoc();
    const pushHistory = vi.fn();
    openImageTuftDialog({ doc, pushHistory });
    await pick();
    expect(byTestId("image-tuft-yarns").children).toHaveLength(3); // white, red, blue
    expect(byTestId("image-tuft-stats").textContent).toMatch(/^3 yarns · /);
    // The picture fits the frame: 600 wide would be 400 tall — just fits.
    expect(byTestId<HTMLInputElement>("image-tuft-width").value).toBe("600.00");

    const create = byTestId<HTMLButtonElement>("image-tuft-create");
    expect(create.disabled).toBe(false);
    create.click();
    expect(pushHistory).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".image-tuft-dialog")).toBeNull();
    expect(doc.operations.map((o) => [o.type, o.name])).toEqual([
      ["tuft-fill", "Yarn 1"],
      ["tuft-fill", "Yarn 2"],
      ["tuft-fill", "Yarn 3"],
    ]);
    // Three yarn layers and the picture's, locked.
    const added = doc.layers.slice(1);
    expect(added.map((l) => l.name)).toEqual(["Picture", "Yarn 1", "Yarn 2", "Yarn 3"]);
    expect(added[0].locked).toBe(true);
  });

  it("leaves a colour set to Don't tuft as bare cloth, and can do without the picture", async () => {
    const doc = tuftDoc();
    openImageTuftDialog({ doc });
    await pick();
    const rows = byTestId("image-tuft-yarns").querySelectorAll("select");
    rows[0].value = "skip"; // the white background
    rows[0].dispatchEvent(new Event("change"));
    const keep = dialog().querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (!keep) throw new Error("no keep-picture box");
    keep.checked = false;
    byTestId<HTMLButtonElement>("image-tuft-create").click();
    // The yarns keep the names their rows showed.
    expect(doc.operations.map((o) => o.name)).toEqual(["Yarn 2", "Yarn 3"]);
    expect(doc.layers.slice(1).map((l) => l.name)).toEqual(["Yarn 2", "Yarn 3"]);
  });

  it("asks for fewer colours and gets fewer yarns", async () => {
    openImageTuftDialog({ doc: tuftDoc() });
    await pick();
    const sel = byTestId<HTMLSelectElement>("image-tuft-colours");
    sel.value = "2";
    sel.dispatchEvent(new Event("change"));
    expect(byTestId("image-tuft-yarns").children).toHaveLength(2);
  });

  it("says so, and adds nothing, when a file isn't a picture", async () => {
    picked.value = null;
    const doc = tuftDoc();
    openImageTuftDialog({ doc });
    const input = dialog().querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("no file input");
    Object.defineProperty(input, "files", { value: [new File(["x"], "notes.txt")] });
    input.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(document.body.textContent).toContain("couldn't be read as a picture"));
    expect(byTestId<HTMLButtonElement>("image-tuft-create").disabled).toBe(true);
    expect(doc.operations).toHaveLength(0);
  });
});

describe("which colour is which yarn", () => {
  const row = (name: string, use: "own" | "skip" | number) => ({ name, color: "#123456", use });

  it("one yarn per own colour, others following theirs, skipped ones left out", () => {
    const yarns = yarnsFromRows([row("Red", "own"), row("Pink", 0), row("Bg", "skip"), row("Blue", "own")]);
    expect(yarns.map((y) => [y.name, y.groups])).toEqual([
      ["Red", [0, 1]],
      ["Blue", [3]],
    ]);
  });

  it("a colour following a skipped colour, or a circle, isn't tufted", () => {
    expect(yarnsFromRows([row("A", "skip"), row("B", 0)])).toEqual([]);
    expect(yarnsFromRows([row("A", 1), row("B", 0), row("C", "own")]).map((y) => y.name)).toEqual(["C"]);
  });
});

describe("Add Toolpath on an empty tufting drawing", () => {
  const link = (): HTMLButtonElement | null =>
    document.querySelector<HTMLButtonElement>('[data-testid="geometry-from-picture"]');

  it("offers to start from a picture, which opens Image to Tufting in its place", async () => {
    const renderOps = vi.fn();
    const doc = tuftDoc();
    openOpDialog({ doc, panel: document.body, existing: null, renderOps });
    expect(link()?.textContent).toBe("Start from a picture…");
    link()?.click();
    expect(document.querySelector(".tp-toolpath-dialog")).toBeNull();
    expect(document.querySelector(".image-tuft-dialog")).not.toBeNull();
    // The rest is the dialog's own job: it creates the fills and the panel redraws.
    await pick();
    byTestId<HTMLButtonElement>("image-tuft-create").click();
    expect(doc.operations.length).toBeGreaterThan(0);
    expect(renderOps).toHaveBeenCalledTimes(1);
  });

  it("isn't offered once the drawing has shapes, or on a mill", () => {
    const drawn = tuftDoc();
    drawn.add(new RectEntity({ x: 10, y: 10 }, { x: 50, y: 40 }));
    openOpDialog({ doc: drawn, panel: document.body, existing: null });
    expect(link()).toBeNull();
    closeAllModals();
    document.body.innerHTML = "";
    openOpDialog({ doc: new CADDocument({ width: 200, height: 150 }), panel: document.body, existing: null });
    expect(document.querySelector(".tp-toolpath-dialog")).not.toBeNull();
    expect(link()).toBeNull();
  });
});
