/**
 * Bundle the `.rcam` merge driver into one dependency-free file that plain
 * `node` can run, emitted next to the schema and the format guide the site
 * already publishes.
 *
 * A separate build because it is a different target: the app is a browser
 * bundle, this is a Node program. It is small enough to be worth checking —
 * `src/io/rcamMerge.ts` imports exactly one thing, and that import is
 * `import type`, so it is erased. If this bundle ever grows past a few tens of
 * kB, something with real dependencies has been pulled into the merge and the
 * "runs anywhere with node" promise is gone; the size assertion below is there
 * to make that loud rather than gradual.
 */

import { statSync } from "node:fs";
import { join } from "node:path";
import { build } from "vite";

const OUT_DIR = "dist";
const OUT_FILE = "rapidcam-merge.mjs";

/**
 * Generous next to the ~10 kB this actually is, tight enough that pulling in
 * `fileio` (and with it the document model, solver and CAM stack) blows it.
 */
const MAX_BYTES = 60_000;

async function main(): Promise<number> {
  await build({
    configFile: false,
    logLevel: "warn",
    build: {
      outDir: OUT_DIR,
      emptyOutDir: false, // the app build owns dist/; only add to it
      target: "node18",
      minify: false, // a driver someone may read before running it
      sourcemap: false,
      lib: {
        entry: "cli/mergeDriver.ts",
        formats: ["es"],
        fileName: () => OUT_FILE,
      },
      rollupOptions: { external: ["node:fs", "node:path"] },
    },
  });

  const path = join(OUT_DIR, OUT_FILE);
  const { size } = statSync(path);
  if (size > MAX_BYTES) {
    console.error(
      `${path} is ${size} bytes, over the ${MAX_BYTES} cap — something with real dependencies has been pulled into the merge.`,
    );
    return 1;
  }
  console.log(`wrote ${path} (${size} bytes)`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(`merge-driver build failed: ${(e as Error).message}`);
    process.exit(1);
  },
);
