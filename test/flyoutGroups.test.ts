import { describe, expect, it } from "vitest";
import { FLYOUT_GROUPS, TOOLS } from "../src/tools/shortcuts";

/**
 * The flyout table is hand-written, so three things can drift without any test
 * noticing: a member that is not a tool, a tool listed in two groups, and a
 * group that spans two registry groups. The last one would move a palette
 * divider the wrong way. The default (first member) is also pinned: it is the
 * button a newcomer sees, and the one the end-to-end specs click.
 */
describe("flyout groups", () => {
  const registryOrder = Object.keys(TOOLS);

  it("every member is a registered tool", () => {
    for (const group of FLYOUT_GROUPS) {
      for (const id of group) {
        expect(TOOLS[id], `"${id}" is not in the tool table`).toBeDefined();
      }
    }
  });

  it("no tool is in two groups", () => {
    const seen = new Set<string>();
    for (const group of FLYOUT_GROUPS) {
      for (const id of group) {
        expect(seen.has(id), `"${id}" is in two flyouts`).toBe(false);
        seen.add(id);
      }
    }
  });

  it("every group has at least two members, all from one registry group", () => {
    for (const group of FLYOUT_GROUPS) {
      expect(group.length, `${group.join(", ")} is a flyout of one`).toBeGreaterThan(1);
      const bands = new Set(group.map((id) => TOOLS[id].group));
      expect(bands.size, `${group.join(", ")} spans two groups`).toBe(1);
    }
  });

  it("the first member is the one the group registers first", () => {
    for (const group of FLYOUT_GROUPS) {
      const earliest = [...group].sort(
        (a, b) => registryOrder.indexOf(a) - registryOrder.indexOf(b),
      )[0];
      expect(group[0], `${group.join(", ")} defaults to the wrong tool`).toBe(earliest);
    }
  });

  it("the tests' default buttons are the defaults here", () => {
    // Line, Rectangle, Circle, Dimension, Fillet and Mirror are clicked by
    // position in the e2e specs; a flyout must not hide them behind another.
    const defaults = FLYOUT_GROUPS.map((g) => g[0]);
    for (const id of ["line", "rect", "circle", "dimension", "fillet", "mirror"]) {
      expect(defaults, `${id} is not a default`).toContain(id);
    }
  });
});
