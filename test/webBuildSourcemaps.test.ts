import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The web build must not publish source maps. A `.map` carries the original source of
 * every module, and Vercel serves all of `dist/`.
 *
 * This runs the real `vite build` CLI into a fresh folder, so it checks the bytes a deploy
 * would upload, not the config's intent. A second build, with `RCAM_SOURCEMAP=1`, proves
 * the same checks can fail: without it the "no maps" result could be a check that never
 * looks at anything.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const viteBin = join(repoRoot, "node_modules", "vite", "bin", "vite.js");

interface Build {
  dir: string;
  files: string[];
}

/** `vite build` into a new folder, with the environment `npm run build` would have. */
function buildWeb(sourcemapOn: boolean): Build {
  const dir = mkdtempSync(join(tmpdir(), `rcam-web-${sourcemapOn ? "maps" : "ship"}-`));
  // The test runs under vitest, which sets NODE_ENV=test; `vite build` must see the value a
  // plain `npm run build` gives it, or it may not build for production.
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.NODE_ENV;
  delete env.RCAM_SOURCEMAP;
  if (sourcemapOn) env.RCAM_SOURCEMAP = "1";
  execFileSync(process.execPath, [viteBin, "build", "--outDir", dir, "--emptyOutDir"], {
    cwd: repoRoot,
    env,
    stdio: "pipe",
    timeout: 300_000,
  });
  return { dir, files: readdirSync(dir, { recursive: true }) as string[] };
}

const isMap = (file: string) => file.endsWith(".map");
const isCode = (file: string) => /\.(m?js|css)$/.test(file);

describe("the web build publishes no source maps", () => {
  let shipped: Build;
  let withMaps: Build;

  beforeAll(() => {
    shipped = buildWeb(false);
    withMaps = buildWeb(true);
  }, 600_000);

  afterAll(() => {
    for (const build of [shipped, withMaps]) {
      if (build) rmSync(build.dir, { recursive: true, force: true });
    }
  });

  it("writes no .map file, from the app or from public/", () => {
    expect(shipped.files.filter(isMap)).toEqual([]);
  });

  it("writes no script or stylesheet that points at a map", () => {
    for (const file of shipped.files.filter(isCode)) {
      expect(readFileSync(join(shipped.dir, file), "utf8"), file).not.toContain("sourceMappingURL");
    }
  });

  it("control: the shipped build has code to check, so the two checks above are not empty", () => {
    expect(shipped.files.filter(isCode).length).toBeGreaterThan(0);
  });

  it("control: with RCAM_SOURCEMAP=1 the build does write maps and pointers to them", () => {
    expect(withMaps.files.filter(isMap).length).toBeGreaterThan(0);
    const pointed = withMaps.files
      .filter(isCode)
      .some((file) => readFileSync(join(withMaps.dir, file), "utf8").includes("sourceMappingURL"));
    expect(pointed).toBe(true);
  });
});
