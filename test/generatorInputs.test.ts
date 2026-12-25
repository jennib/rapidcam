// @vitest-environment happy-dom
/**
 * What a generator asks, and what the dialog does with the answers.
 *
 * Some questions only make sense once another is answered: where a T-track runs
 * needs a T-track. Such a field is declared by the build only then, so the
 * dialog, the headless callers and older files each have to cope with a list of
 * parameters that changes.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Entity } from "../src/model/entities";
import {
  allParams,
  GENERATORS,
  isFeatureStale,
  regenerateFeature,
  regenerateStaleFeatures,
  runGenerator,
} from "../src/generators/index";
import { HARDWARE } from "../src/generators/hardware";
import { Sketch, type SketchInputs } from "../src/generators/sketch";
import { CADDocument, stockBox } from "../src/model/document";
import { openGeneratorDialog } from "../src/ui/generatorDialog";

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

function build(id: string, params: Record<string, number>, stock?: SketchInputs["stock"]): Sketch {
  const s = new Sketch({ params, stock });
  GENERATORS[id].build(s);
  return s;
}
const names = (s: Sketch) => s.params.map((p) => p.name);
const keyed = (s: Sketch, key: string): Entity => s.entities[s.entityKeys.indexOf(key)];
const size = (e: Entity) => {
  const b = e.bounds();
  return { x: b.min.x, y: b.min.y, w: b.max.x - b.min.x, h: b.max.y - b.min.y };
};

function blank(width = 300, height = 200, x = 50, y = 50): CADDocument {
  const doc = new CADDocument({ width: 600, height: 500 });
  doc.stockRect = { x, y, width, height };
  doc.stockThickness = 18;
  return doc;
}

describe("spoilboard: holes for hardware", () => {
  test("each choice drills the size its label says", () => {
    expect(HARDWARE.length).toBeGreaterThan(5);
    for (const h of HARDWARE) {
      const hole = size(keyed(build("spoilboard-grid", { holeFor: h.value }), "hole-0")).w;
      const said = /, (.+) hole$/.exec(h.label)![1];
      const mm = /^([\d.]+) mm$/.exec(said);
      const inch = /^(\d+)\/(\d+) in$/.exec(said);
      const want = mm ? Number(mm[1]) : (Number(inch![1]) / Number(inch![2])) * 25.4;
      // The label rounds millimetres to two places.
      expect(hole, h.label).toBeCloseTo(want, 1);
      expect(Math.abs(hole - want), h.label).toBeLessThan(0.01);
    }
  });

  test("the diameter is asked for only when the size is your own", () => {
    expect(names(build("spoilboard-grid", {}))).not.toContain("holeDiameter");
    const own = build("spoilboard-grid", { holeFor: 0, holeDiameter: 8.4 });
    expect(names(own)).toContain("holeDiameter");
    expect(size(keyed(own, "hole-0")).w).toBeCloseTo(8.4, 9);
  });

  test("a diameter given on its own is that diameter: an older file, or an agent", () => {
    const s = build("spoilboard-grid", { holeDiameter: 6.5 });
    expect(size(keyed(s, "hole-0")).w).toBeCloseTo(6.5, 9);
    expect(s.params.find((p) => p.name === "holeFor")?.value).toBe(0);
  });
});

describe("spoilboard: T-tracks", () => {
  // Ends at the board's edges, so a slot's length is the table's; test/tSlotEnds.test.ts has the ones that run past.
  const table = { gridWidth: 300, gridHeight: 200, tSlotWidth: 19.05, tSlotDepth: 9.5, tSlotEnds: 0 };

  test("none by default, and nothing asked about them", () => {
    const s = build("spoilboard-grid", {});
    expect(names(s).filter((n) => n.startsWith("tSlot"))).toEqual(["tSlotWidth"]);
    expect(s.entityKeys.some((k) => k?.startsWith("tslot"))).toBe(false);
  });

  // Benchmark job 4: one track 30 mm in from the long edge.
  test.each([
    [2, { x: -150, y: -100 + 30 - 9.525, w: 300, h: 19.05 }],
    [3, { x: -150, y: 100 - 30 - 9.525, w: 300, h: 19.05 }],
    [4, { x: -150 + 30 - 9.525, y: -100, w: 19.05, h: 200 }],
    [5, { x: 150 - 30 - 9.525, y: -100, w: 19.05, h: 200 }],
  ])("one along an edge (%i): its centre line is the inset from that edge", (tSlotLayout, want) => {
    const s = build("spoilboard-grid", { ...table, tSlotLayout, tSlotInset: 30 });
    expect(s.entityKeys.filter((k) => k?.startsWith("tslot"))).toEqual(["tslot-0"]);
    const got = size(keyed(s, "tslot-0"));
    for (const k of ["x", "y", "w", "h"] as const) expect(got[k], k).toBeCloseTo(want[k], 9);
    expect(names(s)).toContain("tSlotInset");
    expect(names(s)).not.toContain("tSlotSpacing");
  });

  test("repeated, either way", () => {
    const across = build("spoilboard-grid", { ...table, tSlotLayout: 0, tSlotSpacing: 100 });
    expect(across.entityKeys.filter((k) => k?.startsWith("tslot"))).toHaveLength(3);
    expect(size(keyed(across, "tslot-0")).h).toBeCloseTo(200, 9);
    const side = build("spoilboard-grid", { ...table, tSlotLayout: 1, tSlotSpacing: 100 });
    expect(side.entityKeys.filter((k) => k?.startsWith("tslot"))).toHaveLength(2);
    expect(size(keyed(side, "tslot-0")).w).toBeCloseTo(300, 9);
  });

  test("no hole is drilled where a track runs, and the note says how many", () => {
    const with_ = (p: Record<string, number>) => {
      const s = build("spoilboard-grid", { ...table, tSlotLayout: 2, ...p });
      return {
        holes: s.entityKeys.filter((k) => k?.startsWith("hole-")),
        note: s.noteMessages.find((n) => n.key === "spoilboardHolesInTrack")?.count,
      };
    };
    // 50 mm grid in a 25 mm margin: 6 × 4, first row 25 mm up. The track at
    // 30 mm covers it; one at 50 mm lies between two rows.
    const at30 = with_({ tSlotInset: 30 });
    expect(at30.note).toBe(6);
    // The rows that are left keep their numbers: 6 to 23.
    expect(at30.holes).toEqual(Array.from({ length: 18 }, (_, i) => `hole-${i + 6}`));
    const at50 = with_({ tSlotInset: 50 });
    expect(at50.note).toBeUndefined();
    expect(at50.holes).toHaveLength(24);
  });
});

describe("a table the size of the stock", () => {
  test("its outline is not cut: it is the board's own edge", () => {
    const stock = { x: 0, y: 0, width: 300, height: 200, thickness: 18 };
    const ops = (gridWidth: number) =>
      build("spoilboard-grid", { gridWidth, gridHeight: 200 }, stock).opSuggestions.map((o) => o.kind);
    expect(ops(300)).not.toContain("profile-outside");
    expect(ops(280)).toContain("profile-outside");
  });

  test("inserted from the dialog it takes the stock's size, and follows it", () => {
    const doc = blank(300, 200);
    insert(doc, "spoilboard-grid");
    const f = doc.features[0];
    expect(f.paramExprs).toMatchObject({ gridWidth: "stockWidth", gridHeight: "stockHeight" });
    const outer = () => size(doc.entities.find((e) => e.id === f.keyIds!.outer)!);
    expect(outer()).toEqual({ x: 50, y: 50, w: 300, h: 200 });

    doc.stockRect = { x: 50, y: 50, width: 420, height: 260 };
    expect(regenerateStaleFeatures(doc)).toBe(true);
    // Still the whole board, not a bigger table hung off its old middle.
    const s = stockBox(doc);
    expect(outer()).toEqual({ x: s.x, y: s.y, w: s.width, h: s.height });
  });

  test("a table smaller than the stock stays where it was put", () => {
    const doc = blank(400, 300);
    const { feature } = runGenerator(doc, GENERATORS["spoilboard-grid"], { gridWidth: 200, gridHeight: 100 });
    const at = () => size(doc.entities.find((e) => e.id === feature.keyIds!.outer)!);
    const before = at();
    regenerateFeature(doc, feature.id, { gridWidth: 240 });
    expect(at().x + at().w / 2).toBeCloseTo(before.x + before.w / 2, 6);
    expect(at().y).toBeCloseTo(before.y, 6);
  });
});

describe("shelf heights", () => {
  test("each dado is centred on the height asked for, on both sides", () => {
    // Benchmark job 3: a 900 mm side, dados at 300 and 600.
    const s = build("cabinet-shelf", {
      height: 900,
      depth: 250,
      thickness: 18,
      jointClearance: 0.3,
      shelfPlacement: 1,
      shelfAt1: 300,
      shelfAt2: 600,
    });
    for (const side of ["left", "right"]) {
      // Index 0 is the bottom rabbet.
      [300, 600].forEach((at, i) => {
        const d = size(keyed(s, `dado-${side}-${i + 1}`));
        expect(d.y + d.h / 2, `${side} ${at}`).toBeCloseTo(at, 9);
        expect(d.h).toBeCloseTo(18.3, 9);
      });
    }
  });

  test("a height for each shelf, starting where even spacing would put it", () => {
    expect(names(build("cabinet-shelf", {})).some((n) => n.startsWith("shelfAt"))).toBe(false);
    const even = build("cabinet-shelf", { shelfCount: 3 });
    const own = build("cabinet-shelf", { shelfCount: 3, shelfPlacement: 1 });
    expect(names(own).filter((n) => n.startsWith("shelfAt"))).toEqual(["shelfAt1", "shelfAt2", "shelfAt3"]);
    for (let i = 0; i < 5; i++)
      expect(size(keyed(own, `dado-left-${i}`))).toEqual(size(keyed(even, `dado-left-${i}`)));
  });

  describe("set back from the front", () => {
    // Benchmark job 6: shelves 240 deep in a cabinet 250 deep.
    const JOB = { height: 900, depth: 250, thickness: 18, shelfWidth: 764, dadoDepth: 6, shelfCount: 2 };
    const at = (s: ReturnType<typeof build>, key: string) => size(keyed(s, key));

    test("the shelves are that much shallower, the top and bottom are not", () => {
      const s = build("cabinet-shelf", { ...JOB, shelfSetback: 10 });
      expect([at(s, "shelf-1").w, at(s, "shelf-1").h]).toEqual([776, 240]);
      expect(at(s, "shelf-2").h).toBe(240);
      expect(at(s, "panel-bottom").h).toBe(250);
      expect(at(s, "panel-top").h).toBe(250);
      expect(at(s, "side-left").w).toBe(250);
      expect(s.noteMessages.find((n) => n.key === "shelfSetback")?.text).toContain("240");
    });

    test("a slot starts at its shelf's front edge and runs out at the back", () => {
      const s = build("cabinet-shelf", { ...JOB, shelfSetback: 10, blindDado: 0 });
      const side = at(s, "side-left");
      const slot = at(s, "dado-left-1");
      expect(slot.x - side.x).toBe(10);
      expect(slot.x + slot.w).toBe(side.x + 250);
      expect(at(s, "dado-left-0").x - side.x, "the bottom's runs the whole depth").toBe(0);
    });

    test("a blind slot's inset is measured from the shelf, not from the side", () => {
      const s = build("cabinet-shelf", { ...JOB, shelfSetback: 10, blindDado: 1, blindInset: 15 });
      const side = at(s, "side-left");
      expect(at(s, "dado-left-1").x - side.x).toBe(25);
      expect(at(s, "dado-left-0").x - side.x).toBe(15);
    });

    test("on a mirrored right side it is the other edge that stands back", () => {
      const s = build("cabinet-shelf", { ...JOB, shelfSetback: 10, blindDado: 0, shelfPlacement: 1 });
      const side = at(s, "side-right");
      const slot = at(s, "dado-right-1");
      expect(slot.x).toBe(side.x);
      expect(side.x + side.w - (slot.x + slot.w)).toBe(10);
    });

    test("a deeper cabinet keeps the setback, so its shelves get deeper too", () => {
      const s = build("cabinet-shelf", { ...JOB, depth: 400, shelfSetback: 10 });
      expect(at(s, "shelf-1").h).toBe(390);
    });

    test("none is the cabinet drawn before there was a setting", () => {
      const s = build("cabinet-shelf", JOB);
      expect(at(s, "shelf-1").h).toBe(250);
      expect(s.noteMessages.some((n) => n.key === "shelfSetback")).toBe(false);
    });

    test("more than the cabinet has room for still leaves a shelf", () => {
      const s = build("cabinet-shelf", { ...JOB, shelfSetback: 1000 });
      expect(at(s, "shelf-1").h).toBe(62.5);
      expect(at(s, "dado-left-1").w).toBeGreaterThan(18);
    });
  });

  test("shelves on top of each other are said, not drawn in silence", () => {
    const keys = (p: Record<string, number>) =>
      build("cabinet-shelf", { shelfPlacement: 1, ...p }).noteMessages.map((n) => n.key);
    expect(keys({ shelfAt1: 200, shelfAt2: 210 })).toContain("shelfOverlap");
    expect(keys({ shelfAt1: 200, shelfAt2: 400 })).not.toContain("shelfOverlap");
  });
});

describe("parameters a generator has gained", () => {
  test("a headless caller is told about every field, not only the first screen's", () => {
    const all = allParams(blank(), GENERATORS["spoilboard-grid"]).map((p) => p.name);
    for (const n of ["holeDiameter", "tSlotLayout", "tSlotSpacing", "tSlotInset", "tSlotDepth"])
      expect(all).toContain(n);
  });

  test("an older file that lacks them does not rebuild as it opens", () => {
    const doc = blank(600, 400);
    const { feature } = runGenerator(doc, GENERATORS["finger-box"], { thickness: 18 }, {
      paramExprs: { thickness: "stock" },
    });
    delete feature.params.sizeMode; // as saved before the question existed
    expect(isFeatureStale(doc, feature)).toBe(false);
    // Control: the check still sees a real change.
    doc.stockThickness = 12;
    expect(isFeatureStale(doc, feature)).toBe(true);
  });

  test("an older box rebuilt keeps its size: outside for this one, inside for the sliding lid", () => {
    expect(build("finger-box", {}).params.find((p) => p.name === "sizeMode")?.value).toBe(0);
    expect(build("sliding-box", {}).params.find((p) => p.name === "sizeMode")?.value).toBe(1);
  });
});

// ---------------------------------------------------------------- the dialog

function open(doc: CADDocument, id: string, extra: Partial<Parameters<typeof openGeneratorDialog>[0]> = {}) {
  openGeneratorDialog({ doc, pushHistory: () => {}, solve: () => {}, gen: GENERATORS[id], ...extra });
  return [...document.querySelectorAll<HTMLElement>(".tp-dialog")].pop()!;
}
const apply = (d: HTMLElement) => d.querySelector<HTMLButtonElement>(".tp-apply-btn")!.click();
function insert(doc: CADDocument, id: string): void {
  apply(open(doc, id));
}
const labels = (d: HTMLElement) =>
  [...d.querySelectorAll<HTMLElement>(".gen-fields .tp-field label")].map((l) => l.textContent ?? "");
function field(d: HTMLElement, label: string): HTMLInputElement | HTMLSelectElement {
  const row = [...d.querySelectorAll(".tp-field")].find((r) =>
    r.querySelector("label")?.textContent?.startsWith(label),
  );
  if (!row) throw new Error(`no field "${label}" among ${labels(d).join(" | ")}`);
  return row.querySelector<HTMLInputElement | HTMLSelectElement>("input, select")!;
}
function set(d: HTMLElement, label: string, value: string): void {
  const f = field(d, label);
  f.value = value;
  f.dispatchEvent(new Event("input", { bubbles: true }));
}
const settle = () => vi.advanceTimersByTime(200);

describe("the dialog asks a question once it applies", () => {
  test("T-track fields appear with a track, in the generator's order, and go with it", () => {
    vi.useFakeTimers();
    const d = open(blank(), "spoilboard-grid");
    const before = labels(d);
    expect(before.some((l) => l.startsWith("T-tracks run"))).toBe(false);

    const width = field(d, "T-track slot width");
    width.focus();
    set(d, "T-track slot width", "19");
    settle();
    expect(document.activeElement, "the field being typed in keeps its focus").toBe(width);
    const at = labels(d).findIndex((l) => l.startsWith("T-track slot width"));
    expect(labels(d).slice(at + 1).map((l) => l.replace(/ \(.*/, ""))).toEqual([
      "T-tracks run",
      "T-track spacing",
      "T-track depth",
      "T-track ends",
    ]);

    set(d, "T-tracks run", "2");
    settle();
    expect(() => field(d, "Edge to T-track centre")).not.toThrow();
    expect(() => field(d, "T-track spacing")).toThrow();

    set(d, "T-track slot width", "0");
    settle();
    expect(labels(d)).toEqual(before);
  });

  test("a field that comes back still holds what was typed", () => {
    vi.useFakeTimers();
    const d = open(blank(), "spoilboard-grid");
    set(d, "T-track slot width", "19");
    settle();
    set(d, "T-track depth", "9.5");
    set(d, "T-track slot width", "0");
    settle();
    set(d, "T-track slot width", "19");
    settle();
    expect(field(d, "T-track depth").value).toBe("9.5");
  });

  test("Insert straight after a choice still uses the fields it brings", () => {
    vi.useFakeTimers();
    const doc = blank();
    const d = open(doc, "spoilboard-grid");
    set(d, "T-track slot width", "19");
    apply(d); // before the pause that redraws the form
    expect(doc.features[0].params).toMatchObject({ tSlotWidth: 19, tSlotLayout: 0, tSlotSpacing: 100 });
  });

  test("a field that no longer applies cannot hold up Insert", () => {
    vi.useFakeTimers();
    const doc = blank();
    const d = open(doc, "spoilboard-grid");
    set(d, "T-track slot width", "19");
    settle();
    set(d, "T-track depth", "nonsense");
    apply(d);
    expect(doc.features, "control: it does while it applies").toHaveLength(0);
    set(d, "T-track slot width", "0");
    apply(d);
    expect(doc.features).toHaveLength(1);
  });

  test("shelf heights nobody has typed follow the cabinet; a typed one stays", () => {
    vi.useFakeTimers();
    const doc = blank(1500, 1200);
    const d = open(doc, "cabinet-shelf");
    set(d, "Shelf heights", "1");
    settle();
    const second = field(d, "Shelf 2:").value;
    set(d, "Shelf 1:", "150");
    set(d, "Side panel height", "900");
    settle();
    expect(field(d, "Shelf 1:").value).toBe("150");
    expect(Number(field(d, "Shelf 2:").value)).toBeGreaterThan(Number(second));
    apply(d);
    const p = doc.features[0].params;
    expect(p.shelfAt1).toBe(150);
    expect(p.shelfAt2).toBeCloseTo(18 + (2 * (900 - 36)) / 3, 6);
  });

  test("Edit… shows the stored answers, and keeps one that equals the default", () => {
    vi.useFakeTimers();
    const doc = blank(1500, 1200);
    const { feature } = runGenerator(doc, GENERATORS["cabinet-shelf"], {
      shelfPlacement: 1,
      shelfAt1: 206, // what even spacing gives at 600 high
      shelfAt2: 500,
    });
    const d = open(doc, "cabinet-shelf", { editFeatureId: feature.id });
    expect(field(d, "Shelf 2:").value).toBe("500.00");
    set(d, "Side panel height", "900");
    settle();
    apply(d);
    expect(doc.features[0].params).toMatchObject({ height: 900, shelfAt1: 206, shelfAt2: 500 });
  });
});

describe("where the dialog says the part will go", () => {
  /** Lower-left corners, rounded, in no particular order. */
  const corners = (polys: { x: number; y: number }[][]) =>
    polys
      .map((p) => `${Math.min(...p.map((q) => q.x)).toFixed(1)},${Math.min(...p.map((q) => q.y)).toFixed(1)}`)
      .sort();

  test("the outline shown on the canvas is where Insert puts each part", () => {
    vi.useFakeTimers();
    const doc = blank(600, 400);
    doc.stockThickness = 17.6;
    let shown: string[] = [];
    let drawn = 0;
    const d = open(doc, "finger-box", {
      onPreview: (p) => {
        if (!p) return;
        drawn++;
        shown = corners(p.flatMap((s) => ("points" in s ? [s.points] : [])));
      },
    });
    set(d, "Length", "200");
    set(d, "Width", "150");
    set(d, "Height", "100");
    settle();
    expect(drawn, "control: a preview was drawn").toBeGreaterThan(0);
    apply(d);
    const ids = doc.groups[0].entityIds;
    const put = corners(
      ids.map((id) => doc.entities.find((e) => e.id === id)!.pickablePoints().map((q) => q.pos)),
    );
    expect(shown.length).toBe(put.length);
    expect(shown).toEqual(put);
    // Control: the parts were placed one by one, not as the generator's column.
    const left = ["front-wall", "back-wall", "left-wall", "right-wall"].map((k) =>
      size(doc.entities.find((e) => e.id === doc.features[0].keyIds![k])!).x.toFixed(2),
    );
    expect(new Set(left).size).toBeGreaterThan(1);
  });

  test("Insert names the parts only when they do not fit", () => {
    const report = (w: number, h: number) => {
      const doc = blank(w, h);
      const got: string[][][] = [];
      apply(open(doc, "finger-box", { onInserted: (off) => got.push(off) }));
      expect(got).toHaveLength(1);
      return got[0];
    };
    expect(report(1400, 1200)).toEqual([]);
    expect(report(150, 100)).toHaveLength(5);
  });
});
