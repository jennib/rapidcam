import { existsSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import mainConfig, { base } from "../electron-builder.config.mjs";
import legacyConfig from "../electron-builder.legacy-mac.config.mjs";
import storeConfig from "../electron-builder.store.config.mjs";

/**
 * Nothing the desktop shell loads at start-up may need a package, or a file the installer
 * leaves out.
 *
 * The installer ships `dist/**`, `dist-electron/**` and `package.json`, and NOT `node_modules`.
 * 2.1.1's `main.ts` imported `./mcpLive.js` statically; that pulls in the MCP SDK and zod, so
 * the packaged app would have died at launch with ERR_MODULE_NOT_FOUND. Nothing here caught it
 * (`npm run desktop` and every unit test run with `node_modules` present); it never reached
 * users only because that release stayed a draft.
 *
 * This walks the shell's imports instead of forbidding the one import that bit. A new
 * `import { x } from "some-package"` in `main.ts`, or in any file `main.ts` reaches, fails here.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const SHELL_ENTRIES = ["main.ts", "preload.cts"];

type ReadSource = (file: string) => string | undefined;

interface ShellCheck {
  /** The shell's source files, by name inside `electron/`: `main.ts`, `preload.cts`, ... */
  read: ReadSource;
  /** `dist-electron/<name>.js` paths the installer's `files` leaves out. */
  excluded: (output: string) => boolean;
}

/** Block comments only: an import inside a JSDoc example must not count. */
const stripBlockComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "");

/**
 * `import … from "x"`, `import "x"`, `export … from "x"`. Line-anchored, so a commented-out
 * line never matches. `import type` / `export type` are erased by the compiler, so they need
 * nothing at run time and are skipped.
 */
const STATIC_IMPORT = /^[ \t]*(?:import|export)\s+(?!type\b)(?:[^;'"`]*?\sfrom\s+)?["']([^"']+)["']/gm;
const REQUIRE = /\brequire\(\s*["']([^"']+)["']\s*\)/g;
const DYNAMIC_IMPORT = /\bimport\(\s*["']([^"']+)["']\s*\)/g;
/** A relative `import()` sitting inside `if (!app.isPackaged) {`. */
const GUARDED_DYNAMIC_IMPORT = /if\s*\(\s*!app\.isPackaged\s*\)\s*\{[\s\S]{0,300}?import\(\s*["'](\.[^"']+)["']\s*\)/g;

const matches = (re: RegExp, src: string) => [...src.matchAll(re)].map((m) => m[1]);

/** `./mcpLive.js` written in a `.ts` file means the sibling `mcpLive.ts` (TypeScript NodeNext). */
function sourceFor(spec: string, read: ReadSource): string | undefined {
  const bare = spec.replace(/^\.\//, "");
  const candidates = [
    bare.replace(/\.js$/, ".ts"),
    bare.replace(/\.cjs$/, ".cts"),
    bare.replace(/\.mjs$/, ".mts"),
    `${bare}.ts`,
  ];
  return candidates.find((c) => read(c) !== undefined);
}

/** `mcpLive.ts` compiles to `dist-electron/mcpLive.js`; `preload.cts` to `preload.cjs`. */
const outputFor = (source: string) =>
  `dist-electron/${source.replace(/\.cts$/, ".cjs").replace(/\.mts$/, ".mjs").replace(/\.ts$/, ".js")}`;

function isRuntimeBuiltin(spec: string): boolean {
  return spec === "electron" || spec.startsWith("node:") || builtinModules.includes(spec);
}

/** Every reason the shell, started from `entries`, could fail to load once packaged. */
function shellViolations(entries: string[], { read, excluded }: ShellCheck): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();

  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const src = stripBlockComments(read(file) ?? "");

    for (const spec of [...matches(STATIC_IMPORT, src), ...matches(REQUIRE, src)]) {
      if (isRuntimeBuiltin(spec)) continue;
      if (!spec.startsWith(".")) {
        problems.push(`${file} imports "${spec}", a package; node_modules is not packaged`);
        continue;
      }
      const target = sourceFor(spec, read);
      if (!target) {
        problems.push(`${file} imports "${spec}", which is not a file in electron/`);
      } else if (excluded(outputFor(target))) {
        problems.push(`${file} imports "${spec}", which the installer leaves out`);
      } else {
        visit(target);
      }
    }

    const guarded = new Set(matches(GUARDED_DYNAMIC_IMPORT, src));
    for (const spec of matches(DYNAMIC_IMPORT, src)) {
      if (isRuntimeBuiltin(spec)) continue;
      if (!spec.startsWith(".")) {
        problems.push(`${file} import()s "${spec}", a package; node_modules is not packaged`);
        continue;
      }
      const target = sourceFor(spec, read);
      if (!target) {
        problems.push(`${file} import()s "${spec}", which is not a file in electron/`);
      } else if (excluded(outputFor(target))) {
        // Left out of the installer on purpose, so it may only be reached from a checkout.
        if (!guarded.has(spec)) {
          problems.push(`${file} import()s "${spec}", which the installer leaves out, outside \`if (!app.isPackaged)\``);
        }
      } else {
        visit(target);
      }
    }
  };

  for (const entry of entries) visit(entry);
  return problems;
}

// --- the checker itself ------------------------------------------------------------------

/** A shell made of `files`, with `omitted` outputs left out of the installer. */
function shell(files: Record<string, string>, omitted: string[] = []) {
  return {
    read: (file: string) => files[file],
    excluded: (output: string) => omitted.includes(output),
  };
}

const check = (files: Record<string, string>, omitted: string[] = []) =>
  shellViolations(["main.ts"], shell(files, omitted));

describe("the checker flags what would fail in a packaged app", () => {
  it("accepts electron, node: modules and bare Node built-ins", () => {
    expect(
      check({
        "main.ts": 'import { app } from "electron";\nimport { join } from "node:path";\nimport fs from "fs";\n',
      }),
    ).toEqual([]);
  });

  it("flags a package imported statically", () => {
    expect(check({ "main.ts": 'import { z } from "zod";\n' })).toEqual([
      'main.ts imports "zod", a package; node_modules is not packaged',
    ]);
  });

  it("flags a package imported across lines, as a side effect, or re-exported", () => {
    const src = 'import {\n  a,\n  b,\n} from "zod";\nimport "left-pad";\nexport * from "lodash";\nexport { x } from "dayjs";\n';
    expect(check({ "main.ts": src })).toHaveLength(4);
  });

  it("flags require() of a package, which is how a .cts preload would load one", () => {
    expect(check({ "main.ts": 'const z = require("zod");\n' })).toHaveLength(1);
  });

  it("flags a dynamic import of a package, which no isPackaged guard can rescue", () => {
    const src = 'if (!app.isPackaged) {\n  await import("zod");\n}\n';
    expect(check({ "main.ts": src })).toEqual([
      'main.ts import()s "zod", a package; node_modules is not packaged',
    ]);
  });

  it("walks into a relative file, and flags what IT imports", () => {
    expect(
      check({ "main.ts": 'import { go } from "./helper.js";\n', "helper.ts": 'import { z } from "zod";\n' }),
    ).toEqual(['helper.ts imports "zod", a package; node_modules is not packaged']);
  });

  it("does not loop on an import cycle", () => {
    expect(
      check({ "main.ts": 'import "./a.js";\n', "a.ts": 'import "./b.js";\n', "b.ts": 'import "./a.js";\n' }),
    ).toEqual([]);
  });

  it("flags a relative import of a file that does not exist", () => {
    expect(check({ "main.ts": 'import "./gone.js";\n' })).toEqual([
      'main.ts imports "./gone.js", which is not a file in electron/',
    ]);
  });

  it("flags a STATIC import of a file the installer leaves out", () => {
    expect(
      check({ "main.ts": 'import { go } from "./devOnly.js";\n', "devOnly.ts": "" }, ["dist-electron/devOnly.js"]),
    ).toEqual(['main.ts imports "./devOnly.js", which the installer leaves out']);
  });

  it("allows a dynamic import of a left-out file, only behind `if (!app.isPackaged)`", () => {
    const files = { "devOnly.ts": 'import { z } from "zod";\n' };
    const omitted = ["dist-electron/devOnly.js"];

    const guarded = 'if (!app.isPackaged) {\n  const { go } = await import("./devOnly.js");\n}\n';
    expect(check({ ...files, "main.ts": guarded }, omitted)).toEqual([]);

    const unguarded = 'const { go } = await import("./devOnly.js");\n';
    expect(check({ ...files, "main.ts": unguarded }, omitted)).toEqual([
      'main.ts import()s "./devOnly.js", which the installer leaves out, outside `if (!app.isPackaged)`',
    ]);

    const wrongGuard = 'if (app.isPackaged) {\n  await import("./devOnly.js");\n}\n';
    expect(check({ ...files, "main.ts": wrongGuard }, omitted)).toHaveLength(1);
  });

  it("walks into a dynamically imported file the installer DOES ship", () => {
    const files = { "main.ts": 'const m = await import("./lazy.js");\n', "lazy.ts": 'import { z } from "zod";\n' };
    expect(check(files)).toEqual(['lazy.ts imports "zod", a package; node_modules is not packaged']);
  });

  it("ignores imports in comments", () => {
    const src = '/**\n * Example:\n * import { z } from "zod";\n */\n// import "left-pad";\nimport { app } from "electron";\n';
    expect(check({ "main.ts": src })).toEqual([]);
  });

  it("does not mistake a type-only import for a runtime one: the compiler erases it", () => {
    expect(
      check({ "main.ts": 'import type { BrowserWindow } from "some-types-package";\nexport type { T } from "other";\n' }),
    ).toEqual([]);
  });

  it("reads preload.cts files (`.cjs` outputs) the same way", () => {
    expect(
      shellViolations(["preload.cts"], shell({ "preload.cts": 'import { contextBridge } from "electron";\nimport "./util.cjs";\n', "util.cts": 'import "zod";\n' })),
    ).toEqual(['util.cts imports "zod", a package; node_modules is not packaged']);
  });
});

// --- the real shell ----------------------------------------------------------------------

/** The `files` patterns that exclude something: `["!dist/**\/*.map", ...]` -> literal paths. */
function excludedOutputs(files: readonly string[]): (output: string) => boolean {
  const negated = files.filter((p) => p.startsWith("!")).map((p) => p.slice(1));
  // A literal path is all the shell has ever excluded. Anything with a glob in it that could
  // reach dist-electron is a pattern this checker does not understand: fail loudly, not quietly.
  for (const p of negated) {
    if (p.startsWith("dist-electron") && /[*?[{]/.test(p)) {
      throw new Error(`desktopShellImports: teach excludedOutputs about the glob "!${p}"`);
    }
  }
  return (output) => negated.includes(output);
}

const realShell = (): ShellCheck => ({
  read: (file) => {
    const path = join(repoRoot, "electron", file);
    return existsSync(path) ? readFileSync(path, "utf8") : undefined;
  },
  excluded: excludedOutputs(mainConfig.files as string[]),
});

describe("the real desktop shell", () => {
  it("starts from the files the package actually points at", () => {
    const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
    expect(pkg.main).toBe(outputFor("main.ts"));
    const main = readFileSync(join(repoRoot, "electron/main.ts"), "utf8");
    expect(main).toContain("preload.cjs"); // main.ts loads the preload, so it is an entry point too
    for (const entry of SHELL_ENTRIES) expect(existsSync(join(repoRoot, "electron", entry)), entry).toBe(true);
  });

  it("needs nothing from node_modules, and nothing the installer leaves out", () => {
    expect(shellViolations(SHELL_ENTRIES, realShell())).toEqual([]);
  });

  it("is not vacuous: the walk really reaches the files it is meant to", () => {
    // If the entry point were misread as empty, the test above would pass over nothing.
    const reached = new Set<string>();
    const probe: ShellCheck = {
      read: (file) => {
        const src = realShell().read(file);
        if (src !== undefined) reached.add(file);
        return src;
      },
      excluded: realShell().excluded,
    };
    shellViolations(SHELL_ENTRIES, probe);
    expect(reached.has("main.ts")).toBe(true);
    expect(reached.has("preload.cts")).toBe(true);
  });

  it("control: with the exclusion removed, the same walk finds the live server's packages", () => {
    // The live server is loaded with `import()` and left out of the installer, so the walk
    // checks its `if (!app.isPackaged)` guard instead of reading it. Were it packaged, it
    // would be walked, and it needs the MCP SDK and zod: which is the 2.1.1 crash.
    const problems = shellViolations(SHELL_ENTRIES, { ...realShell(), excluded: () => false });

    expect(problems.some((p) => p.startsWith('mcpLive.ts imports "@modelcontextprotocol/sdk'))).toBe(true);
    expect(problems.some((p) => p.startsWith('mcpLive.ts imports "zod"'))).toBe(true);
  });

  it("the dev-only live MCP server is left out of every installer", () => {
    // It is an unauthenticated 127.0.0.1 listener that `main.ts` starts only when
    // `!app.isPackaged`. Not packaged, a future change that loosens that condition fails on a
    // missing file instead of quietly starting it in a shipped build.
    for (const [name, config] of [
      ["main", mainConfig],
      ["legacy mac", legacyConfig],
      ["store", storeConfig],
    ] as const) {
      expect(config.files, name).toContain("!dist-electron/mcpLive.js");
    }
    // The legacy and store builds inherit `files` from the base. If one ever overrides it, it
    // has to carry the exclusion too: that is what this equality enforces.
    expect(legacyConfig.files).toEqual(base.files);
    expect(storeConfig.files).toEqual(base.files);
    // And it is the exclusion that makes the static-import check above bite: `mcpLive.js` is
    // built (electron/tsconfig.json includes it) and `dist-electron/**` is packaged.
    const tsconfig = JSON.parse(readFileSync(join(repoRoot, "electron/tsconfig.json"), "utf8"));
    expect(tsconfig.include).toContain("mcpLive.ts");
    expect(base.files).toContain("dist-electron/**");
  });
});
