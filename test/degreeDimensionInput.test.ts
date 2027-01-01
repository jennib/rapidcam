// @vitest-environment happy-dom
/**
 * A number typed into a dimension stored in degrees means degrees.
 *
 * "Angle to X" fell through to the length reader, so 30 typed in an inch drawing
 * was stored as 762 (30 x 25.4) and the line pointed at 42 degrees. Both places a
 * dimension's value can be typed had their own copy of the mistake, so both are
 * driven here: the editor on the canvas and the Value box in Properties.
 */
import { beforeEach, describe, expect, test } from "vitest";
import type { VarMap } from "../src/core/expr";
import type { Unit } from "../src/core/units";
import {
  DEGREE_DIMENSION_TYPES,
  type Dimension,
  type DimensionType,
  makeDimension,
} from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import { LineEntity } from "../src/model/entities";
import { evaluateAll, makeVariable } from "../src/model/variables";
import { type NewDimVariable, parseDimAssignment } from "../src/ui/dimAssignment";
import { DimEditor } from "../src/ui/dimEditor";
import { PropertiesBar } from "../src/ui/propertiesBar";

interface Commit {
  value: number;
  expr?: string;
  newVariable?: NewDimVariable;
}

const UNITS: Unit[] = ["mm", "in"];
const TILT: VarMap = new Map([["tilt", 30]]);

let host: HTMLElement;
let commits: Commit[];

beforeEach(() => {
  document.body.innerHTML = "";
  host = document.createElement("div");
  document.body.appendChild(host);
  commits = [];
});

function onCommit(value: number, expr?: string, newVariable?: NewDimVariable): boolean {
  commits.push({ value, expr, newVariable });
  return true;
}

/** Open the canvas editor on `dim`. Returns the box, and `type` to fill it and press Enter. */
function canvasEditor(dim: Dimension, displayUnit: Unit, vars: VarMap = TILT) {
  const editor = new DimEditor();
  const errors: string[] = [];
  editor.open({
    dim,
    container: host,
    screenPos: { x: 0, y: 0 },
    displayUnit,
    vars,
    onCommit,
    onError: (m) => errors.push(m),
  });
  const input = host.querySelector("input.dim-edit") as HTMLInputElement;
  return {
    input,
    errors,
    type(text: string) {
      input.value = text;
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    },
  };
}

/** The Value box Properties shows for a selected dimension. */
function propertiesValue(dim: Dimension, displayUnit: Unit) {
  const doc = new CADDocument({ width: 200, height: 150 }, displayUnit);
  // Pinned to mm so `tilt` is worth 30 in either drawing.
  doc.addVariable(makeVariable("tilt", "30mm", displayUnit));
  const line = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 40, y: 0 }));
  dim.entities = [line.id];
  doc.addDimension(dim);
  new PropertiesBar(
    host,
    doc,
    () => {},
    () => {},
    () => {},
    (_dim, v, expr, newVariable) => onCommit(v, expr, newVariable),
  );
  doc.selectDimension(dim.id);
  const input = host.querySelector("[data-dim-value]") as HTMLInputElement;
  return {
    input,
    type(text: string) {
      input.value = text;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    },
  };
}

const dimOf = (type: DimensionType, value: number, expr?: string) =>
  makeDimension(type, { value, offset: 10, expr });

test("a reference follows the live angle when shown and promoted to driving", () => {
  // The line in propertiesValue is horizontal now, but used to be tilted.
  const dim = makeDimension("angle-x", { value: 25, offset: 10, driving: false });
  const box = propertiesValue(dim, "mm");
  expect(box.input.value).toBe("0.00°");
  const toggle = [...host.querySelectorAll("button")].find((b) => b.textContent === "Reference");
  expect(toggle).toBeDefined();
  toggle!.click();
  expect(commits.map((c) => c.value)).toEqual([0]);
});

const SURFACES = [
  ["canvas editor", canvasEditor],
  ["Properties", propertiesValue],
] as const;

for (const [name, open] of SURFACES) {
  describe(`${name}: a dimension stored in degrees`, () => {
    for (const unit of UNITS) {
      for (const type of DEGREE_DIMENSION_TYPES) {
        test(`${type}, ${unit} drawing: opens in degrees and 30 means 30`, () => {
          const box = open(dimOf(type, 45), unit);
          expect(box.input.value).toBe("45.00°");
          box.type("30");
          expect(commits).toEqual([{ value: 30, expr: undefined, newVariable: undefined }]);
        });
      }

      test(`${unit}: the text it opens with is accepted back unchanged`, () => {
        const box = open(dimOf("angle-x", -45), unit);
        box.type(box.input.value);
        expect(commits.map((c) => c.value)).toEqual([-45]);
      });

      for (const [typed, want] of [
        ["30°", 30],
        ["30 deg", 30],
        ["22 1/2", 22.5],
        ["22,5", 22.5],
        ["30.05", 30.05],
        ["030", 30],
        ["0", 0],
        ["-45", -45],
      ] as const) {
        test(`${unit}: "${typed}" is ${want}`, () => {
          open(dimOf("angle-x", 10), unit).type(typed);
          expect(commits).toEqual([{ value: want, expr: undefined, newVariable: undefined }]);
        });
      }

      test(`${unit}: radians are converted when asked for`, () => {
        open(dimOf("angle-x", 10), unit).type("1rad");
        expect(commits).toHaveLength(1);
        expect(commits[0].value).toBeCloseTo(180 / Math.PI, 9);
      });

      test(`${unit}: a formula is kept, and may come out negative`, () => {
        const box = open(dimOf("angle-x", 30, "tilt"), unit);
        expect(box.input.value).toBe("tilt");
        box.type("tilt - 90");
        expect(commits).toEqual([{ value: -60, expr: "tilt - 90", newVariable: undefined }]);
      });

      test(`${unit}: a sweep of zero or less is still refused`, () => {
        const box = open(dimOf("arc-sweep", 90), unit);
        box.type("0");
        box.type("-30");
        expect(commits).toEqual([]);
      });

      test(`${unit}: name = value makes a variable worth that many degrees`, () => {
        open(dimOf("angle-x", 10), unit).type("lean=30");
        expect(commits).toHaveLength(1);
        expect(commits[0]).toMatchObject({ value: 30, expr: "lean" });
      });
    }
  });

  describe(`${name}: other dimensions are read as before`, () => {
    test("a length is in the drawing's unit", () => {
      const box = open(dimOf("distance", 50.8), "in");
      expect(box.input.value).toBe("2.000");
      box.type("3");
      expect(commits.map((c) => c.value)).toEqual([3 * 25.4]);
    });

    test("a zero distance is accepted", () => {
      const box = open(dimOf("distance", 50), "mm");
      box.type("0");
      expect(commits.map((c) => c.value)).toEqual([0]);
    });

    test("a negative distance is refused", () => {
      const box = open(dimOf("distance", 50), "mm");
      box.type("-5");
      expect(commits).toEqual([]);
    });

    test("an angle between two lines is typed in degrees and stored in radians", () => {
      const box = open(dimOf("angle", Math.PI / 4), "in");
      expect(box.input.value).toBe("45.00°");
      box.type("30");
      expect(commits).toHaveLength(1);
      expect(commits[0].value).toBeCloseTo(Math.PI / 6, 12);
    });
  });
}

describe("a variable made by name = value in a degree dimension", () => {
  // The variable is read again on every solve, where a plain number is a LENGTH in
  // the drawing's unit. What is stored has to come back as the same number.
  for (const unit of UNITS) {
    for (const [typed, want] of [
      ["30", 30],
      ["-45", -45],
      ["30.05°", 30.05],
      ["22 1/2", 22.5],
      ["tilt * 2", 60],
    ] as const) {
      test(`${unit}: lean = ${typed} still drives ${want} after a solve`, () => {
        const made = parseDimAssignment(`lean = ${typed}`, unit, TILT, "angle-x");
        if (!made?.ok) throw new Error(`refused: ${made?.error}`);
        expect(made.value).toBeCloseTo(want, 9);

        const variables = [
          makeVariable("tilt", "30mm", unit),
          makeVariable(made.name, made.expr, unit, made.kind),
        ];
        const dim = dimOf("angle-x", 1, "lean");
        evaluateAll(variables, [dim], unit);
        expect(dim.value).toBeCloseTo(want, 9);
      });
    }
  }
});

describe("a formula for a direction, on every solve", () => {
  test("follows its variable to zero and below", () => {
    const tilt = makeVariable("tilt", "30", "mm");
    const dim = dimOf("angle-x", 30, "tilt - 30");
    evaluateAll([tilt], [dim], "mm");
    expect(dim.value).toBe(0);
    tilt.expr = "10";
    evaluateAll([tilt], [dim], "mm");
    expect(dim.value).toBe(-20);
  });

  test("a length or a sweep still ignores a value of zero or less", () => {
    const dims = [dimOf("distance", 5, "0 - 1"), dimOf("arc-sweep", 90, "0 - 1")];
    evaluateAll([], dims, "mm");
    expect(dims.map((d) => d.value)).toEqual([5, 90]);
  });
});
