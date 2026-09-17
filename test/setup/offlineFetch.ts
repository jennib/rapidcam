/**
 * Serve `/schema/rcam-v3.schema.json` from disk to any `fetch` in the suite.
 *
 * `loadSchemaValidator` (ui/aiAssistantDialog.ts) fetches that path RELATIVE.
 * happy-dom's default origin is `http://localhost:3000`, so under test it
 * resolved to a port nothing is listening on, the fetch was caught, and the
 * loader returned `null`. The SCHEMA half of `checkRcamText` therefore never ran
 * under test — including on `ProjectManager.reviewOpenedFile`, which is the fix
 * for the old "File → Open does not validate against the schema" defect. The
 * review could have become a no-op in production and no test would have noticed.
 *
 * Serving the real file makes tests exercise the production path instead of its
 * fallback. Anything that is not that path is delegated to the original `fetch`,
 * so no test's network behaviour changes but this one.
 *
 * It also removes the `ECONNREFUSED ::1:3000` lines the suite used to print
 * (10 of them, every run). I had twice recorded a cause for those that was
 * wrong, so the account here is what was actually measured:
 *
 *   - The MECHANISM was the one above — a relative `fetch` under happy-dom
 *     resolves to `http://localhost:3000`. That part always held.
 *   - The CULPRIT was not this schema fetch. Serving the schema left the count
 *     at 10, and the files that reach `loadSchemaValidator` emitted none on
 *     their own.
 *   - A sequential run (`--no-file-parallelism`, so stderr is chronological)
 *     put them in `propertiesAngleUnits.test.ts`, and `-t` narrowed that to one
 *     test: "text reads its angle in degrees". Selecting a TextEntity builds the
 *     Properties bar font dropdown, which pulls `CATALOGUE_URL` from
 *     `core/webFonts.ts` — `/fonts/catalogue.json`.
 *
 * So `/fonts/` is matched on the PREFIX, not on a file extension. The first
 * version of this checked for `.woff`/`.woff2` and sailed straight past
 * `catalogue.json`, which was the only request actually being made.
 *
 * Those are answered 404 rather than served from disk, deliberately.
 * `initBundledFonts` already catches per font and logs, and the catalogue has
 * its own failure path, so tests run today with both unavailable. Serving them
 * would make 2,022 font families and the bundled faces available suite-wide —
 * a behaviour change nobody asked for, and one Roboto is a poor candidate for
 * (`font.getPath` throws for it in some builds). A 404 reproduces today's
 * outcome exactly, minus the connection attempt.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCHEMA_PATH = "/schema/rcam-v3.schema.json";
const FONT_PATH = /\/fonts\//;
const here = dirname(fileURLToPath(import.meta.url));
const schemaText = readFileSync(
  join(here, "..", "..", "public", "schema", "rcam-v3.schema.json"),
  "utf8",
);

const original: typeof globalThis.fetch | undefined = globalThis.fetch?.bind(globalThis);

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.endsWith(SCHEMA_PATH)) {
    return new Response(schemaText, {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  // Anything under /fonts/: answered, not fetched — the bundled faces and the
  // 2,022-family catalogue alike. See the note above for why this is a 404 and
  // not the real file. Matched on the PREFIX, not on an extension: the first
  // version of this checked for `.woff` and sailed straight past
  // `catalogue.json`, which was the request actually being made.
  if (FONT_PATH.test(url)) {
    return new Response(null, { status: 404, statusText: "Not Found (test)" });
  }
  if (!original) throw new Error(`No fetch available for ${url}`);
  return original(input, init);
}) as typeof globalThis.fetch;
