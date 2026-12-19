import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { serializeDoc } from "../src/io/fileio";
import { EXAMPLES, NOT_YET_BUILT } from "../scripts/examples";

/**
 * A builder must still produce the file it is supposed to have produced.
 *
 * This is the guard the previous round of builders did not have, and the reason
 * all sixteen examples rotted. Six had builders; none was wired into any npm
 * script or checked by anything. Re-running `build-bolt-circle.ts` produced a
 * 34-line diff against its own committed output — every entity id, because
 * `uniqueId` is timestamp+random. So regenerating an example meant reviewing a
 * diff of noise, which meant nobody regenerated, which meant the builders
 * described documents that no longer existed and the files could only be edited
 * by hand.
 *
 * Three halves, and each covers a way the previous one reads green while an
 * example rots:
 *
 *  - every REGISTERED builder reproduces its committed bytes exactly;
 *  - the registry plus `NOT_YET_BUILT` accounts for every file in `examples/`;
 *  - every `scripts/build-*.ts` that builds an example IS registered.
 *
 * Without the second, converting one example and leaving fifteen hand-authored
 * gives a green run that reads as "the examples are guarded".
 *
 * The third was added after it caught four. `build-inlay-coaster.ts`,
 * `build-relief-medallion.ts`, `build-surfaced-sign-blank.ts` and
 * `build-tumbler-wrap.ts` all existed, were committed, were typechecked by #300
 * — and were imported by nothing. Their four examples sat in `NOT_YET_BUILT`, so
 * the first two checks were satisfied and said so, while every one of the four
 * had drifted from the file it claimed to build. A builder nothing runs is worse
 * than no builder: it reads as maintained.
 *
 * This one deliberately scans the DIRECTORY rather than the registry, because a
 * check derived from the registry can only ever confirm the registry agrees with
 * itself. The exclusion list below is explicit for the same reason.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("examples are reproducible from their builders", () => {
  it("the registry and the not-yet-built list together cover examples/", () => {
    const onDisk = readdirSync(join(repoRoot, "examples"))
      .filter((f) => f.endsWith(".rcam"))
      .sort();
    // Assert the instrument first: a wrong directory lists nothing and every
    // set comparison below then passes against two empty sets.
    expect(onDisk.length).toBeGreaterThan(10);

    const accounted = [
      ...EXAMPLES.map((e) => e.file.replace(/^examples\//, "")),
      ...NOT_YET_BUILT,
    ].sort();
    expect(accounted).toEqual(onDisk);
  });

  /**
   * `scripts/build-*.ts` files that are NOT example builders. Listed by hand so
   * that adding a real builder and forgetting to register it fails here rather
   * than being silently swept up by a clever pattern.
   */
  const NOT_EXAMPLE_BUILDERS = [
    "build-desktop-icon.ts", // renders build/icon.png, guarded by desktopBuild.test.ts
    "build-examples.ts", // the runner itself
    "build-font-catalogue.ts",
    "build-merge-driver.ts",
    "build-og-card.ts",
    "build-logo-png.ts", // renders public/rapidcam-logo.png, guarded by logoPng.test.ts
    "build-post-test-jobs.ts", // writes src/plugins/postTestJobs.ts, guarded by postPlugins.test.ts
    "build-vtdb-fixture.ts", // writes test/fixtures/vectric-sample.vtdb, read by toolImportPlugins.test.ts
  ];

  it("every builder in scripts/ is registered", () => {
    const builders = readdirSync(join(repoRoot, "scripts"))
      .filter((f) => /^build-.*\.ts$/.test(f))
      .filter((f) => !NOT_EXAMPLE_BUILDERS.includes(f))
      .sort();
    // Assert the instrument: a wrong directory or a pattern that matches nothing
    // makes the subset check below pass against an empty set.
    expect(builders.length).toBeGreaterThan(5);

    // `scripts/examples.ts` is the single place both consumers read, so its
    // import list is what "registered" means. Read as text rather than reflected
    // off EXAMPLES, because two builders can export the same file path and the
    // question here is whether the FILE is wired in at all.
    const registry = readFileSync(join(repoRoot, "scripts", "examples.ts"), "utf8");
    const unregistered = builders.filter((f) => !registry.includes(`./${f.replace(/\.ts$/, "")}`));

    expect(
      unregistered,
      "these builders are imported by nothing, so nothing checks they still " +
        "reproduce their example — register them in scripts/examples.ts or delete them",
    ).toEqual([]);
  });

  it("there is at least one builder to check", () => {
    // The positive control for the sweep below: an empty registry makes a `for`
    // over nothing, which is a green run that compared no bytes at all.
    expect(EXAMPLES.length).toBeGreaterThan(0);
  });

  for (const ex of EXAMPLES) {
    it(`${ex.file} matches its builder`, async () => {
      const built = `${JSON.stringify(serializeDoc(await ex.build(), ex.name), null, 2)}\n`;
      const committed = readFileSync(join(repoRoot, ex.file), "utf8");
      expect(built, `${ex.file} is out of date with its builder — run \`npm run examples\``).toBe(
        committed,
      );
    });
  }
});
