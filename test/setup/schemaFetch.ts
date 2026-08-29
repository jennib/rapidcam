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
 * NOT the cause of the `ECONNREFUSED ::1:3000` lines the suite prints. That was
 * assumed and is DISPROVEN: with this file in place the count is unchanged (10),
 * and the test files that reach `loadSchemaValidator` emit none of them when run
 * on their own. The cause is not established — do not repeat the inference that
 * a relative fetch under happy-dom explains it.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCHEMA_PATH = "/schema/rcam-v3.schema.json";
const here = dirname(fileURLToPath(import.meta.url));
const schemaText = readFileSync(join(here, "..", "..", "public", "schema", "rcam-v3.schema.json"), "utf8");

const original: typeof globalThis.fetch | undefined = globalThis.fetch?.bind(globalThis);

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.endsWith(SCHEMA_PATH)) {
    return new Response(schemaText, {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (!original) throw new Error(`No fetch available for ${url}`);
  return original(input, init);
}) as typeof globalThis.fetch;
