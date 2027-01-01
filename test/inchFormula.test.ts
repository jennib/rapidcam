// @vitest-environment happy-dom
/**
 * In an inch drawing, a plain number in a sum typed into a dimension is inches.
 *
 * It used to be millimetres, as every bare number in a stored formula is, so
 * `20 + 1/2` made a 20.5 mm part with nothing said, and `23-5/16`, the way a
 * woodworker writes 23 and 5/16, made one of 22.69 mm. The stored rule has not
 * changed: what is typed is written down with its unit, so a saved design means
 * what it did.
 */
import { beforeEach, describe, expect, test } from "vitest";
import { evalExpr } from "../src/core/expr";
import { dashedInches, withUnit } from "../src/core/inchFormula";
import { type Dimension, makeDimension } from "../src/model/dimensions";
import { builtinContext, CADDocument } from "../src/model/document";
import { LineEntity } from "../src/model/entities";
import {
  builtinKeywords,
  evaluateAll,
  makeVariable,
  type StockContext,
  scalarNames,
  varMap,
} from "../src/model/variables";
import { parseDimAssignment } from "../src/ui/dimAssignment";
import { DimEditor } from "../src/ui/dimEditor";
import { PropertiesBar } from "../src/ui/propertiesBar";

const IN = 25.4;
/** Lengths are held in mm: 10, 4 and 3 inches. `count` and `ratio` are plain numbers. */
const VARS = new Map([
  ["width", 10 * IN],
  ["height", 4 * IN],
  ["depth", 3 * IN],
  ["count", 3],
  ["ratio", 0.5],
]);
const SCALARS = new Set(["count", "ratio"]);
/** The same variables as a person working in inches thinks of them. */
const IN_INCHES = new Map(
  [...VARS].map(([name, v]): [string, number] => [name, SCALARS.has(name) ? v : v / IN]),
);

describe("withUnit", () => {
  test.each([
    ["20 + 1/2", "20in + 1/2in"],
    ["20 5/8 + 1/2", "20 5/8in + 1/2in"],
    ["(20 5/8 + 1/2) / 2", "(20 5/8in + 1/2in) / 2"],
    ["width - 3", "width - 3in"],
    ["width / 2", "width / 2"],
    ["width * 2 + 1", "width * 2 + 1in"],
    ["2 * 3", "2in * 3"],
    ["count * 2 + 1/2", "count * 2in + 1/2in"],
    ["width - 3mm", "width - 3mm"],
    ['20" + 1/2', '20" + 1/2in'],
  ])("%s is written %s", (typed, written) => {
    expect(withUnit(typed, "in", VARS, SCALARS)).toBe(written);
  });

  // The definition, not a list of spellings: the answer is the one you get by
  // doing the whole sum in inches.
  test.each([
    "20 + 1/2",
    "1/2 + 1/4",
    "20-5/8-1",
    "-1 + 3",
    "2*3",
    "2*3+1/2",
    "20/3/2",
    "20/3^2",
    "20/(1+1)",
    "(1+2)*3",
    "width+1",
    "width-1/2",
    "width*1/2",
    "1/2*width",
    "width*2/3",
    "(width+1)/2",
    "(width+1)*2-3/4",
    "width*(1+2)",
    "width*(count+1)",
    "(width-(count-1)*1/4)/count",
    "count",
    "count+1",
    "(count+1)/2",
    "2/count",
    "1/count",
    "count*2+1/2",
    "count*1/3",
    "width*ratio+1",
    "-count*2+width",
    "width*3/height",
    "width*height/2",
    "width*height/3*5/2",
    "(width*height+3)/depth",
    "2*3/width",
    "1/width",
    "width/height",
    "width/height+1",
    "2^3",
    "2^3+1",
    "2^count+1",
    "width*2^-1+1",
    "(width^2+height^2)^(1/2)",
    "(width^2+9)^(1/2)+1",
    "(width^2+height^2)^0.5/2",
    "-2^2+width",
    "1e1+1",
    "2*1e1",
    "width*height/1e1",
    ".5+1",
    " ( 1 + 2 ) ",
    "width*width*3/2",
    "+2+3",
  ])("%s comes out as it does in inches", (typed) => {
    const inches = evalExpr(typed, IN_INCHES);
    expect(inches).not.toBeNull();
    const marked = withUnit(typed, "in", VARS, SCALARS);
    expect(evalExpr(marked, VARS), marked).toBeCloseTo((inches as number) * IN, 6);
    // Said out loud, what it already means: marking with mm changes no value.
    const asMM = withUnit(typed, "mm", VARS, SCALARS);
    expect(evalExpr(asMM, VARS), asMM).toBeCloseTo(evalExpr(typed, VARS) as number, 6);
    // And there is nothing left to mark.
    expect(withUnit(marked, "in", VARS, SCALARS)).toBe(marked);
  });

  test("a mixed number that only multiplies stays a plain number", () => {
    const marked = withUnit("width * 1 1/2", "in", VARS, SCALARS);
    expect(evalExpr(marked, VARS)).toBeCloseTo(15 * IN, 9);
  });

  test.each([
    "width *",
    "(1 + 2",
    "nope + 1",
    "1 + $",
    "",
    "width ^ nope",
  ])("%s is left as typed, for the checker to refuse", (typed) => {
    expect(withUnit(typed, "in", VARS, SCALARS)).toBe(typed);
    expect(evalExpr(typed, VARS)).toBeNull();
  });
});

describe("dashedInches", () => {
  test.each([
    ["23-5/16", "23 5/16"],
    ['23-5/16"', '23 5/16"'],
    ["23-5/16in", "23 5/16in"],
    ["20-5/8 + 1/2", "20 5/8 + 1/2"],
    ["1-1/2+2-1/2", "1 1/2+2 1/2"],
    ["width + 3-1/2", "width + 3 1/2"],
    ["(20-5/8 + 1/2) / 2", "(20 5/8 + 1/2) / 2"],
  ])("%s is read as %s", (typed, read) => {
    expect(dashedInches(typed)).toBe(read);
  });

  test.each([
    "23 - 5/16",
    "23-5",
    "23-16/5",
    "23-5/16/2",
    "23-5/16*2",
    "2*3-1/2",
    "2*-3-1/2",
    "width-1/2",
    "a1-1/2",
    "2.5-1/2",
    "23-5/16mm",
  ])("%s stays a sum", (typed) => {
    expect(dashedInches(typed)).toBe(typed);
  });
});

test("every built-in name is known to be a length or a plain number", () => {
  const at = (k: number): StockContext => ({
    stockThickness: 2 * k,
    stockWidth: 3 * k,
    stockHeight: 5 * k,
    sheetWidth: 7 * k,
    sheetHeight: 11 * k,
    originX: 13 * k,
    originY: 17 * k,
    originZ: 19 * k,
    counter: 23,
    fitAllowance: 29 * k,
    boards: [{ id: "board2", thickness: 31 * k }],
    diameter: 37 * k,
    length: 41 * k,
    circumference: 43 * k,
    wall: 47 * k,
  });
  const once = builtinKeywords(at(1));
  const twice = builtinKeywords(at(2));
  const plain = [...once].filter(([name, v]) => twice.get(name) === v).map(([name]) => name);
  expect(plain.length).toBeGreaterThan(0);
  expect([...scalarNames([])].sort()).toEqual(plain.sort());
  // A variable hides the built-in it is named after, and its own kind counts.
  expect(scalarNames([makeVariable("pi", "3", "in")]).has("pi")).toBe(false);
  expect(scalarNames([makeVariable("n", "3", "in", "scalar")]).has("n")).toBe(true);
});

describe("name=value", () => {
  test("a sum is stored with its inches, and the variable is worth the dimension", () => {
    const r = parseDimAssignment("shelf=20-5/8 + 1/2", "in", VARS, "distance", SCALARS);
    expect(r).toMatchObject({ ok: true, name: "shelf", expr: "20 5/8in + 1/2in" });
    const value = r?.ok ? r.value : 0;
    expect(value).toBeCloseTo(21.125 * IN, 9);
    const stored = makeVariable("shelf", r?.ok ? r.expr : "", "in");
    evaluateAll([stored], [], "in");
    expect(stored.value).toBeCloseTo(value, 9);
  });

  test("a plain number keeps the form it was typed in", () => {
    expect(parseDimAssignment("shelf=2", "in", VARS)).toMatchObject({ expr: "2", value: 50.8 });
  });
});

/** Both places a dimension's value is typed, driven through a real document. */
describe.each(["canvas", "properties"] as const)("the dimension box: %s", (where) => {
  let host: HTMLElement;
  let commits: { value: number; expr?: string }[];

  beforeEach(() => {
    document.body.innerHTML = "";
    host = document.createElement("div");
    document.body.appendChild(host);
    commits = [];
  });

  function box(displayUnit: "mm" | "in", init: Partial<Dimension> = {}) {
    const doc = new CADDocument({ width: 900, height: 900 }, displayUnit);
    doc.addVariable(makeVariable("width", "254mm", displayUnit));
    doc.addVariable(makeVariable("count", "3", displayUnit, "scalar"));
    const line = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 40, y: 0 }));
    const dim = makeDimension(init.type ?? "distance", { value: 40, offset: 10, driving: true });
    Object.assign(dim, init);
    dim.entities = [line.id];
    doc.addDimension(dim);
    const onCommit = (value: number, expr?: string) => {
      commits.push({ value, expr });
      return true;
    };
    if (where === "canvas") {
      new DimEditor().open({
        dim,
        container: host,
        screenPos: { x: 0, y: 0 },
        displayUnit,
        vars: varMap(doc.variables, builtinContext(doc)),
        scalars: scalarNames(doc.variables),
        onCommit,
      });
    } else {
      new PropertiesBar(
        host,
        doc,
        () => {},
        () => {},
        () => {},
        (_dim, v, expr) => onCommit(v, expr),
      );
      doc.selectDimension(dim.id);
    }
    const input = host.querySelector(
      where === "canvas" ? "input.dim-edit" : "input[data-dim-value]",
    ) as HTMLInputElement;
    const enter = () =>
      input.dispatchEvent(
        where === "canvas" ? new KeyboardEvent("keydown", { key: "Enter" }) : new Event("change"),
      );
    return {
      input,
      enter,
      type(text: string) {
        input.value = text;
        input.dispatchEvent(new Event("input"));
        enter();
      },
    };
  }

  test.each([
    ["23-5/16", 23.3125, undefined],
    ["23 5/16", 23.3125, undefined],
    ["20 5/8 + 1/2", 21.125, "20 5/8in + 1/2in"],
    ["20-5/8 + 1/2", 21.125, "20 5/8in + 1/2in"],
    ["20 + 1/2", 20.5, "20in + 1/2in"],
    ["width - 3", 7, "width - 3in"],
    ["count * 2 + 1/2", 6.5, "count * 2in + 1/2in"],
    ["width - 3mm", 10 - 3 / IN, "width - 3mm"],
  ])("in an inch drawing %s is %s inches", (typed, inches, expr) => {
    box("in").type(typed);
    expect(commits).toHaveLength(1);
    expect(commits[0].value).toBeCloseTo(inches * IN, 6);
    expect(commits[0].expr).toBe(expr);
  });

  test("a drawing in millimetres reads what it always did", () => {
    box("mm").type("23-5/16");
    expect(commits).toEqual([{ value: 23 - 5 / 16, expr: "23-5/16" }]);
  });

  test("an angle's numbers stay degrees in an inch drawing", () => {
    box("in", { type: "angle-x", value: 30 }).type("20 + 10");
    expect(commits).toEqual([{ value: 30, expr: "20 + 10" }]);
  });

  test("an older formula shows the millimetres it means, and editing it keeps them", () => {
    const b = box("in", { expr: "width - 3", value: 251 });
    expect(b.input.value).toBe("width - 3mm");
    b.type(b.input.value.replace("3", "4"));
    expect(commits).toEqual([{ value: 250, expr: "width - 4mm" }]);
  });

  test("the same formula in a millimetre drawing is shown as it is stored", () => {
    expect(box("mm", { expr: "width - 3", value: 251 }).input.value).toBe("width - 3");
  });

  test.runIf(where === "canvas")("Enter on an older formula left alone keeps it as it was", () => {
    box("in", { expr: "width - 3", value: 251 }).enter();
    expect(commits).toEqual([{ value: 251, expr: "width - 3" }]);
  });
});
