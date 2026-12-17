// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import { MACHINE_KINDS } from "../src/model/document";
import { PROCESS_ICONS, processOf, withProcessIcon } from "../src/ui/processIcons";

describe("process icons", () => {
  test("every machine kind maps to a process, and rotary shares its process's icon", () => {
    const got = Object.fromEntries(MACHINE_KINDS.map(([k]) => [k, processOf(k)]));
    expect(got).toEqual({
      mill: "cnc",
      "mill-rotary": "cnc",
      laser: "laser",
      "laser-rotary": "laser",
      tufting: "tufting",
    });
  });

  test("the three processes are three different pictures", () => {
    expect(new Set(Object.values(PROCESS_ICONS)).size).toBe(3);
  });

  test("the icon beside a machine-type select follows the choice", () => {
    const sel = document.createElement("select");
    for (const [k] of MACHINE_KINDS) {
      const o = document.createElement("option");
      o.value = k;
      o.textContent = k;
      sel.appendChild(o);
    }
    sel.value = "laser";
    const field = withProcessIcon(sel);
    const icon = field.querySelector<HTMLElement>(".process-icon")!;
    expect(icon.dataset.process).toBe("laser");

    sel.value = "tufting";
    sel.dispatchEvent(new Event("change"));
    expect(icon.dataset.process).toBe("tufting");

    // Control: the select itself is still in the field and still the control.
    expect(field.querySelector("select")).toBe(sel);
  });
});
