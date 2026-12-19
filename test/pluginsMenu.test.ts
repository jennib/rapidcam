// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { type PluginsMenuEntry, PluginsMenu } from "../src/ui/pluginsMenu";

/** The Plugins menu lists what each installed plugin adds, then the doors to the Plugins dialog. */

const STAR: PluginsMenuEntry = {
  id: "acme.star",
  name: "Acme Stars",
  parts: [{ id: "plugin:acme.star/star", name: "Star Plate", description: "A star-shaped plate" }],
  posts: [],
};
const MACH3: PluginsMenuEntry = {
  id: "rapidcam.mach3",
  name: "Mach3 post",
  parts: [],
  posts: [{ name: "Mach3 / UCCNC" }],
};

function setUp(plugins: PluginsMenuEntry[]) {
  const calls: string[] = [];
  const host = document.createElement("div");
  document.body.appendChild(host);
  new PluginsMenu(host, {
    plugins: () => plugins,
    onInsertGenerator: (id) => calls.push(`insert:${id}`),
    onOpenMachineSettings: () => calls.push("machineSettings"),
    onOpenDialog: (how) => calls.push(`dialog:${how.tab}${how.pickFile ? "+file" : ""}`),
  });
  const btn = host.querySelector("button") as HTMLButtonElement;
  const open = (): HTMLElement => {
    btn.click();
    return document.querySelector(".tp-plugins-menu") as HTMLElement;
  };
  const rows = (menu: HTMLElement) =>
    [...menu.querySelectorAll<HTMLElement>(".fmenu-item")].map((r) => r.querySelector("span")?.textContent);
  const click = (menu: HTMLElement, label: string) => {
    const row = [...menu.querySelectorAll<HTMLElement>(".fmenu-item")].find(
      (r) => r.querySelector("span")?.textContent === label,
    );
    if (!row) throw new Error(`no row "${label}"`);
    row.click();
  };
  return { btn, calls, open, rows, click };
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("Plugins menu", () => {
  it("is a top-level menu button named Plugins", () => {
    expect(setUp([]).btn.textContent).toBe("Plugins");
  });

  it("with nothing installed, says so and still offers manage, browse and install", () => {
    const m = setUp([]);
    const menu = m.open();
    expect(menu.querySelector(".fmenu-section-label")?.textContent).toBe("No plugins installed.");
    expect(m.rows(menu)).toEqual(["Manage plugins…", "Browse plugins…", "Install from file…"]);
  });

  it("lists each plugin's parts and controllers under its name", () => {
    const m = setUp([STAR, MACH3]);
    const menu = m.open();
    const labels = [...menu.querySelectorAll(".fmenu-section-label")].map((h) => h.textContent);
    expect(labels).toEqual(["Acme Stars", "Mach3 post"]);
    expect(m.rows(menu)).toEqual([
      "Star Plate…",
      "Mach3 / UCCNC (controller)…",
      "Manage plugins…",
      "Browse plugins…",
      "Install from file…",
    ]);
  });

  it("re-reads the installed list each time it opens", () => {
    const list: PluginsMenuEntry[] = [];
    const m = setUp(list);
    m.btn.click(); // open
    m.btn.click(); // close
    list.push(STAR);
    expect(m.rows(m.open())).toContain("Star Plate…");
  });

  it("routes each row to its action and closes", () => {
    const m = setUp([STAR, MACH3]);
    for (const label of [
      "Star Plate…",
      "Mach3 / UCCNC (controller)…",
      "Manage plugins…",
      "Browse plugins…",
      "Install from file…",
    ]) {
      const menu = m.open();
      m.click(menu, label);
      expect(menu.style.display).toBe("none");
    }
    expect(m.calls).toEqual([
      "insert:plugin:acme.star/star",
      "machineSettings",
      "dialog:installed",
      "dialog:browse",
      "dialog:installed+file",
    ]);
  });
});
