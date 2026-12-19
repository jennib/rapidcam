/**
 * RapidCAM headless CLI — lets scripts and AI agents drive the author →
 * validate → post → look loop without a human in the browser.
 *
 *   npm run cli -- validate <file.rcam>
 *   npm run cli -- post <file.rcam> [-o <dir>]
 *   npm run cli -- render <file.rcam> [-o <out.png>]
 *   npm run cli -- open <file.rcam> [--url <base>]
 *   npm run cli -- decode "<share-url>" [-o <out.rcam>]
 *   npm run cli -- plugin-check <plugin.js> [--generator <id>] [--param k=v]… [--rcam <design.rcam>] [--tools <library file>] [-o <out.rcam>]
 *
 * Exit codes: 0 success (warnings allowed), 1 findings/errors, 2 usage.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { buildErrorReport } from "../src/io/aiCheck";
import { mergeRcamText, postRcamText, validateRcamText } from "./core";

const USAGE = `RapidCAM CLI

Usage:
  rapidcam validate <file.rcam>            schema + load + constraint-solve checks
  rapidcam post <file.rcam> [-o <dir>]     generate G-code (.nc) + Apollo pre-flight lint
  rapidcam render <file.rcam> [-o <png>]   render the design to a PNG (headless Chromium)
  rapidcam open <file.rcam> [--url <base>] validate, then open the design in the browser
                                           (share-link URL; default base https://rapidcam.app/)
  rapidcam merge <base> <ours> <theirs> [-o <out>]
                                           three-way merge two edited designs, keyed by id
                                           rather than by line. Writes over <ours> unless -o
                                           is given, and exits non-zero on a conflict — the
                                           contract a git merge driver needs. Install without
                                           a checkout of this repo — one dependency-free file:
                                             curl -O https://rcamhub.com/rcam-merge.mjs
                                             git config merge.rcam.driver "node /abs/path/rcam-merge.mjs %O %A %B"
                                             echo "*.rcam merge=rcam" >> .gitattributes
                                           Guide: https://rcamhub.com/docs/version-control.md
  rapidcam decode "<share-url>" [-o <out.rcam>]
                                           turn a share link (File > Copy Share Link) back into
                                           .rcam JSON — quote the URL so the shell keeps the #…
                                           fragment; prints to stdout unless -o is given
  rapidcam plugin-check <plugin.js> [--generator <id>] [--param name=value]… [--rcam <design.rcam>] [--tools <file>]
                           [-o <out.rcam>]
                                           check a plugin as the app's installer does, insert
                                           each generator into a fresh design and report what
                                           it draws; -o writes that design for validate/post/
                                           render. Each post-processor is shown writing
                                           RapidCAM's test job; with --rcam it also writes that
                                           design, and every program is held to the GRBL one
                                           move by move (exit 1 on any error). Each selection
                                           command runs on RapidCAM's test selection; with --rcam
                                           also on that design with every shape selected, and -o
                                           writes the changed design when the plugin has no
                                           generators. Runs the plugin's
                                           code in this process, with no sandbox: check only
                                           files you would run yourself.
                                           Guide: https://rapidcam.app/docs/plugins.md

The published authoring contract for .rcam files:
  guide   https://rcamhub.com/docs/rcam-format-v3.md
  schema  https://rcamhub.com/schema/rcam-v3.schema.json`;

function argValue(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  if (i === -1 || i === args.length - 1) return undefined;
  return args[i + 1];
}

function readInput(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (e) {
    console.error(`cannot read ${path}: ${(e as Error).message}`);
    process.exit(2);
  }
}

function baseNameOf(path: string): string {
  return basename(path).replace(/\.rcam$/i, "");
}

async function main(): Promise<number> {
  const [cmd, target, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log(USAGE);
    return cmd ? 0 : 2;
  }
  if (!target) {
    console.error(`missing <file.rcam>\n\n${USAGE}`);
    return 2;
  }

  switch (cmd) {
    case "validate": {
      const result = validateRcamText(readInput(target));
      if (result.issues.length === 0) {
        console.log(`OK — ${basename(target)} passed schema, load, and solver checks.`);
        return 0;
      }
      console.log(buildErrorReport(result, basename(target)));
      return result.ok ? 0 : 1;
    }

    case "post": {
      const outDir = resolve(argValue(rest, "-o") ?? dirname(resolve(target)));
      let post: ReturnType<typeof postRcamText>;
      try {
        post = postRcamText(readInput(target), baseNameOf(target));
      } catch (e) {
        console.error(`post failed: ${(e as Error).message}`);
        return 1;
      }
      mkdirSync(outDir, { recursive: true });
      let lintErrors = 0;
      for (const w of post.warnings) console.log(`Warning · ${w}`);
      for (const p of post.programs) {
        const outPath = join(outDir, p.name);
        writeFileSync(outPath, p.gcode);
        console.log(`wrote ${outPath} (${p.gcode.split("\n").length} lines)`);
        for (const f of p.lint) {
          if (f.severity === "error") lintErrors++;
          console.log(`  ${f.severity === "error" ? "Error" : "Warning"} [${f.code}] ${f.message}`);
        }
      }
      if (lintErrors) {
        console.error(
          `\n${lintErrors} pre-flight lint error${lintErrors === 1 ? "" : "s"} — the files were written, but review before running them.`,
        );
        return 1;
      }
      return 0;
    }

    case "merge": {
      const [oursPath, theirsPath] = rest;
      if (!oursPath || !theirsPath) {
        console.error(`merge needs <base> <ours> <theirs>

${USAGE}`);
        return 2;
      }
      // Git hands the driver the ancestor, our side and their side, and expects
      // the result written over OUR path (%A). -o exists so the same command is
      // testable, and usable by hand, without clobbering an input.
      const outPath = resolve(argValue(rest, "-o") ?? oursPath);
      let outcome: ReturnType<typeof mergeRcamText>;
      try {
        outcome = mergeRcamText(readInput(target), readInput(oursPath), readInput(theirsPath));
      } catch (e) {
        console.error(`merge failed: ${(e as Error).message}`);
        return 1;
      }
      // Written even when conflicted: the result is a complete, loadable design
      // with our side kept wherever the two disagreed, so it can be opened and
      // looked at. A file of conflict markers would not even parse.
      writeFileSync(outPath, outcome.text);
      console.log(`wrote ${outPath}`);
      for (const c of outcome.conflicts) console.log(`  Conflict · ${c.where}: ${c.reason}`);
      for (const i of outcome.check.issues) console.log(`  ${i.severity === "error" ? "Error" : "Warning"} [${i.check}] ${i.message}`);
      if (outcome.ok) {
        console.log("merged cleanly.");
        return 0;
      }
      console.error(
        `
${outcome.conflicts.length} conflict${outcome.conflicts.length === 1 ? "" : "s"} — review ${basename(outPath)} before committing.`,
      );
      return 1;
    }

    case "render": {
      const out = resolve(argValue(rest, "-o") ?? `${baseNameOf(target)}.png`);
      const { renderRcam } = await import("./render");
      await renderRcam(resolve(target), out);
      console.log(`wrote ${out}`);
      return 0;
    }

    case "open": {
      const content = readInput(target);
      const result = validateRcamText(content);
      if (!result.ok) {
        console.log(buildErrorReport(result, basename(target)));
        console.error("\nrefusing to open an invalid design — fix the errors above first.");
        return 1;
      }
      const { buildOpenUrl, launchBrowser } = await import("./open");
      const url = await buildOpenUrl(content, argValue(rest, "--url") ?? undefined);
      launchBrowser(url);
      console.log(
        `opened "${baseNameOf(target)}" in the browser (${url.length}-char link; the design stays client-side).`,
      );
      for (const i of result.issues) console.log(`  Warning [${i.check}] ${i.message}`);
      return 0;
    }

    case "decode": {
      const { decodeShareUrl } = await import("./decode");
      let json: string;
      try {
        json = await decodeShareUrl(target);
      } catch (e) {
        console.error(`decode failed: ${(e as Error).message}`);
        return 1;
      }
      const out = argValue(rest, "-o");
      if (out) {
        const outPath = resolve(out);
        writeFileSync(outPath, json);
        console.error(`wrote ${outPath}`); // stderr: stdout stays JSON-only
      } else {
        console.log(json);
      }
      return 0;
    }

    case "plugin-check": {
      const { checkPluginSource, formatPluginCheck } = await import("./pluginCheck");
      const params: Record<string, number> = {};
      for (let i = 0; i < rest.length; i++) {
        if (rest[i] !== "--param") continue;
        const m = /^([^=]+)=(.+)$/.exec(rest[i + 1] ?? "");
        const v = m ? Number(m[2]) : Number.NaN;
        if (!m || !Number.isFinite(v)) {
          console.error(`--param needs name=number, got "${rest[i + 1] ?? ""}"`);
          return 2;
        }
        params[m[1]] = v;
      }
      const result = await checkPluginSource(readInput(target), {
        generatorId: argValue(rest, "--generator"),
        params,
        ...(argValue(rest, "--rcam") ? { rcam: readInput(argValue(rest, "--rcam")!) } : {}),
        ...(argValue(rest, "--tools")
          ? {
              toolsFile: {
                name: basename(argValue(rest, "--tools")!),
                bytes: new Uint8Array(readFileSync(resolve(argValue(rest, "--tools")!))),
              },
            }
          : {}),
      });
      console.log(formatPluginCheck(result));
      const out = argValue(rest, "-o");
      if (result.ok && out) {
        // A commands-only plugin has no generated design: -o writes what its first command made of --rcam.
        const changed = result.generators.length === 0 ? result.commands.find((c) => c.design && "rcam" in c.design) : undefined;
        writeFileSync(resolve(out), changed?.design && "rcam" in changed.design ? changed.design.rcam : result.rcam);
        console.error(`wrote ${resolve(out)}`);
      }
      const postErrors = result.ok
        ? result.posts.some(
            (p) => p.designError || p.design?.some((d) => d.findings.some((f) => f.severity === "error")),
          )
        : true;
      const readErrors = result.ok && result.importers.some((r) => r.readError);
      return result.ok && !postErrors && !readErrors ? 0 : 1;
    }

    default:
      console.error(`unknown command "${cmd}"\n\n${USAGE}`);
      return 2;
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error((e as Error).stack ?? String(e));
    process.exit(1);
  },
);
