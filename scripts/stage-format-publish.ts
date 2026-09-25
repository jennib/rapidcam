/**
 * Assemble the public `rcam-format` mirror tree from this repository.
 *
 * Option A of "open-source the format": this repo stays the single source of
 * truth, and a CI step (after `npm run validate` passes) runs this script to
 * stage exactly the published contract — the schema, the authoring guide, the
 * examples, `llms.txt`, and the merge driver — into a directory that is then
 * pushed to the public mirror. Nothing here edits the source files; it only
 * reads them and writes the mirror layout, so the two cannot disagree.
 *
 * The one transformation is intentional: the guide links the schema at its repo
 * path (`../public/schema/…`); in the mirror the schema sits at the repo root
 * (`../schema/…`), matching the canonical URL. The rewrite is checked (no
 * `public/` reference may survive), so a new such link would trip the test.
 */

import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assembleLlmsFull } from "./llmsFull";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Prefixed to the merge driver so a bare file has an unambiguous license. */
const MERGE_DRIVER_HEADER = `// SPDX-License-Identifier: MIT
//
// rcam-merge.mjs — the dependency-free .rcam three-way git merge driver.
// Bundled from the RapidCAM source by scripts/build-merge-driver.ts. MIT licensed;
// see LICENSE-MIT.
//
`;

export interface StageOptions {
  /** Path to the built merge driver; defaults to dist/rcam-merge.mjs. */
  mergeDriverPath?: string;
  /** Where the mirror's own files (README, LICENSE, CI) live; defaults to format-mirror/. */
  staticDir?: string;
}

export interface StageResult {
  /** Written file paths, relative to outDir. */
  files: string[];
  exampleCount: number;
}

/** Recursively list relative paths under `dir`, sorted. */
function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      for (const child of walk(join(dir, entry.name))) out.push(`${entry.name}/${child}`);
    } else {
      out.push(entry.name);
    }
  }
  return out.sort();
}

export function stageFormatPublish(outDir: string, opts: StageOptions = {}): StageResult {
  const target = resolve(outDir);
  const safe = resolve(repoRoot);
  if (target === safe || target === resolve(dirname(safe))) {
    throw new Error(`refusing to stage into ${target}: it would overwrite the repository`);
  }

  const read = (rel: string) => readFileSync(join(repoRoot, rel), "utf8");

  // The guide is the one file whose internal link needs moving for the mirror.
  const rewriteGuide = (text: string): string => {
    const rewritten = text.replaceAll("public/schema/", "schema/");
    if (rewritten.includes("public/schema")) {
      throw new Error(
        "docs/rcam-format-v3.md still references `public/schema` after rewrite — update the rewrite rule",
      );
    }
    return rewritten;
  };

  const formatGuide = rewriteGuide(read("docs/rcam-format-v3.md"));
  const schemaText = read("public/schema/rcam-v3.schema.json");
  const aiGuide = read("docs/ai-integration.md");
  const versionControl = read("docs/version-control.md");
  const llmsTxt = read("public/llms.txt");

  const mergeDriverPath = resolve(opts.mergeDriverPath ?? join(repoRoot, "dist", "rcam-merge.mjs"));
  if (!existsSync(mergeDriverPath)) {
    throw new Error(`${mergeDriverPath} not found — run \`npm run build:merge-driver\` first`);
  }
  const mergeDriver = MERGE_DRIVER_HEADER + readFileSync(mergeDriverPath, "utf8");

  const staticDir = resolve(opts.staticDir ?? join(repoRoot, "format-mirror"));
  if (!existsSync(staticDir)) {
    throw new Error(`${staticDir} not found`);
  }

  const examples = readdirSync(join(repoRoot, "examples"))
    .filter((f) => f.endsWith(".rcam"))
    .sort();

  const write = (rel: string, content: string): string => {
    const abs = join(target, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
    return rel;
  };

  const files: string[] = [];

  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });

  // Mirror-owned static files first (README, LICENSE, CI, check script).
  cpSync(staticDir, target, { recursive: true });
  for (const f of walk(staticDir)) files.push(f);

  files.push(write("schema/rcam-v3.schema.json", schemaText));
  files.push(write("docs/rcam-format-v3.md", formatGuide));
  files.push(write("docs/ai-integration.md", aiGuide));
  files.push(write("docs/version-control.md", versionControl));
  files.push(write("llms.txt", llmsTxt));
  files.push(
    write(
      "llms-full.txt",
      assembleLlmsFull({ llmsTxt, formatGuide, schema: schemaText, aiGuide, versionControl }),
    ),
  );
  files.push(write("examples/index.json", `${JSON.stringify(examples, null, 2)}\n`));
  for (const name of examples) {
    files.push(write(`examples/${name}`, readFileSync(join(repoRoot, "examples", name), "utf8")));
  }
  files.push(write("rcam-merge.mjs", mergeDriver));

  return { files: files.sort(), exampleCount: examples.length };
}

async function main(): Promise<void> {
  const outIdx = process.argv.indexOf("--out");
  const outDir = outIdx === -1 ? join(repoRoot, "dist", "format-mirror") : process.argv[outIdx + 1];
  if (!outDir) throw new Error("--out requires a path");
  const result = stageFormatPublish(outDir);
  console.log(
    `staged ${result.files.length} files (${result.exampleCount} examples) into ${outDir}`,
  );
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((error) => {
    console.error(`stage-format-publish failed: ${(error as Error).message}`);
    process.exit(1);
  });
}
