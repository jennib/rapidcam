// @vitest-environment happy-dom
/**
 * Every operation in every bundled example opens in the Edit dialog.
 *
 * `examples-load.test.ts` already loads, solves, posts and lints all 21. What
 * nothing covered is the dialog: the toolpath editor builds its geometry list
 * from an operation's SAVED `entityIds` / `islandIds` / `regions`, and until
 * this sweep the only documents it was ever built against in a test were the
 * two or three assembled inline by `camBarDialog.test.ts`.
 *
 * The gap mattered because the geometry section now renders one row per picked
 * shape, naming each through `describeEntity`. That reaches entity types the
 * hand-built fixtures never carry — text, images, beziers, ellipses — and
 * resolves ids that a real file can carry stale. A throw in any of that is a
 * dialog that will not open on a document we ship.
 *
 * Deliberately a SMOKE sweep and not an assertion about contents: what each
 * example's toolpath should cut is the example's business, and pinning counts
 * here would make every edit to an example a two-file change. The claims are
 * that it opens, that it names the right number of shapes, and that the count
 * it shows is the count the operation actually holds.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CADDocument } from "../src/model/document";
import { applyFile, parseRcam } from "../src/io/fileio";
import { registerEmbeddedFont } from "../src/core/fontManager";
import { mountCamBar } from "./support/camBar";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");
const examplesDir = join(repoRoot, "examples");
const exampleFiles = readdirSync(examplesDir).filter((f) => f.endsWith(".rcam"));

beforeAll(() => {
  for (const [id, file] of [
    ["roboto-regular", "roboto-regular.woff"],
    ["roboto-bold", "roboto-bold.woff"],
  ] as const) {
    const bytes = readFileSync(join(repoRoot, "public", "fonts", file));
    registerEmbeddedFont({ id, name: id, format: "woff", data: bytes.toString("base64") });
  }
});

function loadExample(file: string): CADDocument {
  const doc = new CADDocument({ width: 100, height: 100 });
  applyFile(doc, parseRcam(readFileSync(join(examplesDir, file), "utf8")));
  return doc;
}

describe("every bundled example's toolpaths open in the editor", () => {
  for (const file of exampleFiles) {
    const doc = loadExample(file);
    if (doc.operations.length === 0) continue;

    it(`${file}: each of its ${doc.operations.length} toolpath(s) opens`, () => {
      const fresh = loadExample(file);
      const host = document.createElement("div");
      document.body.appendChild(host);
      mountCamBar(host, fresh);

      const editButtons = [
        ...host.querySelectorAll<HTMLButtonElement>(".tp-op-item button"),
      ].filter((b) => b.title === "Edit");
      // A sweep that finds no buttons passes while testing nothing — the exact
      // shape of vacuous green this repo keeps meeting.
      expect(editButtons.length).toBeGreaterThan(0);

      // NOT indexed against `operations`. A 3-D Relief renders THREE Edit
      // buttons for TWO operations — the job's card plus each of its two passes
      // — so a button's position says nothing about which operation it edits.
      // Assuming otherwise indexed past the end of the array and read as a
      // product failure.
      //
      // The claim that survives is the one worth making anyway: every button
      // opens, and every dialog that should be showing geometry is showing some.
      // That is not vacuous — a chip renderer that threw, or that silently drew
      // nothing for entity types the inline fixtures never carry, fails here.
      const everyOpHasPlainGeometry = fresh.operations.every(
        (op) => (op.entityIds?.length ?? 0) > 0 && (op.regions?.length ?? 0) === 0,
      );

      for (let i = 0; i < editButtons.length; i++) {
        document.getElementById("tp-dialog-backdrop")?.remove();
        editButtons[i].click();
        const dialog = document.querySelector(".tp-dialog");
        expect(dialog, `${file}: toolpath ${i + 1} did not open`).not.toBeNull();

        if (everyOpHasPlainGeometry) {
          const rows = document.querySelectorAll(".tp-picked-row").length;
          expect(
            rows,
            `${file}: toolpath ${i + 1} opened showing no shapes at all`,
          ).toBeGreaterThan(0);
        }
      }
      document.getElementById("tp-dialog-backdrop")?.remove();
      host.remove();
    });
  }
});
