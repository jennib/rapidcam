// @vitest-environment happy-dom
import { beforeEach, describe, expect, test, vi } from "vitest";
import { CADDocument } from "../src/model/document";
import { LineEntity } from "../src/model/entities";
import { PropertiesBar } from "../src/ui/propertiesBar";

/**
 * The group "Name" field in the Properties bar.
 *
 * This field used to write `group.name` and stop there — no `emitChange()`, so
 * the design tree (which rebuilds on `doc.onChange`) kept showing the old name
 * until the user renamed the group again from the tree. The commit must also
 * push history (like the tree's own rename) so the rename is undoable.
 */

function mount(doc: CADDocument): { host: HTMLElement; pushHistory: ReturnType<typeof vi.fn> } {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const pushHistory = vi.fn();
  new PropertiesBar(
    host,
    doc,
    pushHistory,
    () => {},
    () => {},
    () => true,
  );
  return { host, pushHistory };
}

function row(host: HTMLElement, label: string): HTMLElement {
  for (const r of host.querySelectorAll<HTMLElement>(".props-row")) {
    if (r.querySelector("span")?.textContent === label) return r;
  }
  throw new Error(`no property row labelled "${label}"`);
}

function nameInput(host: HTMLElement): HTMLInputElement {
  return row(host, "Name").querySelector("input") as HTMLInputElement;
}

let doc: CADDocument;
let a: LineEntity;
let b: LineEntity;

beforeEach(() => {
  document.body.replaceChildren();
  doc = new CADDocument({ width: 300, height: 200 }, "mm");
  a = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 }));
  b = doc.add(new LineEntity({ x: 0, y: 10 }, { x: 10, y: 10 }));
  a.selected = true;
  b.selected = true;
  doc.groups.push({ id: "grp-1", name: "", entityIds: [a.id, b.id] });
});

describe("the group Name field", () => {
  test("committing a name updates the model, notifies listeners, and is undoable", () => {
    const { host, pushHistory } = mount(doc);
    let emitted = 0;
    doc.onChange(() => {
      emitted++;
    });

    const inp = nameInput(host);
    inp.value = "Widget";
    inp.dispatchEvent(new Event("change"));

    expect(doc.groups[0].name).toBe("Widget");
    expect(pushHistory).toHaveBeenCalledTimes(1);
    expect(emitted).toBe(1);
  });

  test("committing an unchanged name is a no-op", () => {
    doc.groups[0].name = "Widget";
    const { host, pushHistory } = mount(doc);
    let emitted = 0;
    doc.onChange(() => {
      emitted++;
    });

    const inp = nameInput(host);
    expect(inp.value).toBe("Widget");
    inp.dispatchEvent(new Event("change"));

    expect(doc.groups[0].name).toBe("Widget");
    expect(pushHistory).not.toHaveBeenCalled();
    expect(emitted).toBe(0);
  });

  test("clearing the name resets the group to unnamed", () => {
    doc.groups[0].name = "Widget";
    const { host, pushHistory } = mount(doc);

    const inp = nameInput(host);
    inp.value = "";
    inp.dispatchEvent(new Event("change"));

    expect(doc.groups[0].name).toBe("");
    expect(pushHistory).toHaveBeenCalledTimes(1);
  });
});
