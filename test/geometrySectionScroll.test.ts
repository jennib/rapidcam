// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import { CADDocument } from "../src/model/document";
import { CircleEntity, LineEntity } from "../src/model/entities";
import { buildGeometrySection } from "../src/ui/camBar/dialog/sections/geometrySection";
import { createInitialOpState, OpDialogEvents } from "../src/ui/camBar/dialog/opDialogState";

describe("geometrySection scroll preservation", () => {
  test("preserves list and dialog body scrollTop when re-rendering entities", () => {
    const doc = new CADDocument({ width: 300, height: 200 });
    for (let i = 0; i < 20; i++) {
      doc.add(new CircleEntity({ x: i * 10, y: 0 }, 5));
    }

    const state = createInitialOpState(null, doc, []);
    const events = new OpDialogEvents();

    const dialogBody = document.createElement("div");
    dialogBody.className = "tp-dialog-body";
    document.body.appendChild(dialogBody);

    const geoSection = buildGeometrySection(doc, state, events);
    dialogBody.appendChild(geoSection.root);

    geoSection.renderEntities();

    const list = geoSection.root.querySelector<HTMLElement>(".tp-entity-list");
    expect(list).not.toBeNull();

    // Simulate user scrolling both the list and the dialog body
    list!.scrollTop = 85;
    dialogBody.scrollTop = 120;

    // Toggle an entity in the list
    const cb = list!.querySelector<HTMLInputElement>("input[type='checkbox']");
    expect(cb).not.toBeNull();
    cb!.checked = true;
    cb!.dispatchEvent(new Event("change"));

    // Verify after change re-render that scroll position was preserved
    const updatedList = geoSection.root.querySelector<HTMLElement>(".tp-entity-list");
    expect(updatedList).not.toBeNull();
    expect(updatedList!.scrollTop).toBe(85);
    expect(dialogBody.scrollTop).toBe(120);

    // Toggle layer button
    const toggleBtn = geoSection.root.querySelector<HTMLButtonElement>("button.btn");
    expect(toggleBtn).not.toBeNull();
    toggleBtn!.click();

    const listAfterLayerToggle = geoSection.root.querySelector<HTMLElement>(".tp-entity-list");
    expect(listAfterLayerToggle!.scrollTop).toBe(85);
    expect(dialogBody.scrollTop).toBe(120);

    geoSection.cleanup();
    dialogBody.remove();
  });

  test("preserves list and dialog body scrollTop in pocket region list", () => {
    const doc = new CADDocument({ width: 300, height: 200 });
    // Add a square
    doc.add(new LineEntity({ x: 0, y: 0 }, { x: 100, y: 0 }));
    doc.add(new LineEntity({ x: 100, y: 0 }, { x: 100, y: 100 }));
    doc.add(new LineEntity({ x: 100, y: 100 }, { x: 0, y: 100 }));
    doc.add(new LineEntity({ x: 0, y: 100 }, { x: 0, y: 0 }));

    const state = createInitialOpState(null, doc, []);
    state.combo = "pocket";
    state.regionSeeds = [
      { x: 50, y: 50 },
      { x: 20, y: 20 },
    ];
    const events = new OpDialogEvents();

    const dialogBody = document.createElement("div");
    dialogBody.className = "tp-dialog-body";
    document.body.appendChild(dialogBody);

    const geoSection = buildGeometrySection(doc, state, events);
    dialogBody.appendChild(geoSection.root);

    geoSection.renderEntities();

    const entityList = geoSection.root.querySelector<HTMLElement>(
      ".tp-entity-empty, .tp-entity-row",
    )?.parentElement;
    expect(entityList).not.toBeNull();

    entityList!.scrollTop = 42;
    dialogBody.scrollTop = 90;

    const rmBtn = geoSection.root.querySelector<HTMLButtonElement>("button.btn");
    expect(rmBtn).not.toBeNull();
    rmBtn!.click();

    expect(entityList!.scrollTop).toBe(42);
    expect(dialogBody.scrollTop).toBe(90);

    geoSection.cleanup();
    dialogBody.remove();
  });
});

describe("geometrySection picked-list collapse", () => {
  function buildWith(count: number) {
    const doc = new CADDocument({ width: 300, height: 200 });
    const ents = Array.from({ length: count }, (_, i) => doc.add(new CircleEntity({ x: i * 10, y: 0 }, 5)));
    const state = createInitialOpState(null, doc, ents);
    const events = new OpDialogEvents();
    const dialogBody = document.createElement("div");
    dialogBody.className = "tp-dialog-body";
    document.body.appendChild(dialogBody);
    const geoSection = buildGeometrySection(doc, state, events);
    dialogBody.appendChild(geoSection.root);
    geoSection.renderEntities();
    return { doc, state, geoSection, dialogBody };
  }

  const toggleBtn = (geoSection: { root: HTMLElement }) =>
    geoSection.root.querySelector<HTMLButtonElement>('[data-testid="toggle-picked-list"]');
  const rowsList = (geoSection: { root: HTMLElement }) =>
    geoSection.root.querySelector<HTMLElement>(".tp-picked-rows");
  const shown = (el: HTMLElement | null) => !!el && el.style.display !== "none";

  test("a short picked list has no toggle and shows every row", () => {
    // At the threshold's own boundary, not comfortably under it — the off-by-
    // one that matters is whether ">" or ">=" was meant, and only a test
    // sitting exactly on the line would ever catch picking the wrong one.
    const { geoSection } = buildWith(6);
    expect(toggleBtn(geoSection)).toBeNull();
    expect(rowsList(geoSection)?.querySelectorAll(".tp-picked-row").length).toBe(6);
    expect(shown(rowsList(geoSection))).toBe(true);

    geoSection.cleanup();
  });

  test("a long picked list starts collapsed, behind a toggle naming the count", () => {
    const { geoSection } = buildWith(20);
    const btn = toggleBtn(geoSection);
    expect(btn).not.toBeNull();
    expect(btn!.textContent).toContain("20");
    expect(shown(rowsList(geoSection))).toBe(false);

    btn!.click();
    expect(shown(rowsList(geoSection))).toBe(true);
    expect(btn!.textContent).toContain("Hide");

    geoSection.cleanup();
  });

  test("an expanded long list stays expanded across a re-render", () => {
    // Same reasoning as showAllGeometry's own persistence: removing a shape
    // from a 20-item list re-renders this whole section, and folding the list
    // shut under the cursor that is still using it would be its own bug.
    const { geoSection } = buildWith(20);
    toggleBtn(geoSection)!.click();
    expect(shown(rowsList(geoSection))).toBe(true);

    const rmBtn = rowsList(geoSection)!.querySelector<HTMLButtonElement>("button.btn");
    rmBtn!.click();

    expect(shown(rowsList(geoSection))).toBe(true);
    expect(rowsList(geoSection)?.querySelectorAll(".tp-picked-row").length).toBe(19);

    geoSection.cleanup();
  });

  test("removing shapes back down to a short list drops the toggle entirely", () => {
    const { geoSection, state } = buildWith(7); // one over the threshold
    expect(toggleBtn(geoSection)).not.toBeNull();

    const rmBtn = rowsList(geoSection)!.querySelector<HTMLButtonElement>("button.btn");
    rmBtn!.click(); // down to 6 — at the threshold, not over it

    expect(toggleBtn(geoSection)).toBeNull();
    expect(shown(rowsList(geoSection))).toBe(true);
    expect(state.entityIds.size).toBe(6);

    geoSection.cleanup();
  });
});
