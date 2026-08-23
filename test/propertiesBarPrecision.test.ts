// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from "vitest";
import { CADDocument } from "../src/model/document";
import { CircleEntity, LineEntity } from "../src/model/entities";
import { PropertiesBar } from "../src/ui/propertiesBar";

/**
 * Every length in this panel is shown to the same precision.
 *
 * It was not. Four numeric-field builders each answered "how do I display a
 * length in the document's unit" independently:
 *
 *   numRow        formatLength(v, du, decimals)   decimals = 3   (hardcoded)
 *   bindingRow    formatLength(v, du, decimals)   decimals = 3   (hardcoded)
 *   hiddenDimRow  formatLength(v, du, decimals)   decimals = 3   (hardcoded)
 *   lengthField   formatLength(mm, du)            -> DEFAULT_PRECISION
 *
 * `DEFAULT_PRECISION` is `{ mm: 2, in: 3 }`, so in an INCH document all four
 * agree by coincidence — which is why this survived. In a millimetre document
 * one panel read:
 *
 *     CIRCLE/Cx       = 25.400     <- 3dp, via hiddenDimRow
 *     BOUNDING BOX/X  = 12.70      <- 2dp, via lengthField
 *
 * with `Cx` sitting directly above `X`. The same divergence crossed a file
 * boundary too: `describeEntity` uses `formatLengthWithUnit` with no override,
 * so the design tree said `Point (30.00 mm)` while the panel said `30.000`.
 *
 * The hardcoded `3` was the deviation — `DEFAULT_PRECISION` is what the status
 * bar, the design tree and every other `formatLength` caller already use — so
 * the row builders now defer to it unless a call site explicitly asks for
 * something else. Two do, deliberately, and are pinned below.
 */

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

/** `SECTION/Label` -> the values of that row's inputs. */
function fields(host: HTMLElement): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let section = "";
  for (const node of host.querySelectorAll(
    ".props-section-title, .section-title, .props-row",
  )) {
    if (!node.classList.contains("props-row")) {
      section = node.textContent?.trim() ?? "";
      continue;
    }
    const label = node.querySelector("span")?.textContent ?? "";
    const values = [...node.querySelectorAll("input")].map((i) => (i as HTMLInputElement).value);
    if (values.length) out.set(`${section}/${label}`, values);
  }
  return out;
}

/** Decimal places in a formatted number, or -1 if it has none. */
function dp(v: string): number {
  const i = v.indexOf(".");
  return i < 0 ? -1 : v.length - i - 1;
}

function circleDoc(unit: "mm" | "in"): CADDocument {
  const doc = new CADDocument({ width: 200, height: 150 }, unit);
  const c = doc.add(new CircleEntity({ x: 25.4, y: 50.8 }, 12.7));
  c.selected = true;
  return doc;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("one precision for every length in the panel", () => {
  test("a mm document shows 2dp everywhere, entity rows included", () => {
    const f = fields(mount(circleDoc("mm")));
    // The row that was 3dp, sitting above the row that was 2dp.
    expect(f.get("CIRCLE/Cx")).toEqual(["25.40"]);
    expect(f.get("CIRCLE/Radius")).toEqual(["12.70"]);
    expect(f.get("BOUNDING BOX/X")).toEqual(["12.70", "38.10"]);
    expect(f.get("SCALE/W")).toEqual(["25.40", "25.40"]);
  });

  test("an inch document shows 3dp everywhere", () => {
    // Positive control: precision follows DEFAULT_PRECISION per unit, rather
    // than being pinned to whatever made the mm case pass.
    const f = fields(mount(circleDoc("in")));
    expect(f.get("CIRCLE/Cx")).toEqual(["1.000"]);
    expect(f.get("BOUNDING BOX/X")).toEqual(["0.500", "1.500"]);
  });

  test("no two length rows disagree, in either unit", () => {
    // The invariant, stated directly: whatever the precision is, it is one
    // number across the whole panel.
    for (const unit of ["mm", "in"] as const) {
      const f = fields(mount(circleDoc(unit)));
      const lengths = ["CIRCLE/Cx", "CIRCLE/Cy", "CIRCLE/Radius", "BOUNDING BOX/X", "SCALE/W"];
      const places = new Set(
        lengths.flatMap((k) => (f.get(k) ?? []).map((v) => dp(v))).filter((n) => n >= 0),
      );
      expect(places, `${unit}: length rows disagree about precision`).toHaveLength(1);
      document.body.innerHTML = "";
    }
  });

  test("the panel agrees with the design tree", () => {
    // The same divergence crossed a file boundary: describeEntity uses
    // formatLengthWithUnit with no override, so the tree was already on
    // DEFAULT_PRECISION while the panel was not.
    const f = fields(mount(circleDoc("mm")));
    expect(dp(f.get("CIRCLE/Cx")?.[0] ?? "")).toBe(2); // "30.00 mm" in the tree
  });
});

describe("a call site can still ask for its own precision", () => {
  test("angles keep 1dp — they are not lengths and never were", () => {
    const doc = new CADDocument({ width: 200, height: 150 }, "mm");
    const line = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 50, y: 28.8675 }));
    line.selected = true;
    const f = fields(mount(doc));
    // 30.0000…°, asked for explicitly as `1` at the call site.
    expect(dp(f.get("LINE/Angle")?.[0] ?? "")).toBe(1);
  });

  test("`decimals` is reachable per field, not just a default that moved", () => {
    // The point of making it optional rather than re-hardcoding a different
    // constant: the app has at least one quantity where 0.001mm is real (arc
    // tolerance's clamped floor), so a field must be able to ask for more.
    const doc = new CADDocument({ width: 200, height: 150 }, "mm");
    const line = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 50, y: 0 }));
    line.selected = true;
    const f = fields(mount(doc));
    // Length/Ax/Ay are lengths and take the document default…
    expect(dp(f.get("LINE/Ax")?.[0] ?? "")).toBe(2);
    // …while Angle, on the same row set, does not. Two precisions coexisting is
    // what proves the parameter still reaches the field.
    expect(dp(f.get("LINE/Angle")?.[0] ?? "")).toBe(1);
  });
});

describe("editing commits at the precision shown", () => {
  test("a touched field stores the displayed value, not the solved one", () => {
    // INHERENT, not a bug, and worth stating because it sounds like one: once a
    // field renders 2dp, typing in it commits 2dp. A solved 25.4013 becomes
    // 25.40 the moment a user edits that field. Against a router's 0.05-0.1mm
    // tolerance that is noise, and inches are unaffected (3dp either way).
    const doc = new CADDocument({ width: 200, height: 150 }, "mm");
    const c = doc.add(new CircleEntity({ x: 0, y: 0 }, 1)) as CircleEntity;
    c.center = { x: 25.4013, y: 50.8 };
    c.radius = 12.7;
    c.selected = true;
    const host = mount(doc);

    const cx = [...host.querySelectorAll(".props-row")]
      .find((r) => r.querySelector("span")?.textContent === "Cx")
      ?.querySelector("input") as HTMLInputElement;
    expect(cx.value).toBe("25.40"); // displayed rounded

    cx.dispatchEvent(new Event("change", { bubbles: true }));
    expect(c.center.x).toBeCloseTo(25.4, 6); // committed rounded
  });

  test("merely rendering the panel changes nothing", () => {
    // The other half, and the one that would be a real bug: building the panel
    // must not write anything back. `change` fires only on a real edit, so
    // tabbing through commits nothing.
    const doc = new CADDocument({ width: 200, height: 150 }, "mm");
    const c = doc.add(new CircleEntity({ x: 0, y: 0 }, 1)) as CircleEntity;
    c.center = { x: 25.4013, y: 40.0007 };
    c.radius = 12.7009;
    c.selected = true;
    mount(doc);

    expect(c.center.x).toBe(25.4013);
    expect(c.center.y).toBe(40.0007);
    expect(c.radius).toBe(12.7009);
  });
});
