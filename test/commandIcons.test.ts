// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import { CONTEXT_MENU_LAYOUT, EDIT_COMMANDS, EDIT_MENU_LAYOUT, SEP } from "../src/shell/commands";
import { COMMAND_ICONS, menuIconCell } from "../src/ui/commandIcons";
import { ContextMenu } from "../src/ui/contextMenu";

/**
 * Menu-row icons are keyed by command id, a plain string. A renamed command
 * would leave its icon keyed to nothing and its row silently bare — so the keys
 * are checked against the command table, not trusted.
 */
describe("COMMAND_ICONS", () => {
  const ids = new Set(EDIT_COMMANDS.map((c) => c.id));

  test("every key names a real command", () => {
    const orphans = Object.keys(COMMAND_ICONS).filter((k) => !ids.has(k));
    expect(orphans).toEqual([]);
  });

  test("every keyed command is on a menu, so the icon is seen somewhere", () => {
    const onMenu = new Set([...EDIT_MENU_LAYOUT, ...CONTEXT_MENU_LAYOUT].filter((e) => e !== SEP));
    const unseen = Object.keys(COMMAND_ICONS).filter((k) => !onMenu.has(k));
    expect(unseen).toEqual([]);
  });

  test("the rows whose word is the hard part all have one", () => {
    for (const id of [
      "boolean-union",
      "boolean-subtract",
      "boolean-intersect",
      "linear-pattern",
      "circular-pattern",
      "hex-pattern",
    ]) {
      expect(COMMAND_ICONS[id], id).toMatch(/^<svg /);
    }
  });

  test("the three booleans are three different pictures", () => {
    const b = ["boolean-union", "boolean-subtract", "boolean-intersect"].map((k) => COMMAND_ICONS[k]);
    expect(new Set(b).size).toBe(3);
  });
});

describe("the icon gutter", () => {
  test("a row with no icon still gets the cell, so labels align", () => {
    const bare = menuIconCell("remove-from-block");
    expect(bare.className).toBe("fmenu-icon");
    expect(bare.childElementCount).toBe(0);
    // Control: the same call for a keyed command does draw.
    expect(menuIconCell("boolean-union").querySelector("svg")).not.toBeNull();
  });

  test("a context menu with command rows gets a gutter on EVERY row; a layer-name list gets none", () => {
    document.body.innerHTML = "";
    const menu = new ContextMenu();
    menu.show(10, 10, [
      { label: "Union", commandId: "boolean-union" },
      { label: "Remove from Block", commandId: "remove-from-block" },
      "sep",
      { label: "Fit View" },
    ]);
    const rows = [...document.querySelectorAll(".ctxmenu .fmenu-item")];
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.querySelector(".fmenu-icon"))).toBe(true);
    expect(rows[0].querySelector(".fmenu-icon svg")).not.toBeNull();
    expect(rows[1].querySelector(".fmenu-icon svg")).toBeNull();

    menu.close();
    menu.show(10, 10, [{ label: "Part", colorDot: "#fff" }, { label: "Centreline" }]);
    expect(document.querySelectorAll(".ctxmenu .fmenu-icon")).toHaveLength(0);
  });
});
