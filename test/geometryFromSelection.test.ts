// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from "vitest";
import { CADDocument } from "../src/model/document";
import { CircleEntity, LineEntity } from "../src/model/entities";
import { createInitialOpState, OpDialogEvents } from "../src/ui/camBar/dialog/opDialogState";
import { buildGeometrySection } from "../src/ui/camBar/dialog/sections/geometrySection";

/**
 * "+ From Selection" used to do NOTHING, silently, whenever it could not add
 * anything: nothing selected, only shapes this kind of toolpath cannot use, or
 * everything already added. Two visitors rage-clicked it 11 times between them
 * (PostHog `$rageclick`, 2026-09/10): a button that gives no sign it heard you
 * reads as broken. Every click now either adds something or says why not.
 */

beforeEach(() => {
  document.body.innerHTML = "";
});

function square(doc: CADDocument) {
  return [
    doc.add(new LineEntity({ x: 0, y: 0 }, { x: 100, y: 0 })),
    doc.add(new LineEntity({ x: 100, y: 0 }, { x: 100, y: 100 })),
    doc.add(new LineEntity({ x: 100, y: 100 }, { x: 0, y: 100 })),
    doc.add(new LineEntity({ x: 0, y: 100 }, { x: 0, y: 0 })),
  ];
}

function build(combo: "pocket" | "profile-outside" | "face", mode: "regions" | "entities") {
  const doc = new CADDocument({ width: 300, height: 200 });
  const state = createInitialOpState(null, doc, []);
  state.combo = combo;
  state.pocketBoundaryMode = mode;
  const section = buildGeometrySection(doc, state, new OpDialogEvents());
  document.body.appendChild(section.root);
  section.renderEntities();
  const click = () => {
    const btn = [...section.root.querySelectorAll("button")].find(
      (b) => b.textContent === "+ From Selection",
    ) as HTMLButtonElement;
    expect(btn).toBeDefined();
    btn.click();
  };
  return { doc, state, section, click };
}

const toasts = () => [...document.querySelectorAll(".toast")].map((el) => el.textContent);
const dismissToasts = () => {
  for (const el of document.querySelectorAll(".toast")) el.remove();
};

describe("+ From Selection, regions mode (pocket)", () => {
  test("nothing selected: says so, adds nothing", () => {
    const { doc, state, click } = build("pocket", "regions");
    square(doc);
    click();
    expect(state.regionSeeds.length).toBe(0);
    expect(toasts()).toEqual([
      "Nothing is selected. Select shapes on the canvas, then click this.",
    ]);
  });

  test("only an open line selected: says no selected shape fits", () => {
    const { doc, state, click } = build("pocket", "regions");
    square(doc);
    const open = doc.add(new LineEntity({ x: 200, y: 0 }, { x: 250, y: 50 }));
    open.selected = true;
    click();
    expect(state.regionSeeds.length).toBe(0);
    expect(toasts()).toEqual([
      "None of the selected shapes can be used for this kind of toolpath.",
    ]);
  });

  test("a closed shape selected: adds it and stays quiet", () => {
    const { doc, state, click } = build("pocket", "regions");
    for (const e of square(doc)) e.selected = true;
    click();
    expect(state.regionSeeds.length).toBe(1);
    expect(toasts()).toEqual([]);
  });

  test("clicking again with the same selection: says it is already there, adds no second seed", () => {
    const { doc, state, click } = build("pocket", "regions");
    for (const e of square(doc)) e.selected = true;
    click();
    dismissToasts();
    click();
    expect(state.regionSeeds.length).toBe(1);
    expect(toasts()).toEqual(["Everything selected is already in this toolpath."]);
  });
});

describe("+ From Selection, entities mode", () => {
  test("nothing selected: says so", () => {
    const { doc, click } = build("profile-outside", "entities");
    doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    click();
    expect(toasts()).toEqual([
      "Nothing is selected. Select shapes on the canvas, then click this.",
    ]);
  });

  test("a usable shape selected: adds it and stays quiet", () => {
    const { doc, state, click } = build("profile-outside", "entities");
    const c = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    c.selected = true;
    click();
    expect(state.entityIds.has(c.id)).toBe(true);
    expect(toasts()).toEqual([]);
  });

  test("the same selection again: says it is already there", () => {
    const { doc, state, click } = build("profile-outside", "entities");
    const c = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    c.selected = true;
    click();
    dismissToasts();
    click();
    expect(state.entityIds.size).toBe(1);
    expect(toasts()).toEqual(["Everything selected is already in this toolpath."]);
  });

  test("a toolpath that takes no picked shapes (facing): says no selected shape fits", () => {
    const { doc, state, click } = build("face", "entities");
    const c = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    c.selected = true;
    click();
    expect(state.entityIds.size).toBe(0);
    expect(toasts()).toEqual([
      "None of the selected shapes can be used for this kind of toolpath.",
    ]);
  });
});
