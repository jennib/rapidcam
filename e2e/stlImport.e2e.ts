/**
 * Importing an STL, through the real menu, the real file picker and the real
 * dialog.
 *
 * Unit tests cover the parser, the rasteriser and the encoding resolver
 * separately, and all of them can pass while the wiring between them is wrong —
 * that is the failure this project keeps meeting. So this drives the path a user
 * drives: File → Import 3D Model, choose a file, press Place, and then check that
 * what landed in the document carves the model rather than a tone-curved
 * photograph of it.
 */
import { binarySTL, hemisphere, overhangBlock, sphere, steppedBlock } from "../test/stlFixtures";
import { APP_URL, expect, hoverFileSubmenu, test, waitForApp } from "./appFixture";
import type { Page } from "@playwright/test";

async function freshProject(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(APP_URL);
  await waitForApp(page);
  const welcome = page.locator(".welcome-backdrop");
  await welcome.locator(".welcome-card", { hasText: "New Project" }).click();
  const npd = page.locator("#npd-backdrop");
  await npd.getByRole("button", { name: "Create Project" }).click();
  await expect(npd).toHaveCount(0);
}

/** Drive File → Import 3D Model (STL)… and hand the picker `buffer`. */
async function importSTL(page: Page, buffer: Buffer, name: string): Promise<void> {
  const chooser = page.waitForEvent("filechooser");
  await page.locator("#topbar").getByText("File", { exact: true }).click();
  await hoverFileSubmenu(page, "Import");
  await page.getByText("Import 3D Model (STL)…").click();
  await (await chooser).setFiles({ name, mimeType: "model/stl", buffer });
}

test("an imported model lands at true size and is read as a height map", async ({ page }) => {
  test.setTimeout(120_000);
  await freshProject(page);

  // A 40mm dome, 20mm tall. Every figure below is one this model determines.
  await importSTL(page, Buffer.from(binarySTL(hemisphere(20, 32, 64))), "dome.stl");

  const dialog = page.locator("#stl-backdrop");
  await expect(dialog).toBeVisible();
  // The dialog states the size and the true-scale carve depth before committing.
  await expect(dialog).toContainText("40.0 × 40.0 mm");
  await expect(dialog).toContainText("20.0 mm deep");

  // The preview is a real render of the buffer that will be registered.
  const preview = dialog.locator("canvas");
  await expect(preview).toBeVisible();
  const previewDims = await preview.evaluate((c: HTMLCanvasElement) => [c.width, c.height]);
  expect(previewDims[0]).toBeGreaterThan(16);

  await dialog.getByRole("button", { name: "Place" }).click();
  await expect(dialog).toHaveCount(0);

  const placed = await page.evaluate(async () => {
    const doc = (window as any).__app.project.doc;
    const img = doc.entities.find((e: any) => e.type === "image");
    // Specifier held in a variable so tsc treats the import as dynamic: these
    // URLs exist only at runtime, served by the dev server (page.evaluate bodies
    // never go through Vite).
    const imgUrl = "/src/core/imageManager.ts";
    const { heightfieldMeta, getImageGrid } = (await import(imgUrl)) as {
      heightfieldMeta: (id: string) => { zRangeMM: number } | null;
      getImageGrid: (id: string) => { width: number; height: number; data: Float32Array };
    };
    const grid = getImageGrid(img.imageId);
    // Sample the centre of the dome and a bounding-box corner.
    const mid = Math.floor(grid.height / 2) * grid.width + Math.floor(grid.width / 2);
    return {
      widthMM: img.widthMM,
      heightMM: img.heightMM,
      zRangeMM: heightfieldMeta(img.imageId)?.zRangeMM ?? null,
      centreByte: Math.round(grid.data[mid] * 255),
      cornerByte: Math.round(grid.data[0] * 255),
    };
  });

  // Placed at the model's own size — a model has one, unlike a photograph.
  expect(placed.widthMM).toBeCloseTo(40, 3);
  expect(placed.heightMM).toBeCloseTo(40, 3);
  // The marker survived the real registration path, carrying the carve depth.
  expect(placed.zRangeMM).toBeCloseTo(20, 3);
  // Top of the dome = no cut; a bbox corner the dome never reaches = full depth.
  expect(placed.centreByte).toBe(255);
  expect(placed.cornerByte).toBe(0);
});

test("the relief warning fires on a full 3-D shape and not on a relief", async ({ page }) => {
  test.setTimeout(120_000);
  await freshProject(page);

  const dialog = page.locator("#stl-backdrop");
  const warning = dialog.locator(".stl-warning");

  // A dome closed with a flat disc: a relief. It is 21.5% EMPTY — the number the
  // plan proposed thresholding — so a warning here would be the false positive
  // that made the emptiness ratio unusable.
  await importSTL(page, Buffer.from(binarySTL(hemisphere(20, 48, 96))), "dome.stl");
  await expect(dialog).toBeVisible();
  await expect(warning).toBeHidden();
  await dialog.getByRole("button", { name: "Cancel" }).click();

  // The same silhouette, as a ball. 20% of that carving is plinth.
  await importSTL(page, Buffer.from(binarySTL(sphere(20, 48, 96))), "ball.stl");
  await expect(dialog).toBeVisible();
  await expect(warning).toBeVisible();
  await expect(warning).toContainText("20% of");
  await expect(warning).toContainText("not a relief");

  // The warning is advice, not a gate: the model still imports.
  await dialog.getByRole("button", { name: "Place" }).click();
  await expect(dialog).toHaveCount(0);
  expect(
    await page.evaluate(
      () =>
        (window as any).__app.project.doc.entities.filter((e: any) => e.type === "image").length,
    ),
  ).toBe(1);
});

test("the warning follows the up axis, so it guides the user to the right face", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await freshProject(page);

  // A staircase is relief-shaped seen from +Z (0% plinth) and seen end-on from
  // +Y it is 40%. Same model, same file, one control — measured, not assumed:
  // +X reads 0.0% because the block spans X solidly, which is why the axis used
  // here is the one that was checked rather than the one that looked obvious.
  await importSTL(page, Buffer.from(binarySTL(steppedBlock(40, 40, 5, 5))), "steps.stl");
  const dialog = page.locator("#stl-backdrop");
  const warning = dialog.locator(".stl-warning");
  await expect(warning).toBeHidden();

  await dialog.locator("select").nth(1).selectOption("+Y");
  await expect(warning).toBeVisible();
  await expect(warning).toContainText("40% of");

  await dialog.locator("select").nth(1).selectOption("+Z");
  await expect(warning).toBeHidden();
});

test("the height map is not tone-curved, and the top of the model survives", async ({ page }) => {
  test.setTimeout(120_000);
  await freshProject(page);

  // A staircase whose top tread is 10mm — the byte-255 band that a photograph's
  // 0.96 white threshold discards. On a 25mm model that is ~1mm of lost height.
  await importSTL(page, Buffer.from(binarySTL(steppedBlock(40, 40, 5, 5))), "steps.stl");
  await page.locator("#stl-backdrop").getByRole("button", { name: "Place" }).click();
  await expect(page.locator("#stl-backdrop")).toHaveCount(0);

  const result = await page.evaluate(async () => {
    const doc = (window as any).__app.project.doc;
    const img = doc.entities.find((e: any) => e.type === "image");
    // Specifiers held in variables — see the note in the spec above.
    const encUrl = "/src/cam/reliefEncoding.ts";
    const rasUrl = "/src/cam/rasterEngrave.ts";
    const imgUrl = "/src/core/imageManager.ts";
    const [{ reliefEncodingFor }, { rasterField }, { getImageGrid }] = (await Promise.all([
      import(encUrl),
      import(rasUrl),
      import(imgUrl),
    ])) as [
      {
        reliefEncodingFor: (
          e: unknown,
          o: unknown,
        ) => {
          op: { halftone?: boolean };
          field: (li: number, dp?: number, tone?: string) => Record<string, unknown>;
        };
      },
      { rasterField: (g: unknown, p: unknown) => { rows: { levels: Float32Array }[] } },
      { getImageGrid: (id: string) => unknown },
    ];
    // A relief op with a tone curve dialled in, which a height map must ignore.
    const op = {
      id: "o",
      name: "relief",
      type: "engrave",
      entityIds: [img.id],
      side: "outside",
      toolType: "ball-nose",
      toolNumber: 1,
      diameter: 3,
      feedrate: 1500,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: 5,
      depth: -25,
      stepdown: 25,
      stepover: 0.4,
      reliefGamma: 2.2,
      halftone: true,
      vAngle: 60,
    };
    const enc = reliefEncodingFor(img, op as any);
    const params = enc.field(0.5, 0.5, "linear");
    const field = rasterField(getImageGrid(img.imageId), params);
    const levels: number[] = field.rows.flatMap((r) => Array.from(r.levels));
    return {
      gamma: params.gamma as number,
      tone: params.tone as string,
      whiteThreshold: params.whiteThreshold as number,
      halftone: enc.op.halftone,
      distinctLevels: new Set(levels.map((v: number) => Math.round(v * 255))).size,
      shallowest: Math.min(...levels.filter((v: number) => v > 0)),
    };
  });

  // The three flags that are silent when wrong.
  expect(result.gamma).toBe(1);
  expect(result.tone).toBe("encoded");
  expect(result.whiteThreshold).toBeGreaterThan(1);
  // Halftoning would reinterpret the field as a V-groove screen — and would also
  // switch off the tool-footprint gouge correction the model needs most.
  expect(result.halftone).toBe(false);
  // Five treads, and the shallowest is a real cut rather than a blanked 0.
  expect(result.distinctLevels).toBe(5);
  expect(result.shallowest).toBeGreaterThan(0);
});

/**
 * Share of the preview that is painted red — the fill tint. Read off the real
 * canvas rather than from the field, because the tint existing in the buffer and
 * the tint reaching the user are different claims, and only one of them is what
 * "how do I know?" was asking.
 */
async function redShare(page: Page): Promise<number> {
  return page.evaluate(() => {
    const c = document.querySelector("#stl-backdrop canvas") as HTMLCanvasElement;
    const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    let red = 0;
    let lit = 0;
    for (let i = 0; i < d.length; i += 4) {
      const [r, g, b] = [d[i], d[i + 1], d[i + 2]];
      if (r + g + b === 0) continue; // the black surround is not the model
      lit++;
      if (r > g + 20 && r > b + 20) red++;
    }
    return lit > 0 ? red / lit : 0;
  });
}

test("the preview shows WHERE an undercut gets filled in, including below the warning", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await freshProject(page);

  const dialog = page.locator("#stl-backdrop");
  const warning = dialog.locator(".stl-warning");

  // The control first, so a red reading later cannot be the tint painting
  // everything. A dome on its disc loses nothing to a 3-axis pass.
  await importSTL(page, Buffer.from(binarySTL(hemisphere(20, 48, 96))), "dome.stl");
  await expect(dialog).toBeVisible();
  expect(await redShare(page)).toBe(0);
  await dialog.getByRole("button", { name: "Cancel" }).click();

  // A pillar carrying a 1mm lip: under the warning threshold, so nothing is said
  // — and the air under that cap is still packed solid to the full pillar
  // height. This is the case the percentage cannot reach, and the whole reason
  // the map is drawn.
  await importSTL(page, Buffer.from(binarySTL(overhangBlock(1))), "lip.stl");
  await expect(dialog).toBeVisible();
  await expect(warning).toBeHidden();
  const shallow = await redShare(page);
  expect(shallow).toBeGreaterThan(0.02);
  // It is named as well as coloured, so the picture is not the only clue.
  await expect(dialog.locator(".post-settings-note").last()).toContainText("fills in solid");
  await expect(dialog.locator(".post-settings-note").last()).toContainText("mm deep");
  await dialog.getByRole("button", { name: "Cancel" }).click();

  // A deeper lip warns, states the worst depth, and colours more of the model.
  await importSTL(page, Buffer.from(binarySTL(overhangBlock(6))), "lip6.stl");
  await expect(dialog).toBeVisible();
  await expect(warning).toBeVisible();
  await expect(warning).toContainText("deep where it is worst");
  expect(await redShare(page)).toBeGreaterThan(shallow);
});

test("the import dialog measures the model in the document's unit, not always mm", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await freshProject(page);

  // Every readout in this dialog used to be raw millimetres with "mm" welded
  // on. The dialog's own Units control is a DIFFERENT question — it says what
  // the FILE is in — so an inch project read "40.0 x 40.0 mm" with no way to
  // ask for inches. The test above pins the mm side; this is the other half,
  // and without it that one passes against a dialog that can only say mm.
  await page.evaluate(() => {
    const app = (window as unknown as { __app: { doc: { displayUnit: string } } }).__app;
    app.doc.displayUnit = "in";
  });

  // The same 40mm dome, 20mm tall: 1.5748in across, 0.7874in deep.
  await importSTL(page, Buffer.from(binarySTL(hemisphere(20, 32, 64))), "dome.stl");

  const dialog = page.locator("#stl-backdrop");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("1.57 × 1.57 in");
  await expect(dialog).toContainText("0.79 in deep");
  // The unit is named ONCE across a size, the way every other size readout in
  // the app names it — never "1.57 in x 1.57 in".
  await expect(dialog).not.toContainText("1.57 in × 1.57 in");
  // And no stray millimetre survives anywhere in the dialog's own readouts.
  await expect(dialog).not.toContainText("40.0 × 40.0 mm");
});
