// @vitest-environment happy-dom
/**
 * What the help guide says about which tool a toolpath gets, held to the code.
 *
 * Every behaviour the section describes is driven in toolsFromLibrary.test.ts;
 * this file holds the part those tests cannot: that the names the help tells
 * you to look for are the names on screen, and that "out of the box" names the
 * tool a fresh library really starts a toolpath on.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { loadLibrary } from "../src/cam/toolLibrary";
import { firstToolOfType } from "../src/cam/toolPick";
import { HELP_TOPICS } from "../src/docs/helpContent";
import { en } from "../src/i18n/locales/en";
import { labelFor, OP_TYPE_BY_COMBO } from "../src/ui/camBar/opTypeInfo";

const section = HELP_TOPICS.flatMap((t) => t.sections).find((s) => s.heading === "Which tool a toolpath gets");
const text = section ? [section.body, ...(section.tips ?? [])].join(" ") : "";

beforeEach(() => localStorage.clear());

describe("the help's 'Which tool a toolpath gets' section", () => {
  test("exists, in the Tool Library topic", () => {
    expect(section).toBeDefined();
    const topic = HELP_TOPICS.find((t) => t.sections.includes(section!));
    expect(topic?.category).toBe("Tool Library & Speeds");
  });

  test("names the controls as they are labelled", () => {
    expect(text).toContain(`${en.menu.insert} menu`);
    expect(text).toContain(`${en.generator.createToolpaths} ticked`);
    expect(text).toContain(en.cam.suggestToolpaths);
    expect(text).toContain(en.toolpath.loadFromLibrary);
    // A type by its name on screen, without the bracketed description after it:
    // "V-Carve (text/shape)" is read as V-Carve.
    for (const combo of ["vcarve", "chamfer"] as const) {
      const name = labelFor(OP_TYPE_BY_COMBO[combo], "mill").split(" (")[0];
      expect(name.length, combo).toBeGreaterThan(3);
      expect(text, combo).toContain(name);
    }
  });

  test("'out of the box' is the tool a fresh library starts a toolpath on, in each unit", () => {
    const mm = firstToolOfType(loadLibrary(), "end-mill", "mm")!;
    const inch = firstToolOfType(loadLibrary(), "end-mill", "in")!;
    expect(mm.unit).toBe("mm");
    expect(inch.unit).toBe("in");
    expect(text).toContain(
      `Out of the box that is the ${mm.name}, T${mm.number}, when you draw in millimetres, and the ${inch.name}, T${inch.number}, in inches.`,
    );
  });

  test("the tools the unit example names are in a fresh library, as named", () => {
    const names = loadLibrary().map((t) => t.name);
    for (const n of ['1/4" End Mill', "6mm End Mill"]) {
      expect(names, n).toContain(n);
      expect(text, n).toContain(n);
    }
  });
});
