// @vitest-environment happy-dom
/**
 * The Insert menu lists the built-in parts under headings. Every one of them has
 * to be there, once: a part that is under no heading must not drop out.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { GENERATORS } from "../src/generators/index";
import { en } from "../src/i18n/locales/en";
import { INSERT_HEADINGS, InsertMenu } from "../src/ui/insertMenu";

afterEach(() => {
  document.body.innerHTML = "";
});

function open(generators: { id: string; name: string; description: string }[]) {
  const onInsertGenerator = vi.fn();
  const host = document.createElement("div");
  document.body.appendChild(host);
  new InsertMenu(host, { generators, onInsertGenerator });
  host.querySelector("button")!.click();
  const rows = [...document.querySelectorAll<HTMLElement>(".fmenu-dropdown > *")];
  const label = (r: HTMLElement) => (r.querySelector("span") ?? r).textContent!;
  return { rows, labels: rows.map(label), onInsertGenerator };
}

describe("the Insert menu's headings", () => {
  it("every built-in part is under exactly one", () => {
    const listed = INSERT_HEADINGS.flatMap((h) => [...h.ids]) as string[];
    expect([...listed].sort()).toEqual(Object.keys(GENERATORS).sort());
  });

  it("each heading stands above its own parts, and a click inserts the one it says", () => {
    const { rows, labels, onInsertGenerator } = open(Object.values(GENERATORS));
    const want = INSERT_HEADINGS.flatMap((h) => [
      en.menu[h.heading],
      ...h.ids.map((id) => `${GENERATORS[id].name}…`),
    ]);
    expect(labels).toEqual(want);
    rows[labels.indexOf("Cross-Lap Boards…")].click();
    expect(onInsertGenerator).toHaveBeenCalledWith("cross-lap");
  });

  it("a part under no heading is listed after the rest, and an empty heading is not shown", () => {
    const { labels } = open([
      { id: "new-one", name: "New One", description: "Not placed yet." },
      { id: "clamp", name: "Clamp", description: "…" },
    ]);
    expect(labels).toEqual([en.menu.insertWorkshop, "Clamp…", "", "New One…"]);
  });
});
