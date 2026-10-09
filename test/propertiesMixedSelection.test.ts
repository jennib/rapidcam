// @vitest-environment happy-dom
/**
 * What the Properties panel says about a selection that involves groups.
 *
 * It used to take the group of the FIRST selected entity and describe that, whatever else was
 * selected: pick one member of group Alpha plus all of group Members and the panel read
 * "Group · 2 entities — Alpha" with Select All and Ungroup, though four entities in two groups
 * were selected. Ungroup then dissolved Alpha only, and Select All dropped the rest of the
 * selection. Multi-select in the design tree makes such selections easy to build.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setLocaleSetting } from "../src/i18n";
import { CADDocument } from "../src/model/document";
import { CircleEntity } from "../src/model/entities";
import { PropertiesBar } from "../src/ui/propertiesBar";

/** Alpha = c0 c1; Members = c2 c3 c4; c5 is loose. */
function fixture() {
  const doc = new CADDocument({ width: 220, height: 200 });
  const c = [0, 1, 2, 3, 4, 5].map(
    (i) => doc.add(new CircleEntity({ x: 20 + i * 30, y: 50 }, 5)) as CircleEntity,
  );
  doc.groups.push({ id: "alpha", name: "Alpha", entityIds: [c[0].id, c[1].id] });
  doc.groups.push({ id: "members", name: "Members", entityIds: [c[2].id, c[3].id, c[4].id] });
  return { doc, c };
}

function mount(doc: CADDocument): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  new PropertiesBar(
    host,
    doc,
    () => {},
    () => {},
    () => {},
    () => true,
  );
  doc.emitChange();
  return host;
}

const buttons = (host: HTMLElement): string[] =>
  [...host.querySelectorAll("button")].map((b) => b.textContent?.trim() ?? "");
const titles = (host: HTMLElement): string[] =>
  [...host.querySelectorAll(".props-section-title")].map((t) => (t.textContent ?? "").trim());
const text = (host: HTMLElement): string => host.textContent ?? "";
/** A group's name is shown in a text field, so it is in an input's VALUE, never in textContent. */
const fieldValues = (host: HTMLElement): string[] =>
  [...host.querySelectorAll("input")].map((i) => i.value);

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
  setLocaleSetting("en");
});
afterEach(() => setLocaleSetting("en"));

describe("a selection inside ONE group keeps the group's controls", () => {
  it("part of it: the group, with Select All and Ungroup (the control)", () => {
    const { doc, c } = fixture();
    c[2].selected = true;
    c[3].selected = true;
    const host = mount(doc);

    expect(titles(host).some((t) => /Group · 3 entities/i.test(t))).toBe(true);
    expect(buttons(host)).toContain("Select All");
    expect(buttons(host)).toContain("Ungroup");
    expect(fieldValues(host)).toContain("Members"); // the group's name field
  });

  it("all of it: Ungroup, and no Select All, and Ungroup dissolves just that group", () => {
    const { doc, c } = fixture();
    for (const e of [c[2], c[3], c[4]]) e.selected = true;
    const host = mount(doc);

    expect(buttons(host)).toContain("Ungroup");
    expect(buttons(host)).not.toContain("Select All");

    (
      [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Ungroup") as HTMLElement
    ).click();
    expect(doc.groups.map((g) => g.id)).toEqual(["alpha"]); // Alpha is untouched
  });
});

describe("a selection that is not inside one group", () => {
  it("across two groups: says so, and offers neither Ungroup nor Select All", () => {
    const { doc, c } = fixture();
    for (const e of [c[1], c[2], c[3], c[4]]) e.selected = true; // one from Alpha + all of Members
    const host = mount(doc);

    expect(titles(host)).toContain("Selection · 4 entities");
    expect(text(host)).toContain("The selection reaches into 2 groups.");
    expect(buttons(host)).not.toContain("Ungroup");
    expect(buttons(host)).not.toContain("Select All");
    expect(titles(host).some((t) => /^Group ·/i.test(t))).toBe(false);
    // It must not name one group as if it were the selection. (The name would be in a field.)
    expect(fieldValues(host)).not.toContain("Alpha");
    expect(fieldValues(host)).not.toContain("Members");
  });

  it("a group plus a loose shape: same, in the singular", () => {
    const { doc, c } = fixture();
    for (const e of [c[2], c[3], c[4], c[5]]) e.selected = true; // all of Members + the loose one
    const host = mount(doc);

    expect(titles(host)).toContain("Selection · 4 entities");
    expect(text(host)).toContain("The selection includes 1 group and other shapes.");
    expect(buttons(host)).not.toContain("Ungroup");
    expect(buttons(host)).not.toContain("Select All");
  });

  it("the Construction row joins that summary instead of opening a rival section", () => {
    const { doc, c } = fixture();
    for (const e of [c[1], c[2]]) e.selected = true;
    const host = mount(doc);

    const all = titles(host).map((t) => t.toLowerCase());
    expect(new Set(all).size, `duplicate section titles: ${all.join(", ")}`).toBe(all.length);
    const summary = [...host.querySelectorAll(".props-section")].find((s) =>
      /Selection · 2 entities/i.test(s.querySelector(".props-section-title")?.textContent ?? ""),
    );
    expect(summary, "no selection summary section").toBeTruthy();
    expect((summary as Element).textContent).toContain("Construction");
  });

  it("loose shapes alone still offer Make Block (the control)", () => {
    const { doc, c } = fixture();
    c[5].selected = true;
    const extra = doc.add(new CircleEntity({ x: 5, y: 150 }, 4));
    extra.selected = true;
    const host = mount(doc);

    expect(buttons(host)).toContain("Make Block");
    expect(text(host)).not.toContain("The selection");
  });

  it("is said in the operator's language", () => {
    const { doc, c } = fixture();
    for (const e of [c[1], c[2]]) e.selected = true;

    setLocaleSetting("fr");
    expect(text(mount(doc))).toContain("La sélection touche 2 groupes.");

    document.body.innerHTML = "";
    setLocaleSetting("es");
    expect(text(mount(doc))).toContain("La selección incluye 2 grupos.");

    document.body.innerHTML = "";
    setLocaleSetting("zh-CN");
    expect(text(mount(doc))).toContain("所选内容涉及 2 个组");
  });
});
