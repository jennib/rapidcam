/**
 * Regenerate every example that has a builder. `npm run examples`.
 *
 * Run this after changing a builder or the kit; the reproducibility guard in
 * `test/examplesReproducible.test.ts` fails until the committed files match.
 */
import { writeExample } from "./exampleKit";
import { EXAMPLES, NOT_YET_BUILT } from "./examples";

for (const ex of EXAMPLES) {
  writeExample(ex.file, await ex.build(), ex.name);
  console.log(`  wrote ${ex.file}`);
}
console.log(
  `${EXAMPLES.length} example(s) regenerated; ${NOT_YET_BUILT.length} still hand-authored.`,
);
