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
