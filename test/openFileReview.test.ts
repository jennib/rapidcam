// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import { checkRcamText } from "../src/io/aiCheck";
import { serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { LineEntity } from "../src/model/entities";
import { loadSchemaValidator } from "../src/ui/aiAssistantDialog";

/**
 * The post-open schema review — `ProjectManager.reviewOpenedFile` — is the fix
 * for the old "`File → Open` does not validate against the schema" defect, and
 * it was the least-exercised part of the open path.
 *
 * `loadSchemaValidator` fetches the schema from a RELATIVE url. Under happy-dom
 * that resolved to a dead port, so it was caught and returned `null` in every
 * test run, and `checkRcamText` fell back to its non-schema checks. The review
 * could have become a no-op in production and no test would have noticed.
 *
 * `test/setup/schemaFetch.ts` now serves the real schema, so these run the
 * production path. The bad file below is chosen so that ONLY the schema can
 * catch it — every `$defs` is `additionalProperties: false`, so an unknown
 * persisted field loads fine and validates false. The pair of assertions (with
 * validator vs without) is what makes this discriminating rather than a test
 * that would pass with the validator disconnected.
 */

function cleanFile(): Record<string, unknown> {
  const doc = new CADDocument({ width: 200, height: 150 }, "mm");
  doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 }));
  return serializeDoc(doc, "clean") as unknown as Record<string, unknown>;
}

describe("post-open schema review", () => {
  test("loadSchemaValidator resolves a real validator, not the null fallback", async () => {
    // Before test/setup/schemaFetch.ts this was null in every run, which is what
    // made everything below unreachable.
    const validator = await loadSchemaValidator();
    expect(validator).not.toBeNull();
  });

  test("a clean file reports nothing — the review stays silent", async () => {
    const validator = await loadSchemaValidator();
    const r = checkRcamText(JSON.stringify(cleanFile()), validator ?? undefined);
    expect(r.issues.filter((i) => i.check === "schema")).toEqual([]);
  });

  test("POSITIVE CONTROL: an unknown persisted field is reported as a schema issue", async () => {
    const file = cleanFile();
    const entities = file.entities as Record<string, unknown>[];
    entities[0].bogusPersistedField = 42;

    const validator = await loadSchemaValidator();
    const withSchema = checkRcamText(JSON.stringify(file), validator ?? undefined);
    const schemaIssues = withSchema.issues.filter((i) => i.check === "schema");

    expect(schemaIssues.length).toBeGreaterThan(0);
    expect(schemaIssues.some((i) => i.message.includes("bogusPersistedField"))).toBe(true);
  });

  test("DISCRIMINATION: the same file passes without the validator", async () => {
    // If this also reported the issue, the test above would prove nothing about
    // the schema half — some other check would be catching it.
    const file = cleanFile();
    const entities = file.entities as Record<string, unknown>[];
    entities[0].bogusPersistedField = 42;

    const withoutSchema = checkRcamText(JSON.stringify(file));
    expect(withoutSchema.issues.filter((i) => i.check === "schema")).toEqual([]);
    expect(withoutSchema.ok).toBe(true);
  });
});
