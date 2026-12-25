// @vitest-environment happy-dom
/**
 * Localization of the pre-flight linter's findings (src/ui/lintMessages.ts).
 *
 * Two layers, same split as test/i18n.test.ts's "generator notes":
 *  - coverage — every lookup key a finding can resolve to (`i18nKey` when set,
 *    else `code`) exists with real text in en/fr/zh. Found by SCANNING the
 *    source, not a hand-kept list: a code with several English shapes (e.g.
 *    `fixture-collision`) sets `i18nKey` from a literal-string ternary rather
 *    than a single fixed value, and this walks that ternary for every branch.
 *    That's also why `cam/lint.ts`'s `air-cut` finding builds its key from a
 *    ternary now, not a `` `air-cut-${a}-${b}` `` template: a template's
 *    branches don't exist as text anywhere for a scan to find, only the four
 *    strings it could assemble at runtime — the same reasoning
 *    `opTypeInfo.ts` gives for why its own table is keyed the way it is.
 *    Missing one here is a silent English fallback, not a crash — lower
 *    stakes than the exhaustiveness that file guards against — but still
 *    worth catching before a user does.
 *  - wiring — real findings from real checks, round-tripped through
 *    `lintMessage()`: English must still say what `finding.message` says (the
 *    params carry the actual numbers), and French/Chinese must differ from
 *    both the English and the raw key.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildLintContext, lintDocumentFast, lintGCode, type LintContext } from "../src/cam/lint";
import { generateGCode } from "../src/cam/gcode";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RasterImageEntity, RectEntity } from "../src/model/entities";
import { setLocaleSetting, t, tPlural } from "../src/i18n";
import { en } from "../src/i18n/locales/en";
import { es } from "../src/i18n/locales/es";
import { fr } from "../src/i18n/locales/fr";
import { zh } from "../src/i18n/locales/zh";
import { lintMessage } from "../src/ui/lintMessages";

const LINT_SOURCE_FILES = [
  "src/cam/lint.ts",
  "src/cam/machinability.ts",
  "src/cam/threadLint.ts",
  "src/cam/laser/laserLinter.ts",
  "src/cam/tufting/tuftLint.ts",
];

/**
 * The `lintFindings` keys a finding can resolve to, split in two:
 *  - `resolvableKeys` — every literal a `lintMessage()` lookup can actually
 *    ask for. That's every literal reachable from an `i18nKey` assignment
 *    (plain `i18nKey: "…"`, or a multi-branch `i18nKey = a ? "…" : b`, as an
 *    object field or a `const` used later via the `i18nKey,` shorthand), plus
 *    every bare `code: "…"` that EVER appears without an `i18nKey` alongside
 *    it — because that's the one that falls through to `lintMessages.ts`'s
 *    `f.i18nKey ?? f.code` default.
 *  - `variantOnlyCodes` — a `code` that appears only ever paired with an
 *    `i18nKey` (e.g. `fixture-collision`), so the bare code is never the
 *    lookup key and needs no `lintFindings` entry of its own — its variants
 *    already are in `resolvableKeys`.
 *
 * This is exact, not a heuristic, for the same reason `test/i18n.test.ts`'s
 * generatorNotes scan is: `i18nKey` is always literal strings, never a
 * template interpolation (`cam/lint.ts`'s `air-cut` finding was rewritten to
 * this convention for exactly this reason — see its comment) — so "every
 * quoted string between `i18nKey` and the next `,`/`;`" is a complete list of
 * what a real finding, at runtime, could ask this file for.
 *
 * A THIRD set, `itemKeys`, covers `LintFinding.items`/`extraItems`: a finding
 * that aggregates a variable-length list of sub-problems (relief-pass-mismatch,
 * relief-engagement, profile-collision, unreachable-features' `extra`) pushes
 * `{ key: "…", params }` objects rather than setting `code`/`i18nKey`, so those
 * live under `lintFindings._items` instead — every `key: "…"` literal in these
 * files names one.
 */
function scanLintSource(): {
  resolvableKeys: Set<string>;
  variantOnlyCodes: Set<string>;
  itemKeys: Set<string>;
} {
  const resolvableKeys = new Set<string>();
  const itemKeys = new Set<string>();
  const codeHasVariant = new Map<string, boolean[]>();
  for (const f of LINT_SOURCE_FILES) {
    const src = readFileSync(f, "utf8");
    // Bounded by the NEXT `code:` (or EOF), not by `message:` — a finding's
    // own field order isn't a contract this scan should have to depend on.
    for (const m of src.matchAll(/\bcode:\s*"([a-z-]+)"([\s\S]*?)(?=\bcode:\s*"[a-z-]+"|$)/g)) {
      const [, code, between] = m;
      const hasVariant = /\bi18nKey\b/.test(between);
      const flags = codeHasVariant.get(code) ?? [];
      flags.push(hasVariant);
      codeHasVariant.set(code, flags);
      if (!hasVariant) resolvableKeys.add(code);
    }
    for (const m of src.matchAll(/\bi18nKey\s*[:=]\s*([\s\S]*?)[,;]\s*\n/g)) {
      // Strip `=== "x"` / `== "x"` first: a ternary's CONDITION can itself
      // compare against a string literal (`tight === "inverted"`, in
      // machinability.ts), and that literal is not one of the key's possible
      // values — only what's on the `?`/`:` branches is.
      const branchesOnly = m[1].replace(/={2,3}\s*"[a-z-]+"/g, "");
      for (const lit of branchesOnly.matchAll(/"([a-z-]+)"/g)) resolvableKeys.add(lit[1]);
    }
    for (const m of src.matchAll(/\bkey:\s*"([a-z-]+)"/g)) itemKeys.add(m[1]);
  }
  const variantOnlyCodes = new Set(
    [...codeHasVariant].filter(([, flags]) => flags.length > 0 && flags.every(Boolean)).map(([c]) => c),
  );
  return { resolvableKeys, variantOnlyCodes, itemKeys };
}

const {
  resolvableKeys: LINT_KEY_SET,
  variantOnlyCodes: VARIANT_ONLY_CODES,
  itemKeys: ITEM_KEY_SET,
} = scanLintSource();
const LINT_KEYS = [...LINT_KEY_SET];
const ITEM_KEYS = [...ITEM_KEY_SET];

describe("lintFindings coverage: every key resolves in every language", () => {
  it("control: the scan found every code, not an empty or trivial set", () => {
    expect(LINT_KEYS.length).toBeGreaterThan(40);
    // A handful of known members, so a regex that silently stopped matching
    // (a syntax change the pattern doesn't expect) fails loud, not quiet.
    for (const known of [
      "rapid-through-stock",
      "fixture-collision-both",
      "air-cut-whole-named",
      "unreachable-features-dead",
      "laser-bed-overtravel",
    ]) {
      expect(LINT_KEYS, known).toContain(known);
    }
  });

  it("a variant-only code is NEVER also used bare — the exemption actually holds", () => {
    // If a future finding reuses e.g. "fixture-collision" without an
    // i18nKey, this is what catches it: that occurrence has no variant, so
    // scanLintSource would already have added the bare code to
    // resolvableKeys, and required a `lintFindings.fixture-collision` entry
    // no dictionary has. Restated here as its own assertion so the reason a
    // coverage failure appeared is legible without re-deriving the scan.
    expect(VARIANT_ONLY_CODES.size).toBeGreaterThan(0);
    for (const code of VARIANT_ONLY_CODES) {
      expect(LINT_KEYS, code).not.toContain(code);
    }
  });

  it("control: the scan found the itemized sub-problem keys too", () => {
    expect(ITEM_KEYS.length).toBeGreaterThanOrEqual(8);
    for (const known of ["profile-collision-item", "unreachable-dead-count"]) {
      expect(ITEM_KEYS, known).toContain(known);
    }
  });

  for (const dict of [
    ["en", en],
    ["es", es],
    ["fr", fr],
    ["zh", zh],
  ] as const) {
    const [name, d] = dict;
    it(`${name}: every lintFindings key has real text`, () => {
      const lf = d.lintFindings as unknown as Record<string, unknown>;
      for (const key of LINT_KEYS) {
        const node = lf[key];
        expect(node, `${name}.lintFindings.${key}`).toBeTruthy();
        const text = typeof node === "string" ? node : (node as { one?: string; other: string }).other;
        expect(typeof text, `${name}.lintFindings.${key}`).toBe("string");
        expect((text as string).length, `${name}.lintFindings.${key}`).toBeGreaterThan(10);
      }
    });

    it(`${name}: every itemized sub-problem key has real text under _items`, () => {
      const items = (d.lintFindings as unknown as { _items: Record<string, unknown> })._items;
      expect(items, `${name}.lintFindings._items`).toBeTruthy();
      for (const key of ITEM_KEYS) {
        const node = items[key];
        expect(node, `${name}.lintFindings._items.${key}`).toBeTruthy();
        const text = typeof node === "string" ? node : (node as { one?: string; other: string }).other;
        expect(typeof text, `${name}.lintFindings._items.${key}`).toBe("string");
        expect((text as string).length, `${name}.lintFindings._items.${key}`).toBeGreaterThan(5);
      }
    });
  }

  it("the two cross-cutting plural helpers exist in every language", () => {
    for (const [name, d] of [
      ["en", en],
      ["es", es],
      ["fr", fr],
      ["zh", zh],
    ] as const) {
      const lf = d.lintFindings as unknown as Record<string, { other: string }>;
      expect(lf._toolpathNoun?.other, name).toBeTruthy();
      expect(lf._toolpathWillCut?.other, name).toBeTruthy();
    }
  });
});

describe("lintMessage(): real findings, round-tripped through the dictionary", () => {
  const CTX: LintContext = {
    bounds: { xMin: 0, xMax: 100, yMin: 0, yMax: 80 },
    zTop: 0,
    zBottom: -10,
    machineKind: "mill",
  };

  it("falls back to the English message when a finding has no localized entry", () => {
    setLocaleSetting("fr");
    const finding = { code: "not-a-real-code", severity: "warning" as const, message: "raw English text" };
    expect(lintMessage(finding)).toBe("raw English text");
    setLocaleSetting("en");
  });

  /** Two relief ops on the same image, so a depth or Invert mismatch is isolated. */
  function reliefPair(over: Partial<CAMOperation> = {}): CADDocument {
    const doc = new CADDocument({ width: 100, height: 80 });
    const img = doc.add(new RasterImageEntity("img-x", { x: 10, y: 10 }, 40, 40, 0));
    const base: CAMOperation = {
      id: "r",
      name: "Rough",
      type: "relief-rough",
      entityIds: [img.id],
      side: "outside",
      toolType: "end-mill",
      toolNumber: 1,
      diameter: 6,
      feedrate: 1500,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: 5,
      depth: -8,
      stepdown: 2,
      stepover: 0.4,
      finishAllowance: 0.5,
    };
    doc.operations.push(base, {
      ...base,
      id: "f",
      name: "Finish",
      type: "engrave",
      toolType: "ball-nose",
      diameter: 3,
      ...over,
    });
    return doc;
  }

  it("relief-pass-mismatch: an itemized sub-problem carries its numbers into every language", () => {
    const doc = reliefPair({ depth: -12 });
    const finding = lintGCode("G0 Z5", buildLintContext(doc)).find((f) => f.code === "relief-pass-mismatch");
    expect(finding).toBeTruthy();
    if (!finding) return;
    expect(finding.items?.length).toBe(1);

    for (const loc of ["en", "es", "fr", "zh-CN"] as const) {
      setLocaleSetting(loc);
      const text = lintMessage(finding);
      expect(text, loc).toContain("8"); // rough depth
      expect(text, loc).toContain("12"); // finish depth
      // The itemized clause must actually be present, not dropped or left as
      // a raw dictionary key, in every language.
      expect(text, loc).not.toContain("_items");
    }
    setLocaleSetting("es");
    expect(lintMessage(finding)).not.toBe(finding.message);
    setLocaleSetting("fr");
    expect(lintMessage(finding)).not.toBe(finding.message);
    setLocaleSetting("en");
  });

  it("relief-pass-mismatch: TWO itemized sub-problems both survive translation, joined", () => {
    // Depth AND Invert disagree at once, so `items` has two independently
    // localized entries that must both appear in the joined result.
    const doc = reliefPair({ depth: -12, rasterInvert: true });
    const finding = lintGCode("G0 Z5", buildLintContext(doc)).find((f) => f.code === "relief-pass-mismatch");
    expect(finding).toBeTruthy();
    if (!finding) return;
    expect(finding.items?.length).toBe(2);

    setLocaleSetting("es");
    const es_ = lintMessage(finding);
    expect(es_).toContain("12");
    expect(es_).toContain("Invertir");
    expect(es_).toContain("; "); // both items joined, not one overwriting the other

    setLocaleSetting("fr");
    const fr_ = lintMessage(finding);
    expect(fr_).toContain("12");
    expect(fr_).toContain("Inverser");
    expect(fr_).toContain("; "); // both items joined, not one overwriting the other

    setLocaleSetting("zh-CN");
    const zh_ = lintMessage(finding);
    expect(zh_).toContain("12");
    expect(zh_).toContain("反相");
    setLocaleSetting("en");
  });

  it("profile-collision: the itemized clause and its dedup both survive translation", () => {
    const doc = new CADDocument({ width: 100, height: 80 });
    doc.stockThickness = 10;
    const a = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 30, y: 30 }));
    doc.add(new RectEntity({ x: 31, y: 10 }, { x: 50, y: 30 })); // 1mm away — the victim
    doc.operations = [
      {
        id: "o1",
        name: "cutout",
        type: "profile",
        entityIds: [a.id],
        side: "outside",
        toolType: "end-mill",
        toolNumber: 1,
        diameter: 6, // 3mm reach each side — well past the 1mm gap to `b`
        feedrate: 1000,
        plungeRate: 300,
        spindleSpeed: 18000,
        safeZ: 5,
        depth: -3,
        stepdown: 1,
        stepover: 0.4,
      },
    ];
    const finding = lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc)).find(
      (f) => f.code === "profile-collision",
    );
    expect(finding).toBeTruthy();
    if (!finding) return;
    expect(finding.items?.length).toBeGreaterThan(0);

    for (const loc of ["en", "es", "fr", "zh-CN"] as const) {
      setLocaleSetting(loc);
      expect(lintMessage(finding), loc).not.toContain("_items");
    }
    setLocaleSetting("es");
    expect(lintMessage(finding)).not.toBe(finding.message);
    setLocaleSetting("zh-CN");
    expect(lintMessage(finding)).not.toBe(finding.message);
    setLocaleSetting("en");
  });

  it("rapid-through-stock: EN keeps the numbers, ES/FR/ZH actually translate", () => {
    const g = ["G0 Z5", "G1 Z-3 F300", "G0 X10 Y10", "G0 Z5"].join("\n");
    const finding = lintGCode(g, CTX).find((f) => f.code === "rapid-through-stock");
    expect(finding).toBeTruthy();
    if (!finding) return;

    setLocaleSetting("en");
    const enText = lintMessage(finding);
    expect(enText).toContain("1"); // count
    expect(enText).not.toBe(finding.code);

    setLocaleSetting("es");
    const esText = lintMessage(finding);
    expect(esText).not.toBe(enText);
    expect(esText).toContain("material");

    setLocaleSetting("fr");
    const frText = lintMessage(finding);
    expect(frText).not.toBe(enText);
    expect(frText).toContain("brut"); // "stock" — established glossary term

    setLocaleSetting("zh-CN");
    const zhText = lintMessage(finding);
    expect(zhText).not.toBe(enText);
    expect(zhText).toContain("毛坯");

    setLocaleSetting("en");
  });

  it("out-of-bounds: the coordinates survive translation intact", () => {
    const g = ["G0 Z5", "G0 X120 Y10", "G1 Z-3 F300"].join("\n");
    const finding = lintGCode(g, CTX).find((f) => f.code === "out-of-bounds");
    expect(finding).toBeTruthy();
    if (!finding) return;

    for (const loc of ["en", "es", "fr", "zh-CN"] as const) {
      setLocaleSetting(loc);
      expect(lintMessage(finding), loc).toContain("120");
    }
    setLocaleSetting("en");
  });

  /** Two profile ops on the same rect, so only the TOOL differs between them. */
  function twoOpDoc(a: Partial<CAMOperation>, b: Partial<CAMOperation>): CADDocument {
    const doc = new CADDocument({ width: 100, height: 80 });
    doc.stockThickness = 10;
    const r = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 60, y: 50 }));
    const base: CAMOperation = {
      id: "o1",
      name: "one",
      type: "profile",
      entityIds: [r.id],
      side: "outside",
      toolType: "end-mill",
      toolNumber: 1,
      diameter: 6,
      feedrate: 1000,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: 5,
      depth: -2,
      stepdown: 1,
      stepover: 0.4,
    };
    doc.operations = [
      { ...base, ...a },
      { ...base, id: "o2", name: "two", ...b },
    ];
    return doc;
  }

  it("tool-number-collision: the tool list survives, and FR/ZH differ from EN", () => {
    const doc = twoOpDoc({ toolType: "end-mill", diameter: 6 }, { toolType: "ball-nose", diameter: 6 });
    const finding = lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc)).find(
      (f) => f.code === "tool-number-collision",
    );
    expect(finding).toBeTruthy();
    if (!finding) return;

    setLocaleSetting("en");
    const enText = lintMessage(finding);
    expect(enText).toContain("T1");
    expect(enText).toContain("end-mill");

    setLocaleSetting("es");
    expect(lintMessage(finding)).not.toBe(enText);
    setLocaleSetting("fr");
    expect(lintMessage(finding)).not.toBe(enText);
    setLocaleSetting("zh-CN");
    expect(lintMessage(finding)).not.toBe(enText);
    setLocaleSetting("en");
  });

  it("hidden-geometry: two independent plurals (objects, toolpaths) both resolve", () => {
    const doc = new CADDocument({ width: 100, height: 80 });
    doc.stockThickness = 10;
    const r = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 60, y: 50 }));
    r.visible = false;
    doc.operations = [
      {
        id: "o1",
        name: "profile 1",
        type: "profile",
        entityIds: [r.id],
        side: "outside",
        toolType: "end-mill",
        toolNumber: 1,
        diameter: 6,
        feedrate: 1000,
        plungeRate: 300,
        spindleSpeed: 18000,
        safeZ: 5,
        depth: -2,
        stepdown: 1,
        stepover: 0.4,
      },
    ];
    const finding = lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc)).find(
      (f) => f.code === "hidden-geometry",
    );
    expect(finding).toBeTruthy();
    if (!finding) return;

    // English can legitimately round-trip to the exact same sentence
    // `finding.message` already has — that's a GOOD sign, not a gap — so only
    // French and Chinese are asserted to actually differ from it.
    for (const loc of ["en", "es", "fr", "zh-CN"] as const) {
      setLocaleSetting(loc);
      const text = lintMessage(finding);
      if (loc !== "en") expect(text, loc).not.toBe(finding.message);
      expect(text, loc).toContain("1"); // one hidden object
    }
    setLocaleSetting("en");
  });

  it("pocket-nested-outline: the name and the count survive, and the plural form follows the count", () => {
    const build = (inner: number) => {
      const doc = new CADDocument({ width: 200, height: 150 });
      doc.stockThickness = 12;
      const rect = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 90, y: 60 }));
      const ids = [rect.id];
      for (let i = 0; i < inner; i++) ids.push(doc.add(new CircleEntity({ x: 30 + i * 20, y: 35 }, 4)).id);
      doc.operations = [
        {
          id: "p1",
          name: "Tray pocket",
          type: "pocket",
          entityIds: ids,
          side: "inside",
          toolType: "end-mill",
          toolNumber: 1,
          diameter: 6,
          feedrate: 1000,
          plungeRate: 300,
          spindleSpeed: 18000,
          safeZ: 5,
          depth: -6,
          stepdown: 1.5,
          stepover: 0.4,
        },
      ];
      return lintDocumentFast(buildLintContext(doc)).find((f) => f.code === "pocket-nested-outline");
    };
    const one = build(1);
    const two = build(2);
    expect(one && two).toBeTruthy();
    if (!one || !two) return;

    setLocaleSetting("en");
    // English round-trips to exactly what the checker wrote, in both plural forms.
    expect(lintMessage(one)).toBe(one.message);
    expect(lintMessage(two)).toBe(two.message);
    expect(lintMessage(one)).toContain("lies inside another picked outline");
    expect(lintMessage(two)).toContain("2 picked outlines lie inside");

    for (const loc of ["es", "fr", "zh-CN"] as const) {
      setLocaleSetting(loc);
      const a = lintMessage(one);
      const b = lintMessage(two);
      expect(a, loc).not.toBe(one.message);
      expect(a, loc).toContain("Tray pocket");
      expect(b, loc).toContain("Tray pocket");
      expect(b, loc).toContain("2");
      expect(a, `${loc}: singular and plural are different sentences`).not.toBe(b);
    }
    setLocaleSetting("en");
  });

  it("drill-size-mismatch: the name, tool and sizes survive, and the plural form follows the count", () => {
    const build = (diameters: number[]) => {
      const doc = new CADDocument({ width: 200, height: 150 });
      doc.stockThickness = 12;
      const ids = diameters.map((d, i) => doc.add(new CircleEntity({ x: 30 + i * 30, y: 60 }, d / 2)).id);
      doc.operations = [
        {
          id: "d1",
          name: "Ring drill",
          type: "drill",
          entityIds: ids,
          side: "inside",
          toolType: "end-mill",
          toolNumber: 1,
          diameter: 6,
          feedrate: 1000,
          plungeRate: 300,
          spindleSpeed: 18000,
          safeZ: 5,
          depth: -12,
          stepdown: 1.5,
          stepover: 0.4,
        },
      ];
      return lintDocumentFast(buildLintContext(doc)).find((f) => f.code === "drill-size-mismatch");
    };
    const one = build([10]);
    const two = build([8, 10]);
    expect(one && two).toBeTruthy();
    if (!one || !two) return;

    setLocaleSetting("en");
    expect(lintMessage(one)).toBe(one.message);
    expect(lintMessage(two)).toBe(two.message);
    expect(lintMessage(one)).toContain("1 picked circle is ⌀10mm");
    expect(lintMessage(two)).toContain("2 picked circles (⌀8mm, ⌀10mm)");

    for (const loc of ["es", "fr", "zh-CN"] as const) {
      setLocaleSetting(loc);
      const a = lintMessage(one);
      const b = lintMessage(two);
      expect(a, loc).not.toBe(one.message);
      for (const text of [a, b]) {
        expect(text, loc).toContain("Ring drill");
        expect(text, loc).toContain("⌀6mm");
      }
      expect(a, loc).toContain("⌀10mm");
      expect(b, loc).toContain("⌀8mm, ⌀10mm");
      expect(a, `${loc}: singular and plural are different sentences`).not.toBe(b);
    }
    setLocaleSetting("en");
  });

  it("profile-outside-hole: the name and what the holes sit in survive, and the plural follows the count", () => {
    const build = (holes: number) => {
      const doc = new CADDocument({ width: 400, height: 400 });
      doc.stockThickness = 12;
      const plate = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 120, y: 100 }));
      const ids = [plate.id];
      for (let i = 0; i < holes; i++) ids.push(doc.add(new CircleEntity({ x: 50 + i * 40, y: 60 }, 5)).id);
      doc.operations = [
        {
          id: "h1",
          name: "Plate cut",
          type: "profile",
          entityIds: ids,
          side: "outside",
          toolType: "end-mill",
          toolNumber: 1,
          diameter: 6,
          feedrate: 1000,
          plungeRate: 300,
          spindleSpeed: 18000,
          safeZ: 5,
          depth: -3,
          stepdown: 1.5,
          stepover: 0.4,
        },
      ];
      return lintDocumentFast(buildLintContext(doc)).find((x) => x.code === "profile-outside-hole");
    };
    const one = build(1);
    const two = build(2);
    expect(one && two).toBeTruthy();
    if (!one || !two) return;

    setLocaleSetting("en");
    expect(lintMessage(one)).toBe(one.message);
    expect(lintMessage(two)).toBe(two.message);
    expect(lintMessage(one)).toContain("1 picked shape sits inside rectangle");
    expect(lintMessage(two)).toContain("2 picked shapes sit inside rectangle");

    for (const loc of ["es", "fr", "zh-CN"] as const) {
      setLocaleSetting(loc);
      const a = lintMessage(one);
      const b = lintMessage(two);
      expect(a, loc).not.toBe(one.message);
      for (const text of [a, b]) {
        expect(text, loc).toContain("Plate cut");
        expect(text, loc).toContain("rectangle");
      }
      expect(a, `${loc}: singular and plural are different sentences`).not.toBe(b);
      // The way out names the control as this language's dialog labels it.
      const profileInside = { es: "Perfil (interior)", fr: "Contour (intérieur)", "zh-CN": "轮廓 (内侧)" }[loc];
      expect(a, loc).toContain(profileInside);
    }
    setLocaleSetting("en");
  });

  it("rotary-wrap-overlap: the toolpath name and every number survive the round trip", () => {
    const doc = new CADDocument({ width: 200, height: Math.PI * 50 });
    doc.machineKind = "mill-rotary";
    doc.stockThickness = 10;
    doc.rotary = { axisWord: "A", diameter: 50, wrapAxis: "y" };
    const rect = doc.add(new RectEntity({ x: 20, y: 10 }, { x: 120, y: 190 }));
    doc.operations = [
      {
        id: "r1",
        name: "Label round the bar",
        type: "profile",
        entityIds: [rect.id],
        side: "outside",
        toolType: "end-mill",
        toolNumber: 1,
        diameter: 6,
        feedrate: 1000,
        plungeRate: 300,
        spindleSpeed: 18000,
        safeZ: 5,
        depth: -3,
        stepdown: 1.5,
        stepover: 0.4,
      },
    ];
    const f = lintDocumentFast(buildLintContext(doc)).find((x) => x.code === "rotary-wrap-overlap");
    expect(f).toBeTruthy();
    if (!f) return;

    setLocaleSetting("en");
    expect(lintMessage(f)).toBe(f.message);

    for (const loc of ["es", "fr", "zh-CN"] as const) {
      setLocaleSetting(loc);
      const text = lintMessage(f);
      expect(text, loc).not.toBe(f.message);
      for (const piece of ["Label round the bar", "180", "157.08", "50"]) {
        expect(text, `${loc}: ${piece}`).toContain(piece);
      }
      expect(text, `${loc}: the degrees`).toContain(String(f.params?.deg));
    }
    setLocaleSetting("en");
  });
});

describe("tPlural direct on a multi-count lintFindings key (sanity check on the mechanism)", () => {
  it("_toolpathNoun and _toolpathWillCut select the right form per language", () => {
    setLocaleSetting("en");
    expect(tPlural("lintFindings._toolpathNoun", 1)).toBe("toolpath");
    expect(tPlural("lintFindings._toolpathNoun", 2)).toBe("toolpaths");
    expect(tPlural("lintFindings._toolpathWillCut", 1)).toBe("will cut");

    setLocaleSetting("es");
    expect(tPlural("lintFindings._toolpathNoun", 1)).toBe("trayectoria");
    expect(tPlural("lintFindings._toolpathNoun", 2)).toBe("trayectorias");
    expect(tPlural("lintFindings._toolpathWillCut", 1)).toBe("cortará");
    expect(tPlural("lintFindings._toolpathWillCut", 2)).toBe("cortarán");

    setLocaleSetting("fr");
    expect(tPlural("lintFindings._toolpathNoun", 1)).toBe("trajectoire");
    expect(tPlural("lintFindings._toolpathNoun", 2)).toBe("trajectoires");
    expect(tPlural("lintFindings._toolpathWillCut", 1)).toBe("va couper");
    expect(tPlural("lintFindings._toolpathWillCut", 2)).toBe("vont couper");

    setLocaleSetting("zh-CN");
    expect(tPlural("lintFindings._toolpathNoun", 1)).toBe("刀路");
    expect(tPlural("lintFindings._toolpathWillCut", 5)).toBe("将切削");

    setLocaleSetting("en");
  });

  it("t() alone (no count) still resolves a plain lintFindings string", () => {
    setLocaleSetting("es");
    expect(t("lintFindings.missing-tool-change", { line: 42 })).toContain("42");
    setLocaleSetting("fr");
    expect(t("lintFindings.missing-tool-change", { line: 42 })).toContain("42");
    setLocaleSetting("en");
  });
});
