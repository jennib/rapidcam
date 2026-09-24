/**
 * The `.rcam` merge driver as a standalone program.
 *
 * `cli/rapidcam.ts merge` does the same job and more — it also runs the full
 * `validate` pass on the result — but it needs this repository checked out and
 * `tsx` to run it. RapidCAM is a web app, so the people most likely to keep
 * designs in git have neither. This entry exists to be BUILT into one
 * dependency-free file (`dist/rcam-merge.mjs`, served from the site next to
 * the schema and the format guide) that plain `node` can run:
 *
 *   git config merge.rcam.driver "node ~/rcam-merge.mjs %O %A %B"
 *
 * It is deliberately the smaller tier. The deep checks — dangling references,
 * whether the constraint system still solves, whether the toolpaths still cut
 * anything — live in `checkRcamText`, which pulls in the document model, the
 * solver, the CAM stack, a schema validator and the bundled fonts. Bundling
 * those here would be worse than not having them: without the font files a
 * design dimensioned to the ink width of a word measures a DIFFERENT width and
 * the checks would report confidently wrong numbers. So this merges, reports
 * what the merge itself can see, and says where the rest lives.
 */

import { readFileSync, writeFileSync } from "node:fs";
import type { RcamFile } from "../src/io/fileio";
import { mergeRcam } from "../src/io/rcamMerge";

const USAGE = `rcam-merge — three-way merge for .rcam designs

  node rcam-merge.mjs <base> <ours> <theirs> [-o <out>]

Writes the merge over <ours> (what git's %A expects) unless -o is given, and
exits non-zero when something needs a person. As a git merge driver:

  git config merge.rcam.name "RapidCAM .rcam merge"
  git config merge.rcam.driver "node /path/to/rcam-merge.mjs %O %A %B"
  echo "*.rcam merge=rcam" >> .gitattributes

For the deeper checks — dangling references, whether it still solves, whether
the toolpaths still cut — run \`rapidcam validate\` on the result.`;

/** Parse a `.rcam`, refusing anything this tier cannot safely handle. */
function read(path: string): Record<string, unknown> {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    throw new Error(`cannot read ${path}: ${(e as Error).message}`);
  }
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch (e) {
    throw new Error(`${path} is not valid JSON: ${(e as Error).message}`);
  }
  const version = (file as { version?: unknown })?.version;
  // Upgrading v1/v2 means running the migrations in fileio, which is exactly
  // the dependency weight this tier exists to avoid. Say so rather than
  // guessing at an older shape and merging something subtly wrong.
  if (version !== 3) {
    throw new Error(
      `${path} is version ${String(version)}; this driver reads version 3. Open and re-save it in RapidCAM first.`,
    );
  }
  return file as Record<string, unknown>;
}

export function main(argv: string[]): number {
  const args = argv.slice(2);
  if (args.length === 0 || args[0] === "-h" || args[0] === "--help") {
    console.log(USAGE);
    return args.length === 0 ? 2 : 0;
  }
  const [basePath, oursPath, theirsPath] = args;
  if (!basePath || !oursPath || !theirsPath) {
    console.error(`merge needs <base> <ours> <theirs>\n\n${USAGE}`);
    return 2;
  }
  const flag = args.indexOf("-o");
  const outPath = flag !== -1 && args[flag + 1] ? args[flag + 1] : oursPath;

  let result: ReturnType<typeof mergeRcam>;
  try {
    result = mergeRcam(
      read(basePath) as unknown as RcamFile,
      read(oursPath) as unknown as RcamFile,
      read(theirsPath) as unknown as RcamFile,
    );
  } catch (e) {
    console.error((e as Error).message);
    return 1;
  }

  // Written even when conflicted: the result is a complete, loadable design
  // with our side kept wherever the two disagreed. A file of conflict markers
  // would not parse, leaving nothing to open and look at.
  writeFileSync(outPath, `${JSON.stringify(result.merged, null, 2)}\n`);
  // The shape first, the address second. `entities[ent-mfk3-a7b2].p0.x` is
  // exact and unfindable by eye; "Circle ⌀8.00 mm at (120.0, 45.0) mm" is what
  // sends someone to the right hole. Both are printed — the id is what you
  // search the file for once you know which one you want.
  for (const c of result.conflicts) {
    console.log(c.what ? `  Conflict · ${c.what}` : `  Conflict · ${c.where}`);
    console.log(`      ${c.reason}`);
    // The value that was discarded, next to the one that survived. Resolving a
    // conflict is choosing between the two, and a report that shows only the
    // winner is not enough to choose with.
    if (c.ours !== undefined) console.log(`      yours ${c.ours}  ·  theirs ${c.theirs}`);
    if (c.what) console.log(`      ${c.where}`);
  }
  if (result.ok) {
    console.log(`merged cleanly into ${outPath}`);
    return 0;
  }
  console.error(
    `\n${result.conflicts.length} conflict${result.conflicts.length === 1 ? "" : "s"} — review ${outPath} before committing.`,
  );
  return 1;
}

// Only when run as a program, so the test can import `main` and call it.
if (process.argv[1] && /rcam-merge|mergeDriver/.test(process.argv[1])) {
  process.exit(main(process.argv));
}
