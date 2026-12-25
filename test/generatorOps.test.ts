/**
 * Generator-suggested CAM ops: a generator's declared CAM intent (profile /
 * pocket / depths / corner relief) becomes real operations at insert time,
 * machine-kind aware, with pocket regions seeded against the live document.
 */
import { test, expect } from "vitest";
import { CADDocument } from "../src/model/document";
import { generateGCode } from "../src/cam/gcode";
import { type CAMOperation, seversOutline } from "../src/cam/types";
import { DEFAULT_STANDING_TAB, standingTabWidth, tabWidthFor } from "../src/cam/tabs";
import { GENERATORS, regenerateFeature, runGenerator } from "../src/generators/index";
import { sketchPreviews } from "../src/generators/preview";
import { Sketch } from "../src/generators/sketch";
import { gear } from "../src/generators/gear";
import { assignToolNumbers, buildOp } from "../src/generators/suggestOps";
import { PolylineEntity } from "../src/model/entities";
import { buildLintContext, lintGCode } from "../src/cam/lint";

test("box insert with createOps produces a through profile op and a groove pocket op", () => {
  const doc = new CADDocument({ width: 500, height: 500 });
  const t = 8;
  const res = runGenerator(doc, GENERATORS["finger-box"], { thickness: t }, { createOps: true });

  expect(res.operations).toHaveLength(2);
  expect(doc.operations).toHaveLength(2);

  // Found by TYPE, not position: the cutout is emitted last now (see the
  // ordering test below), and a positional read would silently pick the wrong op.
  const profile = res.operations.find((o) => o.type === "profile")!;
  const pocket = res.operations.find((o) => o.type === "pocket")!;
  // Walls + bottom: through cut at exactly -stockThickness (the "⊥ stock"
  // convention), dog-boned so fingers seat.
  expect(profile.type).toBe("profile");
  expect(profile.side).toBe("outside");
  expect(profile.entityIds).toHaveLength(5);
  expect(profile.depth).toBe(-doc.stockThickness);
  expect(profile.cornerStyle).toBe("dogbone");
  expect(profile.diameter).toBe(6); // default slot (40/3 ≈ 13.3mm) fits the 6mm tool

  // Grooves: pocket at half the material thickness (t/2, NOT the DEFAULTS
  // depth), with parametric regions seeded inside each groove rect.
  expect(pocket.type).toBe("pocket");
  expect(pocket.entityIds).toHaveLength(4);
  expect(pocket.depth).toBe(-t / 2);
  expect(pocket.cornerStyle).toBe("dogbone");
  expect(pocket.diameter).toBe(t / 2); // clamped: a 6mm tool can't enter a t-wide groove
  expect(pocket.regions).toHaveLength(4);
  for (const ref of pocket.regions!) {
    expect(ref.containingLoops.length).toBeGreaterThan(0);
  }
});

test("no ops are created when createOps is absent, and never on regenerate", () => {
  const doc = new CADDocument({ width: 500, height: 500 });
  const res = runGenerator(doc, GENERATORS["finger-box"], {});
  expect(res.operations).toHaveLength(0);
  expect(doc.operations).toHaveLength(0);

  const again = regenerateFeature(doc, res.feature.id, { thickness: 5 });
  expect(again!.operations).toHaveLength(0);
  expect(doc.operations).toHaveLength(0);
});

test("laser documents get beam profile ops and skip pocket suggestions", () => {
  const doc = new CADDocument({ width: 500, height: 500 });
  doc.machineKind = "laser";
  const res = runGenerator(doc, GENERATORS["finger-box"], {}, { createOps: true });

  // Pocket suggestion dropped; only the panel profile survives, as a beam cut.
  expect(res.operations).toHaveLength(1);
  const op = res.operations[0];
  expect(op.type).toBe("profile");
  expect(op.diameter).toBe(0);
  expect(op.spindleSpeed).toBe(0);
  expect(op.laserPower).toBeGreaterThan(0);
  expect(op.laserPasses).toBe(1);
});

test("gear suggests body profile (no corner relief) and a clamped-tool bore", () => {
  const doc = new CADDocument({ width: 300, height: 300 });
  const res = runGenerator(
    doc,
    GENERATORS["spur-gear"],
    { teeth: 16, module: 2, bore: 6 },
    { createOps: true },
  );

  expect(res.operations).toHaveLength(2);
  // By SIDE, not position: ops are emitted inside-out, so the bore (which sits
  // within the gear) now runs first.
  const body = res.operations.find((o) => o.side === "outside")!;
  const bore = res.operations.find((o) => o.side === "inside")!;
  expect(body.side).toBe("outside");
  expect(body.cornerStyle).toBeUndefined(); // dog-boning involute roots would gouge
  expect(bore.side).toBe("inside");
  expect(bore.diameter).toBe(3); // min(6, bore/2): default tool can't fit the bore
  expect(bore.entityIds).toHaveLength(1);

  const noBore = runGenerator(
    new CADDocument({ width: 300, height: 300 }),
    GENERATORS["spur-gear"],
    { teeth: 16, module: 2, bore: 0 },
    { createOps: true },
  );
  expect(noBore.operations).toHaveLength(1);
});

test("suggested box ops post to G-code with real cutting moves", () => {
  const doc = new CADDocument({ width: 500, height: 500 });
  runGenerator(doc, GENERATORS["finger-box"], {}, { createOps: true });
  const gcode = generateGCode(doc.operations, doc);

  // Both ops emit actual feed moves at their target depths: the profile at
  // -stockThickness, the groove pocket at -t/2 (t=6 default → -3) — not just
  // headers or "skipped" notes. (The post trims trailing zeros: "Z-10".)
  expect(gcode).toContain("G1");
  expect(gcode).toMatch(/Z-10\b/);
  expect(gcode).toMatch(/Z-3\b/);
  expect(gcode).not.toMatch(/skipped/i);
});

test("sketchPreviews maps probe entities to offset overlay shapes", () => {
  const s = new Sketch({ params: { teeth: 12, module: 2, bore: 6 } });
  gear.build(s);
  const shapes = sketchPreviews(s, { x: 100, y: 50 });

  expect(shapes).toHaveLength(2); // body polyline + bore circle
  const [body, bore] = shapes;
  expect(body.kind).toBe("polyline");
  if (body.kind === "polyline") {
    expect(body.closed).toBe(true);
    // Offset applied arithmetically; the probe's own entities stay untranslated.
    const first = (s.entities[0] as import("../src/model/entities").PolylineEntity).points[0];
    expect(body.points[0]).toEqual({ x: first.x + 100, y: first.y + 50 });
  }
  expect(bore.kind).toBe("circle");
  if (bore.kind === "circle") {
    expect(bore.center).toEqual({ x: 100, y: 50 });
    expect(bore.radius).toBeCloseTo(3);
  }
});

test("suggested tools are clamped to enter slots and tooth spaces, and still post", () => {
  // boxJoint at 25 fingers: slot = 120/25 = 4.8mm < the default 6mm tool.
  const doc = new CADDocument({ width: 400, height: 400 });
  const bj = runGenerator(doc, GENERATORS["box-joint"], { fingers: 25 }, { createOps: true });
  expect(bj.operations[0].diameter).toBeCloseTo(4.8, 6);
  const bjCode = generateGCode(doc.operations, doc);
  expect(bjCode).toContain("G1");
  expect(bjCode).not.toMatch(/skipped/i);

  // Default 20T/m2 gear: root gap ≈ 2.23mm — the 6mm default could never cut
  // between the teeth (the bug class the groove pocket already exposed).
  const gdoc = new CADDocument({ width: 300, height: 300 });
  runGenerator(gdoc, GENERATORS["spur-gear"], {}, { createOps: true });
  const gBody = gdoc.operations.find((o) => o.side === "outside")!;
  expect(gBody.diameter).toBeGreaterThan(2);
  expect(gBody.diameter).toBeLessThan(2.5);
  const gCode = generateGCode(gdoc.operations, gdoc);
  expect(gCode).toContain("G1");
  expect(gCode).not.toMatch(/skipped/i);
});

test("suggested ops keep cutting the right geometry across a param regen", () => {
  const doc = new CADDocument({ width: 500, height: 500 });
  const res = runGenerator(doc, GENERATORS["finger-box"], {}, { createOps: true });
  // By TYPE. Read positionally, these names became lies the moment ops were
  // emitted inside-out — `profileIds` held the pocket's ids and the test still
  // passed, because it only compares before with after.
  const idsOf = (type: string) => [...doc.operations.find((o) => o.type === type)!.entityIds];
  const profileIds = idsOf("profile");
  const pocketIds = idsOf("pocket");

  regenerateFeature(doc, res.feature.id, { thickness: 5, height: 50 });

  // Id-stable regen: the ops still reference live entities, unchanged — and the
  // profile still cuts panels while the pocket still cuts grooves.
  expect(idsOf("profile")).toEqual(profileIds);
  expect(idsOf("pocket")).toEqual(pocketIds);
  const live = new Set(doc.entities.map((e) => e.id));
  for (const id of [...profileIds, ...pocketIds]) expect(live.has(id)).toBe(true);
});

test("box insert: the through outside profile gets auto hold-down tabs, the groove pocket does not", () => {
  const doc = new CADDocument({ width: 500, height: 500 });
  const res = runGenerator(doc, GENERATORS["finger-box"], { thickness: 8 }, { createOps: true });

  // Found by TYPE, not position: the cutout is emitted last now (see the
  // ordering test below), and a positional read would silently pick the wrong op.
  const profile = res.operations.find((o) => o.type === "profile")!;
  const pocket = res.operations.find((o) => o.type === "pocket")!;
  expect(profile.tabs?.enabled).toBe(true);
  expect(profile.tabs?.strategy).toBe("spacing");
  expect(profile.tabs?.height).toBe(Math.min(2, doc.stockThickness / 2));
  // Width is sized against this op's own cutter, not a constant: the tool
  // machines its own diameter out of every tab, so a fixed width leaves nothing
  // standing for any tool at or above it. See cam/tabs.tabWidthFor.
  expect(profile.tabs?.width).toBe(tabWidthFor(profile.diameter));
  expect(standingTabWidth(profile.tabs!.width, profile.diameter)).toBe(DEFAULT_STANDING_TAB);
  expect(pocket.tabs).toBeUndefined();
});

test("gear insert: body profile gets tabs, the inside bore does not; small tool derates feed/stepdown", () => {
  const doc = new CADDocument({ width: 300, height: 300 });
  const res = runGenerator(doc, GENERATORS["spur-gear"], {}, { createOps: true });

  // By SIDE, not position: ops are emitted inside-out, so the bore (which sits
  // within the gear) now runs first.
  const body = res.operations.find((o) => o.side === "outside")!;
  const bore = res.operations.find((o) => o.side === "inside")!;
  expect(body.side).toBe("outside");
  expect(body.tabs?.enabled).toBe(true);
  expect(body.tabs?.strategy).toBe("spacing");
  // The derated ~2.2mm body cutter gets its OWN tab width — the point of
  // deriving it. A fixed 4mm would have left a 1.8mm sliver here and nothing at
  // all on a bigger tool.
  expect(standingTabWidth(body.tabs!.width, body.diameter)).toBeCloseTo(DEFAULT_STANDING_TAB, 9);
  expect(bore.side).toBe("inside");
  expect(bore.tabs).toBeUndefined();

  // Default 20T/m2 gear clamps the body tool to the root gap, ~2.227mm — well
  // under DEFAULTS.diameter (6), so small-tool derating kicks in.
  expect(body.diameter).toBeGreaterThan(2);
  expect(body.diameter).toBeLessThan(2.5);
  expect(body.stepdown).toBeCloseTo(0.5 * body.diameter, 2);
  expect(body.feedrate).toBe(400); // max(0.4, 2.227/6) === 0.4 floor
  expect(body.plungeRate).toBe(120);
});

test("boxJoint insert with default fingers keeps the default tool size, so no small-tool derating applies", () => {
  const doc = new CADDocument({ width: 400, height: 400 });
  const res = runGenerator(doc, GENERATORS["box-joint"], {}, { createOps: true });

  const op = res.operations[0];
  expect(op.diameter).toBe(6); // default tool fits the default finger slot
  expect(op.feedrate).toBe(1000);
  expect(op.stepdown).toBe(1.5);
});

test("laser box insert: the beam profile op has no tabs and an untouched feedrate", () => {
  const doc = new CADDocument({ width: 500, height: 500 });
  doc.machineKind = "laser";
  const res = runGenerator(doc, GENERATORS["finger-box"], {}, { createOps: true });

  const op = res.operations[0];
  expect(op.tabs).toBeUndefined();
  expect(op.feedrate).toBe(1000);
});

/**
 * The silhouette cutout — an outline traced from an imported model, or from a
 * picture — is the same operation a generator would have suggested, so it is
 * built by the same function. These pin the seam that makes that true:
 * `buildOp` takes the ids directly, because geometry already on the document
 * has ids and no generator `Handle`s.
 */
test("buildOp: a cutout from bare entity ids gets the same tabbed through profile", () => {
  const doc = new CADDocument({ width: 500, height: 500 });
  const poly = doc.add(
    new PolylineEntity(
      [
        { x: 0, y: 0 },
        { x: 50, y: 0 },
        { x: 50, y: 50 },
        { x: 0, y: 50 },
      ],
      true,
    ),
  );

  const op = buildOp(
    doc,
    { name: "Cutout — Profile (outside)", kind: "profile-outside", depth: "through" },
    [poly.id],
  );

  expect(op).not.toBeNull();
  expect(op!.type).toBe("profile");
  expect(op!.side).toBe("outside");
  expect(op!.entityIds).toEqual([poly.id]);
  // "through" is the full stock, the same convention the cam bar's "⊥ stock" uses.
  expect(op!.depth).toBe(-doc.stockThickness);
  // The whole reason this shares the generator path: the tab rule is not
  // restated here, so it cannot drift from the one generators get.
  expect(op!.tabs?.enabled).toBe(true);
  expect(op!.tabs?.strategy).toBe("spacing");
  expect(op!.tabs?.width).toBe(tabWidthFor(op!.diameter));
  expect(standingTabWidth(op!.tabs!.width, op!.diameter)).toBe(DEFAULT_STANDING_TAB);
  expect(op!.tabs?.height).toBe(Math.min(2, doc.stockThickness / 2));
});

test("buildOp: a cutout on a laser document is a beam cut, with no spindle and no tabs", () => {
  const doc = new CADDocument({ width: 500, height: 500 });
  doc.machineKind = "laser";
  const poly = doc.add(
    new PolylineEntity(
      [
        { x: 0, y: 0 },
        { x: 20, y: 0 },
        { x: 20, y: 20 },
      ],
      true,
    ),
  );

  const op = buildOp(doc, { name: "Cutout", kind: "profile-outside", depth: "through" }, [poly.id]);

  expect(op).not.toBeNull();
  expect(op!.type).toBe("profile");
  expect(op!.diameter).toBe(0);
  expect(op!.spindleSpeed).toBe(0);
  expect(op!.laserPower).toBeGreaterThan(0);
  // A beam has no flank to leave a tab standing with; the milling tab rule must
  // not follow the op onto a laser.
  expect(op!.tabs).toBeUndefined();
});

/**
 * Every distinct cutter a generator asks for must get its own tool number.
 *
 * `buildOp` set `toolNumber: DEFAULTS.toolNumber` on every suggestion, so any
 * generator that wants two different tools — the finger box (⌀6 profile + a
 * groove pocket at t/2), the spur gear (root gap + bore), the kumiko panel
 * (lattice + outline) — handed back a job the app's OWN pre-flight refuses:
 * "T1 is used by more than one cutter … it will run straight from one cutter
 * into the next without stopping for the swap."
 *
 * Asserted through Apollo rather than by comparing numbers here, so this test
 * and the check the user actually meets cannot drift apart about what counts
 * as a distinct cutter (toolType + diameter + vAngle + tip, see lint.ts).
 */
for (const [id, gen] of Object.entries(GENERATORS)) {
  test(`${id}: every distinct cutter gets its own tool number`, () => {
    const doc = new CADDocument({ width: 500, height: 500 });
    runGenerator(doc, gen, {}, { createOps: true });
    if (doc.operations.length < 2) return; // nothing to collide with
    const collisions = lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc)).filter(
      (f) => f.code === "tool-number-collision",
    );
    expect(collisions.map((f) => f.message)).toEqual([]);
  });
}

test("a generator reuses the number a cutter already has, and skips numbers another holds", () => {
  const doc = new CADDocument({ width: 500, height: 500 });
  // A document already running two cutters: a ⌀6 end mill as T1 and a ⌀3 as T4.
  doc.operations.push(
    {
      ...buildOp(doc, { name: "existing 6", kind: "profile-outside", depth: -3 }, [])!,
      toolNumber: 1,
      diameter: 6,
    },
    {
      ...buildOp(doc, { name: "existing 3", kind: "profile-outside", depth: -3 }, [])!,
      toolNumber: 4,
      diameter: 3,
    },
  );

  const fresh: CAMOperation[] = [
    {
      ...buildOp(doc, { name: "same as T1", kind: "profile-outside", depth: -3 }, [])!,
      diameter: 6,
    },
    {
      ...buildOp(doc, { name: "same as T4", kind: "profile-outside", depth: -3 }, [])!,
      diameter: 3,
    },
    {
      ...buildOp(doc, { name: "brand new", kind: "profile-outside", depth: -3 }, [])!,
      diameter: 1.5,
    },
  ];
  assignToolNumbers(doc, fresh);

  // Same cutter keeps its number — otherwise the program pauses for a tool
  // change that is not one.
  expect(fresh[0].toolNumber).toBe(1);
  expect(fresh[1].toolNumber).toBe(4);
  // A cutter nobody has yet takes the lowest free number, NOT 1 (taken by the
  // ⌀6) and NOT 4 (taken by the ⌀3).
  expect(fresh[2].toolNumber).toBe(2);

  // And the whole set is collision-free by Apollo's own reckoning.
  doc.operations.push(...fresh);
  expect(
    lintGCode("", buildLintContext(doc))
      .filter((f) => f.code === "tool-number-collision")
      .map((f) => f.message),
  ).toEqual([]);
});

/**
 * A generator emits the cutout LAST.
 *
 * Cutting the outline frees the part, so everything that works inside it has to
 * come first. The generators declared it the other way round, and Apollo's
 * `cut-free-before-finish` check reported them — the app warning about jobs the
 * app itself had just written. The finger box pocketed grooves into five panels
 * it had already cut loose; the spur gear bored its centre after freeing the
 * gear.
 *
 * Asserted through the linter as well as the order, so this test and the check a
 * user actually meets cannot drift apart about what "frees the part" means.
 */
for (const [id, gen] of Object.entries(GENERATORS)) {
  test(`${id}: emits its cutout last, and pre-flight agrees`, () => {
    const doc = new CADDocument({ width: 500, height: 500 });
    runGenerator(doc, gen, {}, { createOps: true });
    if (doc.operations.length < 2) return;

    const stock = { thickness: doc.stockThickness, isLaser: doc.isLaser };
    const cutoutAt = doc.operations
      .map((o, i) => (seversOutline(o, stock) ? i : -1))
      .filter((i) => i >= 0);
    // A thread comes after the cut that makes its hole, which is no cutout of the part;
    // test/threadedHoles.test.ts holds those to their order.
    const otherAt = doc.operations
      .map((o, i) => (seversOutline(o, stock) || o.type === "thread" ? -1 : i))
      .filter((i) => i >= 0);
    if (cutoutAt.length && otherAt.length) {
      expect(Math.min(...cutoutAt), `${id}: a cutout runs before other work`).toBeGreaterThan(
        Math.max(...otherAt),
      );
    }

    expect(
      lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc))
        .filter((f) => f.code === "cut-free-before-finish")
        .map((f) => f.message),
    ).toEqual([]);
  });
}
