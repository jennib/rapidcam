/**
 * Drift guard for the published v3 .rcam format.
 *
 * Validates every bundled example project against public/schema/rcam-v3.schema.json.
 * If the format changes, either the schema or the examples must be updated to
 * match — this test forces them to stay in sync. It also doubles as a contract
 * test for external authors (including AIs) generating .rcam files from the
 * published schema.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020";
import { describe, expect, it } from "vitest";
import { standingTabWidth } from "../src/cam/tabs";
import { kitchenSinkDoc } from "./kitchenSink";
import { registerEmbeddedImage } from "../src/core/imageManager";
import { applyFile, serializeDoc } from "../src/io/fileio";
import { CONSTRAINT_GLYPH, SEGMENT_SEP } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument, entityToSnapshot, isRotary, MACHINE_KINDS } from "../src/model/document";
import {
  ArcEntity,
  BezierEntity,
  CircleEntity,
  EllipseEntity,
  PolyBezierEntity,
  ENTITY_TYPES,
  LineEntity,
  PointEntity,
  PolylineEntity,
  RasterImageEntity,
  RectEntity,
  TextEntity,
} from "../src/model/entities";
import { bezierNode } from "../src/model/polyBezier";
import { createLinearPattern, suppressInstance } from "../src/model/patternEngine";
import { makeVariable } from "../src/model/variables";
import { detachInstance } from "../src/cam/patternPlan";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");
const schemaPath = join(repoRoot, "public", "schema", "rcam-v3.schema.json");
const examplesDir = join(repoRoot, "examples");

const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
const ajv = new Ajv2020({ allErrors: true, strict: false });
const validate = ajv.compile(schema);

const exampleFiles = readdirSync(examplesDir).filter((f) => f.endsWith(".rcam"));

describe("rcam v3 schema", () => {
  it("finds the bundled examples", () => {
    expect(exampleFiles.length).toBeGreaterThan(0);
  });

  // Parity guard: every ConstraintType the code knows must be in the schema's
  // constraint enum (else a file that uses it fails validation), and the schema
  // must not enumerate a type the code doesn't implement. CONSTRAINT_GLYPH is a
  // Record<ConstraintType, string>, so TypeScript keeps its keys exhaustive —
  // it's the runtime source of truth for the full type list. (A missing `center`
  // enum entry is exactly the drift this catches.)
  /**
   * The same parity guard as the constraint one below, for entity types — added
   * after `point` turned out to be in `EntityType` and in the restore switch but
   * in neither the snapshot serializer nor this schema. The result was that a
   * DXF-imported POINT could be neither saved nor edited: `snapshot()` fell
   * through to the polyline branch and threw on the missing `points` array.
   *
   * ENTITY_TYPES is a Record<EntityType, true>, so TypeScript keeps it
   * exhaustive; this ties it to the published contract in both directions.
   */
  it("entity type list matches EntityType in code (both directions)", () => {
    const schemaTypes = new Set<string>(
      schema.$defs.entity.oneOf.map((ref: { $ref: string }) => {
        const def = schema.$defs[ref.$ref.split("/").pop() as string];
        return def.properties.type.const as string;
      }),
    );
    const codeTypes = new Set(Object.keys(ENTITY_TYPES));
    expect([...codeTypes].filter((t) => !schemaTypes.has(t))).toEqual([]); // missing in schema
    expect([...schemaTypes].filter((t) => !codeTypes.has(t))).toEqual([]); // stale in schema
  });

  /**
   * The THIRD copy: the published authoring guide's entity table.
   *
   * This one had drifted the other way. `docs/rcam-format-v3.md` has always
   * listed `point` with its `pos` field and its `p` point key — so the guide
   * documented an entity type the schema did not define and the serializer
   * crashed on. A reader following the published contract would have written a
   * file this app could not open.
   */
  /**
   * The published guide's own tab examples must survive the linter it documents.
   *
   * `width` is the span the tool rides over, so the tab left standing is
   * `width - diameter` — and the guide shipped `"diameter": 6` beside
   * `"width": 6`, i.e. a worked example that holds NOTHING. This file is the
   * authoring contract, inlined whole into /llms-full.txt, so anyone (or any
   * model) writing a .rcam from it copied a dead tab straight into a through-cut.
   * Guards the ARITHMETIC rather than the literals, so a reworded example with a
   * new tool still has to leave a real tab.
   */
  it("format guide's tab examples leave a real tab", () => {
    const guide = readFileSync(join(repoRoot, "docs", "rcam-format-v3.md"), "utf8");
    const fences = guide.split("```").filter((_, i) => i % 2 === 1);
    let checked = 0;
    for (const fence of fences) {
      // A tab def is the object carrying enabled + width + height.
      const tabs = [
        ...fence.matchAll(/\{[^{}]*"enabled":\s*true[^{}]*"width":\s*([\d.]+)[^{}]*\}/g),
      ];
      if (tabs.length === 0) continue;
      const dia = fence.match(/"diameter":\s*([\d.]+)/);
      expect(dia, "a tab example with no tool diameter to size it against").toBeTruthy();
      for (const t of tabs) {
        expect(
          standingTabWidth(Number(t[1]), Number(dia![1])),
          `tab width ${t[1]} with a ⌀${dia![1]} tool leaves nothing standing`,
        ).toBeGreaterThan(0);
        checked++;
      }
    }
    expect(
      checked,
      "no tab examples found — has the guide stopped documenting tabs?",
    ).toBeGreaterThan(0);
  });

  it("format guide's entity table matches the schema (both directions)", () => {
    const guide = readFileSync(join(repoRoot, "docs", "rcam-format-v3.md"), "utf8");
    // The entity table is the one whose header names the point-key column.
    const header = "| `type` | Geometry fields | Point keys (for constraints/dimensions) |";
    const start = guide.indexOf(header);
    expect(
      start,
      "entity table not found in the format guide — has it been retitled?",
    ).toBeGreaterThan(-1);

    // Rows only — the header's own `type` cell matches the row pattern.
    const table = guide.slice(start).split("\n\n")[0].split("\n").slice(2).join("\n");
    const documented = new Set([...table.matchAll(/^\| `([a-z]+)` \|/gm)].map((m) => m[1]));
    const codeTypes = new Set(Object.keys(ENTITY_TYPES));
    expect([...codeTypes].filter((t) => !documented.has(t))).toEqual([]); // undocumented
    expect([...documented].filter((t) => !codeTypes.has(t))).toEqual([]); // documents a fiction
  });

  it("constraint type enum matches ConstraintType in code (both directions)", () => {
    const schemaTypes = new Set<string>(schema.$defs.constraint.properties.type.enum);
    const codeTypes = new Set(Object.keys(CONSTRAINT_GLYPH));
    expect([...codeTypes].filter((t) => !schemaTypes.has(t))).toEqual([]); // missing in schema
    expect([...schemaTypes].filter((t) => !codeTypes.has(t))).toEqual([]); // stale in schema
  });

  for (const file of exampleFiles) {
    it(`validates ${file} against the v3 schema`, () => {
      const data = JSON.parse(readFileSync(join(examplesDir, file), "utf8"));
      const ok = validate(data);
      if (!ok) {
        const msg = (validate.errors ?? [])
          .map((e) => `  ${e.instancePath || "<root>"} ${e.message}`)
          .join("\n");
        throw new Error(`${file} does not match rcam-v3 schema:\n${msg}`);
      }
      expect(ok).toBe(true);
    });
  }

  it("rejects a file with the wrong version", () => {
    expect(validate({ ...minimalDoc(), version: 1 })).toBe(false);
    expect(validate({ ...minimalDoc(), version: 2 })).toBe(false);
    expect(validate({ ...minimalDoc(), version: 4 })).toBe(false);
  });

  it("rejects an entity carrying the dropped UI `selected` field", () => {
    const doc = minimalDoc();
    doc.entities[0].selected = false;
    expect(validate(doc)).toBe(false);
  });

  /**
   * A variable's name and expr are the two free-text fields in the format that
   * anything downstream is likely to RENDER. rcamhub puts them on a public
   * design page, and the name is an identifier so it can never be markup — but
   * an unbounded one is still a megabyte of layout, and expr had no pattern at
   * all, so it could be any string of any length.
   *
   * The caps are generous on purpose. "fingerDepth" is eleven characters and
   * "(width - 2 * wall) / (count + 1)" is thirty-two; nothing a person types is
   * near either limit. This refuses the machine-generated case.
   */
  /**
   * The same cap, everywhere an expression is stored.
   *
   * `variables[].expr` was capped first because rcamhub renders it, but a
   * formula is a formula: a dimension's, a binding's, a pattern's count, and
   * the per-param maps on features and operations are all the same free text
   * evaluated by the same evaluator. Capping one and leaving nine was an
   * accident of which field happened to be looked at first.
   *
   * A schema-level check rather than one instance test per site, so the next
   * `somethingExpr` somebody adds is covered by existing code. The instance
   * test below is what proves the constraint actually bites at validation.
   */
  it("caps every expression field in the schema", () => {
    const uncapped: string[] = [];

    const walk = (node: unknown, path: string): void => {
      if (Array.isArray(node)) {
        node.forEach((v, i) => {
          walk(v, `${path}[${i}]`);
        });
        return;
      }
      if (!node || typeof node !== "object") return;
      const obj = node as Record<string, any>;

      for (const [key, value] of Object.entries(obj)) {
        const isExprName = key === "expr" || key.endsWith("Expr");
        if (isExprName && value?.type === "string" && value.maxLength === undefined) {
          uncapped.push(`${path}.${key}`);
        }
        // paramExprs is a map whose VALUES are the expressions.
        if (key === "paramExprs" && value?.additionalProperties?.type === "string") {
          if (value.additionalProperties.maxLength === undefined) {
            uncapped.push(`${path}.${key}.additionalProperties`);
          }
        }
        walk(value, `${path}.${key}`);
      }
    };
    walk(schema, "");

    // Positive control: a walker that finds nothing would pass vacuously.
    const seen: string[] = [];
    const count = (node: unknown): void => {
      if (Array.isArray(node)) {
        node.forEach(count);
        return;
      }
      if (!node || typeof node !== "object") return;
      for (const [k, v] of Object.entries(node as Record<string, any>)) {
        if ((k === "expr" || k.endsWith("Expr")) && v?.type === "string") seen.push(k);
        count(v);
      }
    };
    count(schema);
    expect(seen.length, "no expression fields found — has the walker broken?").toBeGreaterThan(8);

    expect(uncapped, "expression fields with no maxLength").toEqual([]);
  });

  /**
   * The param maps are bounded in BOTH directions — how long a key may be and
   * how many there may be.
   *
   * Capping the expression values alone bounded nothing: `params` and
   * `paramExprs` are keyed by the same names, so a document could carry a
   * million one-character keys and still satisfy every maxLength in the file.
   *
   * These three are keyed by a FIXED vocabulary — a generator's declared params
   * (spoilboard has the most, at twelve) and an operation's numeric fields
   * (thirty-five). 128 is far above both and still refuses the generated case.
   * The longest real key is `counterboreDiameter` at nineteen characters, so 64
   * is generous for the same reason it is on a variable's name.
   *
   * Deliberately NOT applied to polylineEntity's `cornerRadii` and
   * `cornerTypes`, which are keyed by VERTEX ID: those scale with the geometry,
   * a polyline may legitimately carry thousands, and a bound copied from here
   * would refuse real drawings. Different kind of map, different question.
   */
  it("bounds the param maps by key length and count", () => {
    const maps = [
      ["feature", "params"],
      ["feature", "paramExprs"],
      ["operation", "paramExprs"],
    ] as const;

    const problems: string[] = [];
    for (const [def, prop] of maps) {
      const node = schema.$defs[def]?.properties?.[prop];
      if (!node) {
        problems.push(`${def}.${prop} missing from the schema`);
        continue;
      }
      if (node.maxProperties === undefined) problems.push(`${def}.${prop} has no maxProperties`);
      if (node.propertyNames?.maxLength === undefined) {
        problems.push(`${def}.${prop} has no propertyNames.maxLength`);
      }
    }
    expect(problems, "unbounded param maps").toEqual([]);
  });

  /**
   * keyIds is bounded per ENTRY and deliberately not by COUNT.
   *
   * It looks like the param maps and is not one. Its keys are generator-emitted
   * entity names, and generators compute them per piece of geometry:
   *
   *     livingHinge   s.key(`slit-${col}-${slitIdx}`)
   *     spoilboard    s.key(`hole-${idx}`), `cb-${idx}`, `tslot-${i}`
   *
   * The params that drive those counts declare a `min` and no `max` — only
   * seven `max:` declarations exist across every generator, none on
   * gridWidth, spacingX, cutPitch or width — so a 2400 mm table at 10 mm
   * spacing is ~28,800 holes and as many counterbores. There is no ceiling to
   * derive, and a maxProperties copied from the param maps would refuse real
   * spoilboards and living hinges.
   *
   * So each key and each value is bounded, which is safe at any count, and the
   * ABSENCE of maxProperties is asserted rather than left to be noticed —
   * otherwise the next person tidying this file adds one and breaks a document
   * nobody has drawn yet.
   */
  it("bounds each keyIds entry but not how many there are", () => {
    const keyIds = schema.$defs.feature.properties.keyIds;

    expect(keyIds.propertyNames?.maxLength, "keyIds keys must be length-capped").toBeDefined();
    expect(
      keyIds.additionalProperties?.maxLength,
      "keyIds values are entity ids and must be length-capped",
    ).toBeDefined();
    expect(
      keyIds.maxProperties,
      "keyIds must NOT cap the count: generators emit one key per hole or slit, and the params driving those counts have no max",
    ).toBeUndefined();
  });

  it("rejects an over-long keyIds key or entity id, at any count", () => {
    const withKeyIds = (keyIds: Record<string, string>) => {
      const doc = minimalDoc();
      doc.features = [
        { id: "f1", generatorId: "spoilboard", groupId: "g1", params: { spacingX: 50 }, keyIds },
      ];
      return doc;
    };

    // Control: the shape must be valid or the rejections below prove nothing.
    expect(validate(withKeyIds({ "hole-0": "ent-hole-0" })), "an ordinary feature must pass").toBe(
      true,
    );

    // A spoilboard's worth of holes must still be accepted.
    const many = Object.fromEntries(
      Array.from({ length: 5000 }, (_, i) => [`hole-${i}`, `ent-hole-${i}`]),
    );
    expect(validate(withKeyIds(many)), "5000 keyed entities is a real spoilboard").toBe(true);

    expect(validate(withKeyIds({ ["k".repeat(64)]: "ent-1" }))).toBe(true);
    expect(validate(withKeyIds({ ["k".repeat(65)]: "ent-1" }))).toBe(false);

    expect(validate(withKeyIds({ k: "e".repeat(128) }))).toBe(true);
    expect(validate(withKeyIds({ k: "e".repeat(129) }))).toBe(false);
  });

  it("rejects a feature with too many params, or an over-long param key", () => {
    const withParams = (params: Record<string, number>) => {
      const doc = minimalDoc();
      doc.features = [{ id: "f1", generatorId: "box", groupId: "g1", params }];
      return doc;
    };

    // Control first: the shape must be valid, or a rejection below proves
    // nothing about keys or counts. This is how the dimension test caught its
    // own bad fixture.
    expect(validate(withParams({ width: 100 })), "an ordinary feature must pass").toBe(true);

    const many = (n: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`p${i}`, i]));
    expect(validate(withParams(many(128)))).toBe(true);
    expect(validate(withParams(many(129)))).toBe(false);

    expect(validate(withParams({ ["k".repeat(64)]: 1 }))).toBe(true);
    expect(validate(withParams({ ["k".repeat(65)]: 1 }))).toBe(false);
  });

  it("rejects an over-long dimension expr", () => {
    const doc = minimalDoc();
    doc.entities.push({ type: "circle", id: "ent2", center: { x: 10, y: 10 }, radius: 5 });
    const dim = (expr: string) => ({
      id: "d1",
      type: "diameter",
      points: [],
      entities: ["ent1"],
      value: 20,
      driving: true,
      offset: 0.6,
      expr,
    });

    doc.dimensions = [dim("pcd / 2")];
    expect(validate(doc), "an ordinary formula must still pass").toBe(true);

    doc.dimensions = [dim("1".repeat(256))];
    expect(validate(doc)).toBe(true);

    doc.dimensions = [dim("1".repeat(257))];
    expect(validate(doc)).toBe(false);
  });

  it("rejects a variable name or expr past its length cap", () => {
    const withVar = (name: string, expr: string) => {
      const doc = minimalDoc();
      doc.variables = [{ id: "v", name, expr, value: 1 }];
      return doc;
    };

    // Sanity: the shape itself is fine, so a failure below is about length.
    expect(validate(withVar("width", "100"))).toBe(true);

    expect(validate(withVar("w".repeat(64), "1"))).toBe(true);
    expect(validate(withVar("w".repeat(65), "1"))).toBe(false);

    expect(validate(withVar("w", "1".repeat(256)))).toBe(true);
    expect(validate(withVar("w", "1".repeat(257)))).toBe(false);
  });

  it("accepts pattern params carrying a count expression", () => {
    const doc = minimalDoc();
    doc.variables = [{ id: "v", name: "n", expr: "3", value: 3 }];
    doc.entities.push({ type: "line", id: "l", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } });
    doc.patterns = [
      {
        id: "pat1",
        kind: "linear",
        sourceIds: ["l"],
        instanceIds: [["l-c1"], ["l-c2"]],
        params: {
          countX: 3,
          countY: 1,
          spacingX: 20,
          spacingY: 20,
          countXExpr: "n",
          mirrorCols: true,
          mirrorRows: false,
          spacingMode: "gap",
        },
      },
    ];
    doc.patterns.push({
      id: "pat2",
      kind: "hex",
      sourceIds: ["l"],
      boundaryId: "r",
      instanceIds: [["l-c3"], ["l-c4"]],
      params: {
        cols: 3,
        rows: 1,
        spacing: 12,
        orientation: "row",
        spacingExpr: "pitch",
      },
    });
    const ok = validate(doc);
    if (!ok) throw new Error(JSON.stringify(validate.errors, null, 2));
    expect(ok).toBe(true);
  });

  it("accepts linked patterns as the app saves them, with every option set", () => {
    const doc = new CADDocument({ width: 500, height: 500 });
    const a = doc.add(new CircleEntity({ x: 20, y: 20 }, 3));
    const b = doc.add(new CircleEntity({ x: 30, y: 20 }, 3));
    doc.groups.push({ id: "g", name: "Part", entityIds: [a.id, b.id] });
    doc.variables.push(makeVariable("n", "4", "mm", "scalar"));
    const pat = createLinearPattern(doc, [a.id, b.id], {
      countX: 4,
      countY: 1,
      spacingX: 40,
      spacingY: 40,
      countXExpr: "n",
    });
    suppressInstance(doc, pat, 0);
    detachInstance(doc, pat, 0);
    pat.excludedOpIds = ["op-1"];
    pat.machiningOrder = "tool";
    const file = JSON.parse(JSON.stringify(serializeDoc(doc, "linked"))) as any;
    // Each field is there, or accepting the file would say nothing about it.
    expect(Object.keys(file.patterns[0])).toEqual(
      expect.arrayContaining([
        "instanceKeys",
        "suppressedKeys",
        "detachedKeys",
        "masterGroupId",
        "copySnapshot",
        "excludedOpIds",
        "machiningOrder",
      ]),
    );
    expect(file.variables[0].kind).toBe("scalar");
    // `validate` is a type guard, and would narrow `file` to unknown.
    const valid = (): boolean => validate(file);
    if (!valid()) throw new Error(JSON.stringify(validate.errors, null, 2));
    // Controls: the fields are checked, not waved through.
    file.patterns[0].machiningOrder = "colour";
    expect(valid()).toBe(false);
    file.patterns[0].machiningOrder = "tool";
    file.variables[0].kind = "angle";
    expect(valid()).toBe(false);
  });

  // Control for the hex case above: if the new $def were unreachable — a typo in
  // the oneOf, say — the accepting test would still pass while validating
  // nothing. These prove the branch is actually being applied.
  it("rejects a hex pattern with an orientation outside the enum", () => {
    const doc = minimalDoc() as Record<string, unknown>;
    doc.patterns = [
      {
        id: "pat1",
        kind: "hex",
        sourceIds: ["l"],
        instanceIds: [],
        params: { cols: 3, rows: 3, spacing: 12, orientation: "diagonal" },
      },
    ];
    expect(validate(doc)).toBe(false);
  });

  it("rejects a hex pattern missing its derived-from pitch", () => {
    const doc = minimalDoc() as Record<string, unknown>;
    doc.patterns = [
      {
        id: "pat1",
        kind: "hex",
        sourceIds: ["l"],
        instanceIds: [],
        params: { cols: 3, rows: 3, orientation: "row" },
      },
    ];
    expect(validate(doc)).toBe(false);
  });

  // Controls for the kitchen sink's finger joint: proof the $defs are applied.
  it("rejects a finger joint with an unknown field, a bad fillet, or a bad keep", () => {
    const joint = (over: Record<string, unknown>, edge: Record<string, unknown> = {}) => {
      const doc = minimalDoc() as Record<string, unknown>;
      doc.fingerJoints = [
        {
          id: "fj",
          a: { entityId: "r1", edgeKey: "mid_t", ...edge },
          b: { entityId: "r2", edgeKey: "mid_b" },
          fingerW: 6,
          gapW: 6,
          borderW: 6,
          allowance: 0.1,
          depthA: 6,
          depthB: 6,
          depthFromSheet: true,
          fillet: "dogbone",
          filletR: 1.5,
          ...over,
        },
      ];
      return doc;
    };
    expect(validate(joint({}))).toBe(true);
    expect(validate(joint({ colour: "red" }))).toBe(false);
    expect(validate(joint({ fillet: "round" }))).toBe(false);
    expect(validate(joint({}, { keep: "middle" }))).toBe(false);
    expect(validate(joint({}, { side: "a" }))).toBe(false);
    expect(validate(joint({ fingerW: 0 }))).toBe(false);
  });

  it("rejects an unknown entity type", () => {
    const doc = minimalDoc();
    doc.entities = [{ type: "spline", id: "ent1" }];
    expect(validate(doc)).toBe(false);
  });

  it("accepts a minimal hand-authored document", () => {
    expect(validate(minimalDoc())).toBe(true);
  });

  // points/entities are optional on constraints/dimensions: a type that uses
  // only one operand kind may omit the other array entirely.
  it("accepts a constraint that omits the unused operand array", () => {
    const doc = minimalDoc();
    doc.entities.push({ type: "line", id: "ent2", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } });
    doc.constraints = [{ id: "c1", type: "horizontal", entities: ["ent2"] }]; // no `points`
    const ok = validate(doc);
    if (!ok) throw new Error(JSON.stringify(validate.errors, null, 2));
    expect(ok).toBe(true);
  });

  it("accepts a dimension that omits the unused operand array", () => {
    const doc = minimalDoc();
    doc.dimensions = [
      // radius dim uses only entities — no `points`
      { id: "d1", type: "radius", entities: ["ent1"], value: 10, driving: true, offset: 5 },
    ];
    const ok = validate(doc);
    if (!ok) throw new Error(JSON.stringify(validate.errors, null, 2));
    expect(ok).toBe(true);
  });

  // The bundled examples don't exercise the newer per-op CAM fields, so guard
  // them directly: an operation carrying every optional field added recently,
  // plus a top-level endPosition, must validate.
  it("accepts the optional CAM fields (peck, coolant, finishPass/allowance, endPosition)", () => {
    const doc = minimalDoc();
    doc.endPosition = { x: 0, y: 0 };
    doc.operations = [
      camOp({
        peckDepth: 2,
        coolant: "flood",
        finishPass: true,
        finishAllowance: 0.2,
      }),
    ];
    const ok = validate(doc);
    if (!ok) throw new Error(JSON.stringify(validate.errors, null, 2));
    expect(ok).toBe(true);
  });

  it("rejects an operation with an unknown field (schema drift guard)", () => {
    const doc = minimalDoc();
    doc.operations = [camOp({ bogusField: 1 })];
    expect(validate(doc)).toBe(false);
  });

  it("accepts a chamfer operation with its fields", () => {
    const doc = minimalDoc();
    doc.operations = [
      camOp({
        type: "chamfer",
        toolType: "v-bit",
        vAngle: 60,
        chamferWidth: 3,
        chamferSide: "outside",
        sharpenCorners: true,
      }),
    ];
    const ok = validate(doc);
    if (!ok) throw new Error(JSON.stringify(validate.errors, null, 2));
    expect(ok).toBe(true);
  });
});

/**
 * The above guards hand-authored docs. This block guards the *real save path*:
 * serializeDoc() emits doc.operations and doc.tools verbatim, and the schema is
 * additionalProperties:false. So a document carrying one operation of every type
 * — collectively setting every optional CAM field — serialized through the
 * production path must still validate. If someone adds a field to CAMOperation
 * (and sets it here) without declaring it in the schema, this fails.
 *
 * When you add a new optional field to CAMOperation, set it on the relevant op
 * below so it stays covered.
 */
describe("rcam v3 schema — serialized real document", () => {
  it("validates a serializeDoc() output covering every op type and optional field", () => {
    const data = serializeDoc(kitchenSinkDoc(), "kitchen-sink");
    const ok = validate(data);
    if (!ok) {
      const msg = (validate.errors ?? [])
        .map((e) => `  ${e.instancePath || "<root>"} ${e.message}`)
        .join("\n");
      throw new Error(`serialized kitchen-sink doc does not match rcam-v3 schema:\n${msg}`);
    }
    expect(ok).toBe(true);
  });

  it("emits every referenced tool — one per ToolType — and only referenced tools", () => {
    const data = serializeDoc(kitchenSinkDoc(), "kitchen-sink") as { tools?: unknown[] };
    expect((data.tools ?? []).map((t: any) => t.id)).toEqual([
      "tool1",
      "tool-bn",
      "tool-vb",
      "tool-dr",
      "tool-tb",
    ]);
  });

  // Drift guard for the parametric/metadata/image additions (the kitchen-sink
  // above only covers CAM). Serializes a doc exercising: variable-to-variable
  // formulas, a scalar binding, a hidden driving dimension, an image entity with
  // formula fields + flip + aspectLocked (and an embedded image), and metadata.
  // Coverage the bundled examples lack: bezier, non-empty `groups`, a non-default
  // `layer`, construction geometry, and a polyline carrying `polygon`,
  // `vertexIds` and a shaped corner.
  //
  // `point` used to be excluded here on the grounds that points were origin-only
  // and no tool made one (56255ab, which dropped pointEntity from the schema to
  // match). That premise expired TWO DAYS later: 5c4831f added DXF import, which
  // builds a PointEntity for every DXF POINT record. The contract and the code
  // went on agreeing with each other and disagreeing with the app, and a document
  // holding an imported point could be neither saved nor edited.
  /**
   * The fixture's NAME is the contract here, and it was overclaiming: it omitted
   * both `point` and `image`, so those two types were validated vacuously. A new
   * entity type with no specimen now fails rather than quietly passing.
   */
  it("carries a specimen of every entity type", () => {
    const data = serializeDoc(allEntityTypesDoc(), "all-entities") as {
      entities: { type: string }[];
    };
    const present = new Set(data.entities.map((e) => e.type));
    const missing = Object.keys(ENTITY_TYPES).filter((t) => !present.has(t));
    expect(missing, `allEntityTypesDoc has no specimen for: ${missing.join(", ")}`).toEqual([]);
  });

  it("validates a serializeDoc() output covering every serializable entity type + optional fields", () => {
    const data = serializeDoc(allEntityTypesDoc(), "all-entities");
    const ok = validate(data);
    if (!ok) {
      const msg = (validate.errors ?? [])
        .map((e) => `  ${e.instancePath || "<root>"} ${e.message}`)
        .join("\n");
      throw new Error(`serialized all-entities doc does not match rcam-v3 schema:\n${msg}`);
    }
    expect(ok).toBe(true);
  });

  it("validates a serializeDoc() output covering the parametric + image + metadata fields", () => {
    const data = serializeDoc(parametricDoc(), "parametric");
    const ok = validate(data);
    if (!ok) {
      const msg = (validate.errors ?? [])
        .map((e) => `  ${e.instancePath || "<root>"} ${e.message}`)
        .join("\n");
      throw new Error(`serialized parametric doc does not match rcam-v3 schema:\n${msg}`);
    }
    expect(ok).toBe(true);
  });

  // Enum/flag tripwires. The sample docs above can only cover the values they
  // happen to use, so a value added in TypeScript but forgotten in the schema
  // slips through — which is exactly what happened once before: the rotary
  // refactor left `machineKind` at ["mill","laser"] and every rotary .rcam
  // failed validation. These enumerate the code's own possibilities, so the
  // schema cannot fall behind no matter what is added next.
  it("every MachineKind in the TS union is accepted by the schema", () => {
    for (const [kind] of MACHINE_KINDS) {
      const doc = new CADDocument({ width: 100, height: 100 });
      doc.machineKind = kind;
      // A rotary kind needs its cylinder block; a beam needs a laser post.
      if (isRotary(kind)) doc.rotary = { axisWord: "A", diameter: 30, wrapAxis: "y" };
      const data = serializeDoc(doc, `kind-${kind}`);
      const ok = validate(data);
      const msg = (validate.errors ?? [])
        .map((e) => `  ${e.instancePath || "<root>"} ${e.message}`)
        .join("\n");
      expect(ok, `machineKind "${kind}" rejected by the schema:\n${msg}`).toBe(true);
    }
  });

  it("every image constraint-permission combination is accepted by the schema", () => {
    for (const resize of [false, true]) {
      for (const rotate of [false, true]) {
        const doc = new CADDocument({ width: 100, height: 100 });
        const img = doc.add(new RasterImageEntity("img-fit", { x: 0, y: 0 }, 20, 10, 0));
        img.constraintResize = resize;
        img.constraintRotate = rotate;
        const label = `resize=${resize} rotate=${rotate}`;
        const data = serializeDoc(doc, "fit") as {
          entities: { type: string; constraintResize?: boolean; constraintRotate?: boolean }[];
        };
        const ok = validate(data);
        const msg = (validate.errors ?? [])
          .map((e) => `  ${e.instancePath || "<root>"} ${e.message}`)
          .join("\n");
        expect(ok, `${label} rejected by the schema:\n${msg}`).toBe(true);
        // False is the rigid default and is deliberately omitted, so an image
        // that nobody has unlocked serializes exactly as it always did.
        const e = data.entities.find((x) => x.type === "image")!;
        expect([e.constraintResize, e.constraintRotate], label).toEqual([
          resize || undefined,
          rotate || undefined,
        ]);
      }
    }
  });
});

/**
 * Corner radii are the first field added to an entity since the format was
 * published, so they get their own round trip: old files must still open, new
 * ones must come back identical, and a square rectangle must serialise exactly
 * as it always did (otherwise every existing file gains a diff on next save).
 */
describe("rectangle corner radii round-trip", () => {
  function reopen(doc: CADDocument): CADDocument {
    const file = JSON.parse(JSON.stringify(serializeDoc(doc, "corners")));
    const fresh = new CADDocument({ width: 100, height: 100 });
    applyFile(fresh, file);
    return fresh;
  }

  it("a square rectangle serialises with no corner fields at all", () => {
    const doc = new CADDocument({ width: 100, height: 100 });
    doc.add(new RectEntity({ x: 0, y: 0 }, { x: 50, y: 30 }));
    const data = serializeDoc(doc, "square") as { entities: Record<string, unknown>[] };
    const rect = data.entities.find((e) => e.type === "rectangle")!;
    expect(Object.keys(rect)).not.toContain("cornerRadii");
    expect(Object.keys(rect)).not.toContain("cornerType");
  });

  it("shaped corners survive a save/open cycle", () => {
    const doc = new CADDocument({ width: 100, height: 100 });
    const r = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 50, y: 30 }));
    r.cornerRadii = [5, 0, 2.5, 8];
    r.setAllCornerTypes("chamfer");

    const back = reopen(doc).entities.find((e): e is RectEntity => e instanceof RectEntity)!;
    expect(back.cornerRadii).toEqual([5, 0, 2.5, 8]);
    expect(back.uniformCornerType()).toBe("chamfer");
    // The boundary is what actually gets cut — compare that, not just the fields.
    expect(back.outlinePoints()).toEqual(r.outlinePoints());
  });

  it("mixed corner treatments survive a save/open cycle", () => {
    const doc = new CADDocument({ width: 100, height: 100 });
    const r = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 50, y: 30 }));
    r.cornerRadii = [5, 0, 2.5, 8];
    r.cornerTypes = ["chamfer", "round", "inverted", "round"];

    const back = reopen(doc).entities.find((e): e is RectEntity => e instanceof RectEntity)!;
    expect(back.cornerTypes).toEqual(["chamfer", "round", "inverted", "round"]);
    // The boundary is what gets cut — a bevel, a cove and a fillet in the right
    // places, not just four strings that round-tripped.
    expect(back.outlinePoints()).toEqual(r.outlinePoints());
  });

  it("writes the SCALAR while the corners agree and the array only when they differ", () => {
    // Two encodings of one thing, so the rule has to be exact: a shape whose
    // corners match must serialise as it did before mixing was possible, or
    // every existing file churns on re-save.
    const doc = new CADDocument({ width: 100, height: 100 });
    const r = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 50, y: 30 }));
    r.cornerRadii = [5, 5, 5, 5];
    r.setAllCornerTypes("chamfer");
    const uniform = (
      serializeDoc(doc, "u") as { entities: Record<string, unknown>[] }
    ).entities.find((e) => e.type === "rectangle")!;
    expect(uniform.cornerType).toBe("chamfer");
    expect(Object.keys(uniform)).not.toContain("cornerTypes");

    // A SQUARE corner's stored treatment is not a disagreement — it draws
    // nothing, so a chamfered rectangle with three square corners is still
    // compact.
    r.cornerRadii = [5, 0, 0, 0];
    r.cornerTypes = ["chamfer", "round", "round", "round"];
    const oneShaped = (
      serializeDoc(doc, "u") as { entities: Record<string, unknown>[] }
    ).entities.find((e) => e.type === "rectangle")!;
    expect(oneShaped.cornerType).toBe("chamfer");
    expect(Object.keys(oneShaped)).not.toContain("cornerTypes");

    r.cornerRadii = [5, 5, 0, 0];
    const mixed = (serializeDoc(doc, "m") as { entities: Record<string, unknown>[] }).entities.find(
      (e) => e.type === "rectangle",
    )!;
    expect(mixed.cornerTypes).toEqual(["chamfer", "round", "round", "round"]);
    expect(Object.keys(mixed)).not.toContain("cornerType");
  });

  it("a polyline's unshaped vertices keep a treatment in memory but never in the file", () => {
    // `cornerTypes` may name a vertex with no size — that is what lets a type be
    // set before a size, and what makes a squared-off corner come back as what
    // it was. Writing one would make save→open→save differ from save.
    const doc = new CADDocument({ width: 100, height: 100 });
    const p = doc.add(
      new PolylineEntity(
        [
          { x: 0, y: 0 },
          { x: 40, y: 0 },
          { x: 40, y: 40 },
          { x: 0, y: 40 },
        ],
        true,
        undefined,
        ["0", "1", "2", "3"],
      ),
    );
    p.setAllCornerTypes("chamfer");
    p.setCornerValue(1, 5);
    p.setCornerValue(2, 4, "round");
    expect(p.cornerTypes.size).toBe(4); // all four remembered in memory

    const file = serializeDoc(doc, "p") as { entities: Record<string, unknown>[] };
    const out = file.entities.find((e) => e.type === "polyline")!;
    expect(out.cornerTypes).toEqual({ "1": "chamfer", "2": "round" });

    // Byte-stable: reopening and saving again produces the same field.
    const again = serializeDoc(reopen(doc), "p") as { entities: Record<string, unknown>[] };
    expect(again.entities.find((e) => e.type === "polyline")!.cornerTypes).toEqual({
      "1": "chamfer",
      "2": "round",
    });
  });

  it("a file carrying only the scalar cornerType still loads — cornerTypes wins when both appear", () => {
    const file = minimalDoc();
    file.entities = [
      {
        type: "rectangle",
        id: "r1",
        p0: { x: 0, y: 0 },
        p1: { x: 40, y: 40 },
        cornerRadii: [5, 5, 5, 5],
        cornerType: "chamfer",
      },
      {
        type: "rectangle",
        id: "r2",
        p0: { x: 50, y: 0 },
        p1: { x: 90, y: 40 },
        cornerRadii: [5, 5, 5, 5],
        cornerType: "chamfer",
        cornerTypes: ["round", "round", "inverted", "round"],
      },
    ];
    expect(validate(file)).toBe(true);
    const doc = new CADDocument({ width: 100, height: 100 });
    applyFile(doc, file);
    const [r1, r2] = doc.entities.filter((e): e is RectEntity => e instanceof RectEntity);
    expect(r1.cornerTypes).toEqual(["chamfer", "chamfer", "chamfer", "chamfer"]);
    expect(r2.cornerTypes).toEqual(["round", "round", "inverted", "round"]);
  });

  it("keeps the radius a shrunken rectangle cannot currently draw", () => {
    // effectiveCornerRadii clamps for drawing; the FILE must hold the asked-for
    // value, or saving while temporarily small would destroy the corner.
    const doc = new CADDocument({ width: 100, height: 100 });
    const r = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 6, y: 6 }));
    r.cornerRadii = [8, 8, 8, 8];
    expect(r.effectiveCornerRadii()[0]).toBeCloseTo(3, 9);

    const back = reopen(doc).entities.find((e): e is RectEntity => e instanceof RectEntity)!;
    expect(back.cornerRadii).toEqual([8, 8, 8, 8]);
  });

  it("a file written before corner radii existed loads square", () => {
    const file = minimalDoc();
    file.entities = [{ type: "rectangle", id: "r1", p0: { x: 0, y: 0 }, p1: { x: 10, y: 10 } }];
    expect(validate(file)).toBe(true);
    const doc = new CADDocument({ width: 100, height: 100 });
    applyFile(doc, file);
    const rect = doc.entities.find((e): e is RectEntity => e instanceof RectEntity)!;
    expect(rect.cornerRadii).toEqual([0, 0, 0, 0]);
    expect(rect.uniformCornerType()).toBe("round");
    expect(rect.outlinePoints()).toEqual(rect.corners());
  });

  it("survives a hand-authored file with a malformed cornerRadii array", () => {
    // The schema demands four numbers; the LOADER must not produce NaN geometry
    // when it gets something else, because a file that loads wrong is worse
    // than one that is rejected.
    const file = minimalDoc();
    file.entities = [
      {
        type: "rectangle",
        id: "r1",
        p0: { x: 0, y: 0 },
        p1: { x: 10, y: 10 },
        cornerRadii: [2, "x", -3],
        cornerType: "bogus",
      },
    ];
    expect(validate(file), "the schema still rejects it").toBe(false);
    const doc = new CADDocument({ width: 100, height: 100 });
    applyFile(doc, file);
    const rect = doc.entities.find((e): e is RectEntity => e instanceof RectEntity)!;
    expect(rect.cornerRadii).toEqual([2, 0, 0, 0]);
    expect(rect.uniformCornerType()).toBe("round");
    for (const p of rect.outlinePoints()) {
      expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
    }
  });

  it("the schema rejects a negative radius and an unknown corner type", () => {
    const bad = (extra: Record<string, unknown>) => {
      const file = minimalDoc();
      file.entities = [
        { type: "rectangle", id: "r1", p0: { x: 0, y: 0 }, p1: { x: 10, y: 10 }, ...extra },
      ];
      return validate(file);
    };
    expect(bad({ cornerRadii: [1, 2, 3, 4] })).toBe(true); // positive control
    expect(bad({ cornerRadii: [-1, 0, 0, 0] })).toBe(false);
    expect(bad({ cornerRadii: [1, 2, 3] })).toBe(false);
    expect(bad({ cornerType: "rounded" })).toBe(false);
  });
});

/**
 * The polyline half of the same story. Keyed by vertex id rather than by
 * position, which is the part a round trip has to prove: the corner has to come
 * back on the same physical vertex, including after an edit renumbers the array.
 */
describe("polyline corner radii round-trip", () => {
  function reopen(doc: CADDocument): CADDocument {
    const file = JSON.parse(JSON.stringify(serializeDoc(doc, "polycorners")));
    const fresh = new CADDocument({ width: 100, height: 100 });
    applyFile(fresh, file);
    return fresh;
  }
  const square = () =>
    new PolylineEntity(
      [
        { x: 0, y: 0 },
        { x: 40, y: 0 },
        { x: 40, y: 30 },
        { x: 0, y: 30 },
      ],
      true,
    );

  it("a sharp polyline serialises with no corner fields at all", () => {
    const doc = new CADDocument({ width: 100, height: 100 });
    doc.add(square());
    const data = serializeDoc(doc, "sharp") as { entities: Record<string, unknown>[] };
    const pl = data.entities.find((e) => e.type === "polyline")!;
    expect(Object.keys(pl)).not.toContain("cornerRadii");
    expect(Object.keys(pl)).not.toContain("cornerType");
  });

  it("shaped corners survive a save/open cycle", () => {
    const doc = new CADDocument({ width: 100, height: 100 });
    const p = doc.add(square());
    p.cornerRadii.set("1", 5);
    p.cornerRadii.set("3", 2.5);
    p.setAllCornerTypes("chamfer");

    const back = reopen(doc).entities.find(
      (e): e is PolylineEntity => e instanceof PolylineEntity,
    )!;
    expect(Object.fromEntries(back.cornerRadii)).toEqual({ "1": 5, "3": 2.5 });
    expect(back.uniformCornerType()).toBe("chamfer");
    // The boundary is what actually gets cut — compare that, not just the fields.
    expect(back.outlinePoints()).toEqual(p.outlinePoints());
  });

  it("the corner comes back on the same VERTEX, not the same index", () => {
    // The whole reason for keying by id. Insert a vertex ahead of the shaped
    // one so its array position moves, then reopen: a positional format would
    // put the corner back on whatever now sits at index 2.
    const doc = new CADDocument({ width: 100, height: 100 });
    const p = doc.add(square());
    p.cornerRadii.set("2", 5);
    const shapedAt = { ...p.points[2] };
    p.spliceVertices(0, 0, { x: -10, y: -10 });
    expect(p.points[3]).toEqual(shapedAt); // it really did move along

    const back = reopen(doc).entities.find(
      (e): e is PolylineEntity => e instanceof PolylineEntity,
    )!;
    const i = back.points.findIndex((q) => q.x === shapedAt.x && q.y === shapedAt.y);
    expect(back.cornerValueAt(i)).toBe(5);
  });

  it("keeps a value the current legs cannot draw", () => {
    // Clamping is for drawing; the FILE must hold what was asked for, or saving
    // while a vertex is temporarily pulled in would destroy the corner.
    const doc = new CADDocument({ width: 100, height: 100 });
    const p = doc.add(square());
    p.setAllCornerValues(40);
    expect(p.effectiveCornerValues()[0]).toBeLessThan(40);

    const back = reopen(doc).entities.find(
      (e): e is PolylineEntity => e instanceof PolylineEntity,
    )!;
    expect(back.cornerRadii.get("0")).toBe(40);
  });

  it("a file written before polyline corners existed loads sharp", () => {
    const file = minimalDoc();
    file.entities = [
      {
        type: "polyline",
        id: "p1",
        points: [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
          { x: 10, y: 10 },
        ],
        closed: true,
      },
    ];
    expect(validate(file)).toBe(true);
    const doc = new CADDocument({ width: 100, height: 100 });
    applyFile(doc, file);
    const pl = doc.entities.find((e): e is PolylineEntity => e instanceof PolylineEntity)!;
    expect(pl.cornerRadii.size).toBe(0);
    expect(pl.uniformCornerType()).toBe("round");
    expect(pl.outlinePoints()).toEqual(pl.points);
  });

  it("survives a hand-authored file with junk corner data", () => {
    // A file that loads WRONG is worse than one that is rejected, so the loader
    // drops what it cannot use — including a key naming no vertex at all.
    const file = minimalDoc();
    file.entities = [
      {
        type: "polyline",
        id: "p1",
        points: [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
          { x: 10, y: 10 },
        ],
        closed: true,
        cornerRadii: { "1": 2, "2": "x", "9": 4, "0": -3 },
        cornerType: "bogus",
      },
    ];
    expect(validate(file), "the schema still rejects it").toBe(false);
    const doc = new CADDocument({ width: 100, height: 100 });
    applyFile(doc, file);
    const pl = doc.entities.find((e): e is PolylineEntity => e instanceof PolylineEntity)!;
    expect(Object.fromEntries(pl.cornerRadii)).toEqual({ "1": 2 }); // "9" names no vertex
    expect(pl.uniformCornerType()).toBe("round");
    for (const p of pl.outlinePoints()) {
      expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
    }
  });

  it("the schema rejects a non-positive corner and an unknown corner type", () => {
    const bad = (extra: Record<string, unknown>) => {
      const file = minimalDoc();
      file.entities = [
        {
          type: "polyline",
          id: "p1",
          points: [
            { x: 0, y: 0 },
            { x: 10, y: 0 },
            { x: 10, y: 10 },
          ],
          closed: true,
          ...extra,
        },
      ];
      return validate(file);
    };
    expect(bad({ cornerRadii: { "1": 3 } })).toBe(true); // positive control
    expect(bad({ cornerRadii: { "1": 0 } })).toBe(false);
    expect(bad({ cornerRadii: { "1": -3 } })).toBe(false);
    expect(bad({ cornerRadii: { "1": "3" } })).toBe(false);
    expect(bad({ cornerType: "rounded" })).toBe(false);
  });
});

/**
 * The schema relaxation is only safe if the real loader matches it: a file whose
 * constraints/dimensions omit the unused operand array must load without throwing
 * (restore() reads points/entities directly).
 */
describe("rcam v2 loader tolerance", () => {
  it("loads constraints/dimensions that omit the unused operand array", () => {
    const file = minimalDoc();
    file.entities.push({ type: "line", id: "ent2", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } });
    file.constraints = [{ id: "c1", type: "horizontal", entities: ["ent2"] }];
    file.dimensions = [
      { id: "d1", type: "radius", entities: ["ent1"], value: 10, driving: true, offset: 5 },
    ];
    const doc = new CADDocument({ width: 100, height: 100 });
    expect(() => applyFile(doc, file)).not.toThrow();
    expect(doc.constraints[0].points).toEqual([]);
    expect(doc.dimensions[0].points).toEqual([]);
  });
});

/**
 * A document with one operation of every CAMOpType, between them setting every
 * optional field in the format, built and serialized through the production path.
 */

/**
 * One of every entity type, plus optional fields the bundled examples miss:
 * construction geometry, a non-default layer, a group, and a polyline carrying
 * both `polygon` params and `vertexIds`.
 */
function allEntityTypesDoc(): CADDocument {
  const doc = new CADDocument({ width: 300, height: 300 });
  doc.layers.push({ id: "layer-1", name: "Cuts", color: "#ff3333", visible: true, locked: false });
  // A layer beam recipe, every field populated. The layer object is
  // additionalProperties:false, so a wrong key here would reject files the app
  // itself writes — and the schema is the contract external authors (and AIs)
  // generate .rcam from.
  doc.layers.push({
    id: "layer-beam",
    name: "Score",
    color: "#e05a5a",
    visible: true,
    locked: false,
    laser: {
      kind: "cut",
      side: "inside",
      feedrate: 300,
      laserPower: 100,
      laserPasses: 3,
      kerfWidth: 0.2,
      airAssist: true,
    },
  });
  // A workholding layer carrying its own default height, plus a clamp that
  // OVERRIDES it — the per-entity `fixtureHeight` only appears in the serialized
  // output when something sets it, so the schema guard is blind to it otherwise.
  doc.layers.push({
    id: "layer-clamps",
    name: "Workholding",
    color: "#e0a555",
    visible: true,
    locked: false,
    fixture: true,
    fixtureHeight: 20,
  });
  const line = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 20, y: 0 }));
  line.isConstruction = true;
  line.layerId = "layer-1";
  line.grain = "width";
  doc.add(new CircleEntity({ x: 40, y: 40 }, 6));
  // Rotated, and with every optional field exercised: an ellipse that saved
  // its angle only when zero would validate here otherwise.
  doc.add(new EllipseEntity({ x: 90, y: 40 }, 18, 10, Math.PI / 5));
  // A CLOSED chain with a deliberate corner in it, so both the `closed` flag
  // and a `smooth: false` node are exercised — a specimen of all-smooth open
  // nodes would validate while saying nothing about either.
  {
    const a = bezierNode("pba", { x: 140, y: 40 });
    const bb = bezierNode("pbb", { x: 190, y: 40 }, false);
    const cc = bezierNode("pbc", { x: 165, y: 80 });
    a.outH = { x: 155, y: 20 };
    bb.inH = { x: 175, y: 20 };
    bb.outH = { x: 205, y: 60 };
    cc.inH = { x: 185, y: 85 };
    cc.outH = { x: 145, y: 75 };
    a.inH = { x: 125, y: 55 };
    a.symmetric = true; // exercise the optional symmetric flag
    doc.add(new PolyBezierEntity([a, bb, cc], true));
  }

  // A FITTED curve, so the `fit` flag has a kitchen-sink specimen too. Its
  // handles are computed rather than given, which is exactly why it needs to
  // appear here: the serializer writes them out anyway, and nothing else would
  // notice if it stopped.
  {
    const ids = ["fa", "fb", "fc", "fd"];
    const pts = [
      { x: 240, y: 40 },
      { x: 265, y: 75 },
      { x: 300, y: 50 },
      { x: 330, y: 90 },
    ];
    doc.add(
      new PolyBezierEntity(
        pts.map((q, i) => bezierNode(ids[i], q)),
        false,
        undefined,
        true,
      ),
    );
  }
  // Shaped corners: per-corner radii AND a non-default corner type. Both are
  // omitted from a square rectangle's output, so they only reach the
  // additionalProperties:false guard if something here sets them.
  const rounded = doc.add(new RectEntity({ x: 60, y: 60 }, { x: 90, y: 85 }));
  rounded.cornerRadii = [4, 0, 2.5, 4];
  rounded.setAllCornerTypes("inverted");
  // A MIXED rectangle. Corner treatments are per corner, and the save writes
  // the compact scalar `cornerType` whenever they agree — so `cornerTypes`
  // reaches the additionalProperties:false guard only through a shape whose
  // corners actually differ.
  const mixed = doc.add(new RectEntity({ x: 100, y: 60 }, { x: 130, y: 85 }));
  mixed.cornerRadii = [4, 0, 3, 0];
  mixed.cornerTypes = ["chamfer", "round", "round", "round"];
  const clamp = doc.add(new RectEntity({ x: 0, y: 200 }, { x: 60, y: 240 }));
  clamp.layerId = "layer-clamps";
  clamp.fixtureHeight = 12;
  doc.add(new ArcEntity({ x: 120, y: 120 }, 10, 0, Math.PI / 2));
  doc.add(
    new BezierEntity({ x: 0, y: 100 }, { x: 10, y: 130 }, { x: 30, y: 130 }, { x: 40, y: 100 }),
  );
  const poly = new PolylineEntity(
    [
      { x: 150, y: 150 },
      { x: 174, y: 150 },
      { x: 162, y: 171 },
    ],
    true,
    undefined,
    ["va", "vb", "vc"],
  );
  poly.polygon = { sides: 3, center: { x: 162, y: 157 }, radius: 12, rotation: 0 };
  // A shaped vertex, keyed by id — so the kitchen-sink covers the polyline
  // corner fields the same way it covers `polygon` and `vertexIds`.
  poly.cornerRadii.set("vb", 3);
  poly.setAllCornerTypes("inverted");
  doc.add(poly);
  // The polyline half of the same gap: a mixed one, so the keyed `cornerTypes`
  // object is covered too.
  const mixedPoly = new PolylineEntity(
    [
      { x: 250, y: 150 },
      { x: 290, y: 150 },
      { x: 290, y: 190 },
      { x: 250, y: 190 },
    ],
    true,
    undefined,
    ["ma", "mb", "mc", "md"],
  );
  mixedPoly.setCornerValue(1, 5, "chamfer");
  mixedPoly.setCornerValue(3, 4, "round");
  doc.add(mixedPoly);
  // Multi-line, centred, with a non-default spacing — so the optional #244
  // fields are actually exercised. A specimen at its defaults would validate
  // while saying nothing about them, since both are omitted when default.
  doc.add(
    new TextEntity(
      "Hi\nthere",
      "roboto-regular",
      10,
      { x: 200, y: 200 },
      0.2,
      undefined,
      "center",
      1.5,
    ),
  );
  // A free-standing point, as a DXF POINT record imports as. Named and moved off
  // the origin so the round-trip cannot pass by accidentally matching the WCS
  // origin, which is filtered out of every snapshot.
  const datum = doc.add(new PointEntity({ x: 25, y: 75 }));
  datum.name = "datum";
  registerEmbeddedImage({
    id: "img-all",
    name: "swatch",
    width: 2,
    height: 2,
    data: btoa(String.fromCharCode(0, 255, 255, 0)),
  });
  doc.add(new RasterImageEntity("img-all", { x: 150, y: 20 }, 20, 10, 0));
  doc.groups.push({ id: "grp1", name: "Group A", entityIds: [line.id] });

  // A NESTED block (Phase 3): an outer block owning one entity directly plus a
  // child block, and a linked definition carrying a `children` reference. Both
  // `parentGroupId` and `blockDefinition.children` are optional fields that no
  // bundled example uses, so without a specimen here they are validated
  // vacuously — the schema could drop them and every test would stay green.
  const outerLine = doc.add(new LineEntity({ x: 120, y: 120 }, { x: 160, y: 120 }));
  const innerCircle = doc.add(new CircleEntity({ x: 140, y: 140 }, 6));
  doc.groups.push({
    id: "blk-outer",
    name: "Fixture",
    entityIds: [outerLine.id],
    rigid: true,
    origin: { x: 140, y: 130 },
    angle: 0,
    definitionId: "bdef-outer",
  });
  doc.groups.push({
    id: "blk-inner",
    name: "Hole pattern",
    entityIds: [innerCircle.id],
    parentGroupId: "blk-outer",
    rigid: true,
    origin: { x: 140, y: 140 },
    angle: Math.PI / 6,
    definitionId: "bdef-inner",
    scale: 2,
  });
  doc.blockDefinitions.push({
    id: "bdef-inner",
    name: "Hole pattern",
    entities: [entityToSnapshot(new CircleEntity({ x: 0, y: 0 }, 3))],
  });
  doc.blockDefinitions.push({
    id: "bdef-outer",
    name: "Fixture",
    entities: [entityToSnapshot(new LineEntity({ x: -20, y: -10 }, { x: 20, y: -10 }))],
    children: [
      { definitionId: "bdef-inner", origin: { x: 0, y: 10 }, angle: Math.PI / 6, scale: 2 },
    ],
  });
  return doc;
}

/**
 * A document exercising every parametric / metadata / image format addition,
 * built and serialized through the production path.
 */
function parametricDoc(): CADDocument {
  const doc = new CADDocument({ width: 200, height: 200 });
  doc.metadata = { job: "J-100", revision: "A", notes: "anodize after cut" };
  doc.variables.push({ id: "v1", name: "plateW", expr: "120", value: 120 });
  doc.variables.push({ id: "v2", name: "margin", expr: "plateW * 0.1", value: 12 }); // var-to-var

  const c = doc.add(new CircleEntity({ x: 50, y: 50 }, 10));
  doc.bindings.push({ id: "b1", entityId: c.id, scalarKey: "r", expr: "plateW/2", scale: 1 });

  // A corner radius driven by a formula — the rectangle's `cr` scalar DOF, the
  // same binding channel as a circle's radius.
  const plate = doc.add(new RectEntity({ x: 100, y: 100 }, { x: 180, y: 150 }));
  plate.cornerRadii = [6, 6, 6, 6];
  doc.bindings.push({ id: "b-cr", entityId: plate.id, scalarKey: "cr", expr: "margin / 2" });

  const l = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 50, y: 0 }));
  doc.dimensions.push(
    makeDimension("distance", {
      points: [
        { entityId: l.id, key: "a" },
        { entityId: l.id, key: "b" },
      ],
      value: 50,
      offset: 0,
      driving: true,
      expr: "margin",
      hidden: true, // hidden driving dim
    }),
  );
  // A point-to-line dimension: the only dim type that fills BOTH `points` and
  // `entities`, so it is the only kitchen-sink coverage that pairing gets.
  doc.dimensions.push(
    makeDimension("point-line-distance", {
      points: [{ entityId: l.id, key: "a" }],
      entities: [`${plate.id}${SEGMENT_SEP}mid_b`],
      value: 12,
      offset: 0,
      driving: false,
    }),
  );

  registerEmbeddedImage({
    id: "img-p",
    name: "p",
    width: 2,
    height: 2,
    data: btoa(String.fromCharCode(0, 255, 255, 0)),
  });
  const img = new RasterImageEntity("img-p", { x: 10, y: 10 }, 40, 20, 0.3, true, false);
  img.aspectLocked = true;
  doc.add(img);

  // An STL-backed HEIGHT MAP alongside the picture above: the only schema
  // coverage `zRangeMM` gets, and the field whose absence would silently re-read
  // an imported model as a photograph.
  registerEmbeddedImage({
    id: "img-hf",
    name: "dome",
    width: 2,
    height: 2,
    data: btoa(String.fromCharCode(0, 128, 255, 64)),
    zRangeMM: 12.5,
  });
  doc.add(new RasterImageEntity("img-hf", { x: 60, y: 10 }, 30, 30, 0));
  // Image size/rotation formulas are ordinary scalar bindings (like circle radius).
  doc.bindings.push(
    { id: "b2", entityId: img.id, scalarKey: "w", expr: "plateW" },
    { id: "b3", entityId: img.id, scalarKey: "h", expr: "plateW/2" },
    { id: "b4", entityId: img.id, scalarKey: "angle", expr: "margin", scale: Math.PI / 180 },
  );

  // A re-editable generator feature carrying BOTH optional maps: `paramExprs`
  // (expression per param) and `keyIds` (stable key → entity id). No bundled
  // example has a `features` array, so this is the only schema coverage the
  // feature object gets — the fields llms.txt tells external authors to emit.
  const featLine = doc.add(new LineEntity({ x: 0, y: 80 }, { x: 60, y: 80 }));
  doc.groups.push({ id: "grp-feat", name: "Box joint", entityIds: [featLine.id] });
  doc.features.push({
    id: "feat1",
    generatorId: "box-joint",
    params: { width: 120, fingers: 5 },
    paramExprs: { width: "plateW" },
    keyIds: { "front-wall": featLine.id },
    groupId: "grp-feat",
    offset: { x: 5, y: 5 },
  });
  // The toolpath of a cut that feature no longer has.
  doc.operations.push(camOp({ id: "op-waiting", type: "pocket", entityIds: [], emptiedFrom: "feat1" }));
  return doc;
}

/** A schema-complete CAM operation with all required fields, plus `extra`. */
function camOp(extra: Record<string, unknown>): any {
  return {
    id: "op1",
    name: "Op",
    type: "profile",
    entityIds: ["ent1"],
    side: "outside",
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 900,
    plungeRate: 250,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -3,
    stepdown: 1.5,
    stepover: 0.4,
    ...extra,
  };
}

/** Smallest document an external author must emit for a valid v3 file. */
function minimalDoc(): any {
  return {
    version: 3,
    name: "Minimal",
    canvas: { width: 100, height: 100 },
    displayUnit: "mm",
    entities: [{ type: "circle", id: "ent1", center: { x: 50, y: 50 }, radius: 10 }],
    constraints: [],
    dimensions: [],
  };
}
