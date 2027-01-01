import { expect, type Page, test } from "@playwright/test";

/**
 * The material under the drawing (src/cam/cutsLayer.ts), drawn by a real browser from
 * made-up height maps: fixtures/cuts-harness.html.
 *
 * No stored pictures: those differ between graphics cards. Each test compares one picture
 * with another, or a place in it with where the drawing says that place is.
 *
 * In Firefox too: the user works in it, and it refuses to draw what Chromium will.
 */

interface Board {
  width?: number;
  height?: number;
  thick?: number;
  cell?: number;
  cut?: "none" | "groove" | "diamond" | "patch" | "shallow";
  laser?: boolean;
  bar?: "x" | "y";
  banana?: Spot;
  amount?: number;
  yaw?: number;
  pitch?: number;
  points?: { x: number; y: number }[];
}
type Spot = { x: number; y: number };
interface Harness {
  __harnessReady?: boolean;
  __draw: (o: Board) => { error?: string; failures: string[]; at: Spot[] };
  __px: Uint8ClampedArray;
  __at: (p: Spot) => number[];
  __lose: () => void;
  __restore: () => void;
  __restored: () => number;
  __ready: () => boolean;
}

const TURNED = { yaw: -0.52, pitch: 0.73 };

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto("/e2e/fixtures/cuts-harness.html");
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Harness).__harnessReady === true))
    .toBe(true);
});

/** Draw a board, and say how bright it is at each of its `points`. */
async function draw(page: Page, board: Board): Promise<{ light: number[]; at: Spot[] }> {
  const r = await page.evaluate((o) => {
    const w = window as unknown as Harness;
    const drawn = w.__draw(o);
    const light = (drawn.at ?? []).map((p) => {
      const [red, green, blue, alpha] = w.__at(p);
      return alpha < 128 ? -1 : (red + green + blue) / 3;
    });
    return { ...drawn, light };
  }, board);
  expect(r.error).toBeUndefined();
  expect(r.failures, "no WebGL call may be refused").toEqual([]);
  return r;
}

/** How many pixels differ between two boards, and how far apart the furthest of them are. */
async function difference(page: Page, a: Board, b: Board): Promise<{ n: number; span: number; wide: number }> {
  return page.evaluate(
    ([one, other]) => {
      const w = window as unknown as Harness;
      w.__draw(one);
      const A = w.__px;
      w.__draw(other);
      const B = w.__px;
      let n = 0;
      let [x0, x1, y0, y1] = [800, 0, 600, 0];
      for (let i = 0; i < A.length; i += 4) {
        const d = [0, 1, 2, 3].reduce((s, k) => s + Math.abs(A[i + k] - B[i + k]), 0);
        if (d <= 30) continue;
        n++;
        const x = (i / 4) % 800;
        const y = Math.floor(i / 4 / 800);
        [x0, x1, y0, y1] = [Math.min(x0, x), Math.max(x1, x), Math.min(y0, y), Math.max(y1, y)];
      }
      return { n, span: n ? Math.hypot(x1 - x0, y1 - y0) : 0, wide: n ? x1 - x0 : 0 };
    },
    [a, b],
  );
}

test("a cut lies under the line it was made from, straight down and turned", async ({ page }) => {
  // At the corners of the square: on its floor, and on the board just outside.
  const inside = [
    { x: 31, y: 40 },
    { x: 69, y: 40 },
    { x: 50, y: 21 },
  ];
  const outside = [
    { x: 23, y: 40 },
    { x: 77, y: 40 },
    { x: 50, y: 13 },
  ];
  for (const view of [{}, { yaw: -0.52, pitch: 1.4 }]) {
    const plain = await draw(page, { ...view, points: [...inside, ...outside] });
    const cut = await draw(page, { ...view, cut: "diamond", points: [...inside, ...outside] });
    cut.light.forEach((light, i) => {
      const change = Math.abs(light - plain.light[i]);
      if (i < inside.length) expect(change, `inside ${i}`).toBeGreaterThan(15);
      else expect(change, `outside ${i}`).toBeLessThan(12);
    });
  }
});

test("a wall that runs across the cells is smooth, not a row of teeth", async ({ page }) => {
  // Along a wall, halfway down it.
  const along = (from: Spot, to: Spot) =>
    Array.from({ length: 60 }, (_, i) => ({
      x: from.x + ((to.x - from.x) * (i + 5)) / 70,
      y: from.y + ((to.y - from.y) * (i + 5)) / 70,
    }));
  // The far right one: it faces the viewer, and shows below its top edge.
  const wall = along({ x: 50, y: 65 }, { x: 75, y: 40 });
  const { at } = await draw(page, { ...TURNED, cut: "diamond", points: wall });
  const down = await page.evaluate(
    ({ spots, drop }) => {
      const w = window as unknown as Harness;
      return spots.map((p) => {
        const [r, g, b] = w.__at({ x: p.x, y: p.y + drop });
        return (r + g + b) / 3;
      });
    },
    // 3 mm down a 6 mm wall: the board is fitted at 6.5 pixels to the mm.
    { spots: at, drop: 3 * 6.5 * Math.cos(TURNED.pitch) },
  );
  const steps = down.slice(1).map((v, i) => Math.abs(v - down[i]));
  console.log(`wall: largest step ${Math.max(...steps).toFixed(1)}`);
  expect(Math.max(...down)).toBeGreaterThan(10); // control: there is a wall there
  expect(Math.max(...steps)).toBeLessThan(18);
});

const SHEET: Board = { width: 1219.2, height: 2489.2, thick: 19, cell: 0.5 };

test("a full 48 x 98 in sheet shows a cut narrower than a pixel, as a line", async ({ page }) => {
  // One pixel covers several cells here: taking one of them made the groove a row of dots.
  // Turned, the surface is millions of cells, and Firefox draws nothing at all past its limit.
  test.setTimeout(120_000);
  for (const view of [{}, TURNED]) {
    const d = await difference(
      page,
      { ...SHEET, ...view, cut: "groove" },
      { ...SHEET, ...view, cut: "none" },
    );
    console.log(`groove: ${d.n} px over ${Math.round(d.span)}`);
    expect(d.span, "all along the sheet").toBeGreaterThan(300);
    expect(d.n, "a line, not dots").toBeGreaterThan(d.span * 0.9);
  }
});

test("the banana for scale is life-size, and lies where it was put", async ({ page }) => {
  // Fitted with 40 px to spare, this board is 1.3 pixels to the mm.
  const board: Board = { width: 400, height: 300, cell: 1 };
  const banana = { x: 200, y: 150 };
  const points = [
    { x: 200, y: 132 }, // its middle, low in the bend
    { x: 200, y: 200 }, // the board beside it
  ];
  const plain = await draw(page, { ...board, points });
  const shown = await draw(page, { ...board, banana, points });
  const mm = (shown.at[1].y - shown.at[0].y) / (points[0].y - points[1].y);
  const seen = await difference(page, board, { ...board, banana });
  expect(seen.wide / Math.abs(mm), "mm from tip to stem").toBeGreaterThan(175);
  expect(seen.wide / Math.abs(mm), "with its shadow").toBeLessThan(205);
  expect(shown.light[0] - plain.light[0], "yellow on wood").toBeGreaterThan(20);
  expect(Math.abs(shown.light[1] - plain.light[1]), "the board is as it was").toBeLessThan(2);
  // And what is drawn after one is not made from its triangles.
  const after = await difference(page, { ...board, banana, ...TURNED }, { ...board, ...TURNED });
  expect(after.n).toBeGreaterThan(1000);
  expect((await draw(page, { ...board, points })).light).toEqual(plain.light);
});

test("the slider fades the material and not the banana on it", async ({ page }) => {
  const board: Board = { width: 400, height: 300, cell: 1, banana: { x: 200, y: 150 } };
  const on = { x: 200, y: 132 };
  const beside = { x: 200, y: 200 };
  for (const view of [{}, TURNED]) {
    const seen = (amount: number) =>
      page.evaluate(
        ({ o, spots }) => {
          const w = window as unknown as Harness;
          const { at, failures } = w.__draw({ ...o, points: spots });
          return { px: at.map(w.__at), failures };
        },
        { o: { ...board, ...view, amount }, spots: [on, beside] },
      );
    const full = await seen(1);
    expect(full.px[1][3], "control: solid material").toBeGreaterThan(250);
    for (const amount of [0.25, 0]) {
      const { px, failures } = await seen(amount);
      expect(failures).toEqual([]);
      const changed = px[0].map((v, k) => Math.abs(v - full.px[0][k]));
      expect(Math.max(...changed), "the banana").toBeLessThan(3);
      expect(Math.abs(px[1][3] - 255 * amount), "the material").toBeLessThan(3);
    }
  }
});

test("a laser burns dark where a cutter shows fresh wood", async ({ page }) => {
  const points = [{ x: 50, y: 40 }];
  for (const bar of [undefined, "y"] as const) {
    const view = bar ? { bar, ...TURNED } : {};
    const mill = await draw(page, { ...view, cut: "shallow", points });
    const laser = await draw(page, { ...view, cut: "shallow", laser: true, points });
    expect(laser.light[0]).toBeGreaterThanOrEqual(0);
    expect(mill.light[0] - laser.light[0], bar ? "on a bar" : "on a board").toBeGreaterThan(10);
  }
});

test("round stock rolls up with the drawing on its outside, the right way round", async ({
  page,
}) => {
  // Mirrored either way, or wrapped inside out, the patch is somewhere else.
  for (const bar of ["y", "x"] as const) {
    const seen = await page.evaluate(
      ({ bar }) => {
        const w = window as unknown as Harness;
        const view = { bar, yaw: 0, pitch: 1.2 };
        w.__draw({ ...view, cut: "patch" });
        const A = w.__px;
        w.__draw({ ...view, cut: "none" });
        const B = w.__px;
        let [n, sx, sy] = [0, 0, 0];
        for (let i = 0; i < A.length; i += 4) {
          const d = [0, 1, 2].reduce((s, k) => s + Math.abs(A[i + k] - B[i + k]), 0);
          if (d <= 30) continue;
          n++;
          sx += (i / 4) % 800;
          sy += Math.floor(i / 4 / 800);
        }
        return { n, x: sx / n, y: sy / n };
      },
      { bar },
    );
    expect(seen.n, `${bar}: it shows`).toBeGreaterThan(200);
    expect(seen.x, `${bar}: left of the middle`).toBeLessThan(380);
    expect(seen.y, `${bar}: above the middle`).toBeLessThan(280);
  }
});

test("it comes back when the graphics driver has dropped everything", async ({ page }) => {
  // Reported from a tablet: the picture went blank during a simulation and stayed blank.
  const points = [{ x: 50, y: 40 }];
  const before = await draw(page, { cut: "diamond", points });
  expect(before.light[0]).toBeGreaterThan(0);
  await page.evaluate(() => (window as unknown as Harness).__lose());
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Harness).__ready()))
    .toBe(false);
  await page.evaluate(() => (window as unknown as Harness).__restore());
  // It asks for the sheets again, and then draws them.
  await expect.poll(() => page.evaluate(() => (window as unknown as Harness).__restored())).toBe(1);
  const after = await draw(page, { cut: "diamond", points });
  expect(after.light[0]).toBeCloseTo(before.light[0], 0);
});
