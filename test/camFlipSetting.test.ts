// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { defaultFlipSettings } from "../src/cam/flip";
import type { CAMOperation } from "../src/cam/types";
import { mountCamBar } from "./support/camBar";

/**
 * A setting shows its value.
 *
 * "Two-sided (flip)…" was a button that read identically whether the job was
 * two-sided or not. Opening the Flip Spacer Block example — a document whose
 * entire point is the flip, with two operations badged for the bottom face and
 * a Side A / Side B toggle in the 3-D preview — the one control named after the
 * feature said nothing about it being on.
 *
 * It was also in the wrong half of the panel. Tiling and two-sided sat side by
 * side below Generate and Send as two identical buttons, but they are not the
 * same kind of thing: tiling writes one file per tile and changes nothing,
 * while two-sided is stored on the document, tags operations with a face, and
 * decides what Generate G-code produces. One is an export, the other is setup.
 */

function mount(doc: CADDocument): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  mountCamBar(
    host,
    doc,
    () => {},
    () => {},
    () => {},
  );
  return host;
}

function millDoc(): CADDocument {
  const doc = new CADDocument({ width: 200, height: 120 });
  doc.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 60 }, "R1"));
  return doc;
}

const row = (host: HTMLElement) => host.querySelector<HTMLElement>(".cam-setting-row");

/** Enough of an operation for the panel to render a card for it. */
function op(over: Partial<CAMOperation> & { id: string }): CAMOperation {
  return {
    name: over.id,
    type: "profile",
    entityIds: ["R1"],
    toolNumber: 1,
    toolType: "end-mill",
    diameter: 6,
    depth: -3,
    stepdown: 1,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 12000,
    safeZ: 5,
    ...over,
  } as CAMOperation;
}

describe("the two-sided setting", () => {
  it("reads Off, and does not claim to be on, when the document has no flip", () => {
    const el = row(mount(millDoc()));
    expect(el).toBeTruthy();
    expect(el?.textContent).toContain("Off");
    expect(el?.classList.contains("cam-setting-on")).toBe(false);
    expect(el?.querySelector("button")?.textContent).toBe("Set up…");
  });

  it("says it is on, and how the stock is registered, when the document has a flip", () => {
    const doc = millDoc();
    doc.flip = defaultFlipSettings(doc);
    const el = row(mount(doc));
    expect(el?.classList.contains("cam-setting-on")).toBe(true);
    expect(el?.textContent).toContain("On");
    // The registration method is the fact that decides whether the flipped part
    // lines up, so it is the one shown rather than hidden behind the dialog.
    expect(el?.textContent).toMatch(/pins/);
    expect(el?.querySelector("button")?.textContent).toBe("Edit…");
  });

  it("says when two-sided is on but nothing is assigned to the second face", () => {
    const doc = millDoc();
    doc.flip = defaultFlipSettings(doc);
    doc.operations.push(op({ id: "op1", name: "Top" }));
    const el = row(mount(doc));
    // The half-finished setup: on, with every operation still on the top face,
    // which silently produces one program instead of two.
    expect(el?.title).toMatch(/No toolpath is assigned to the bottom face/i);
  });

  it("counts the operations that cut the bottom face", () => {
    const doc = millDoc();
    doc.flip = defaultFlipSettings(doc);
    doc.operations.push(
      op({ id: "a", name: "Top" }),
      op({ id: "b", name: "Under", type: "pocket", face: "bottom" }),
    );
    const el = row(mount(doc));
    expect(el?.title).toMatch(/1 toolpath cuts the bottom face/);

    // And the verb agrees at two, which the first version of this message did
    // not: it pluralised the noun and left "cut" alone.
    doc.operations.push(op({ id: "c", name: "Under 2", type: "pocket", face: "bottom" }));
    expect(row(mount(doc))?.title).toMatch(/2 toolpaths cut the bottom face/);
  });

  /**
   * Two-sided is reachable before there are any toolpaths, because that is the
   * order the work happens in: an operation cannot be assigned to the bottom
   * face until the job is two-sided. It used to be disabled alongside Generate
   * and Send with "Add at least one toolpath first" — a precondition
   * `openFlipWorkflow` does not have and never had. Tiling genuinely does
   * refuse an empty list, so it stays gated.
   */
  it("can be set up before any toolpath exists, while tiling cannot", () => {
    const host = mount(millDoc());
    const edit = row(host)?.querySelector("button");
    expect(edit?.disabled, "two-sided needs no toolpath to set up").toBe(false);

    const tiles = [...host.querySelectorAll<HTMLButtonElement>("button.cam-add-btn")].find((b) =>
      /tiles/i.test(b.textContent ?? ""),
    );
    expect(tiles?.disabled, "tiling has nothing to tile yet").toBe(true);
  });

  /**
   * Classification, not decoration: the setting belongs with the setup above
   * the separator and tiling belongs with the exports below it. Asserting the
   * DOM order is what stops them drifting back into one undifferentiated stack
   * of buttons.
   */
  it("sits with the setup, above the export separator", () => {
    const host = mount(millDoc());
    const kids = [...(host.querySelector(".cam-content")?.children ?? [])];
    const sep = kids.findIndex((e) => e.classList.contains("cam-sep"));
    const setting = kids.findIndex((e) => e.classList.contains("cam-setting-row"));
    const tiles = kids.findIndex((e) => /tiles/i.test(e.textContent ?? ""));
    expect(sep, "no export separator found").toBeGreaterThan(-1);
    expect(setting, "the two-sided row is not a direct child of the panel").toBeGreaterThan(-1);
    expect(setting, "two-sided is setup — it belongs above the separator").toBeLessThan(sep);
    expect(tiles, "tiling is an export — it belongs below the separator").toBeGreaterThan(sep);
  });
});
