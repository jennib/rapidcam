/**
 * Write a built document to `examples/` in CANONICAL form.
 *
 * `test/rcamCanonicalForm.test.ts` requires every bundled example to survive a
 * load/save round trip byte-for-byte — otherwise opening a file and saving it
 * dirties lines nobody edited, and each of those is a conflict waiting for the
 * next merge.
 *
 * A builder trips that guard without doing anything wrong. Key order in a JSON
 * object is insertion order, and the order a builder happens to write an
 * operation's fields in (spreading a shared tool object, say) is not the order
 * `applyFile` reconstructs them in. The document is identical; the bytes are
 * not. Doing the round trip HERE, once, means a builder can write its ops in
 * whatever order reads best and still emit the canonical bytes.
 */
import { writeFileSync } from "node:fs";
import { applyFile, parseRcam, serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import type { CADDocument as Doc } from "../src/model/document";

export function writeExample(path: string, doc: Doc, name: string): void {
  const once = JSON.stringify(serializeDoc(doc, name), null, 2);

  // The same round trip the guard performs, so what lands on disk is a fixed
  // point of it rather than something that merely parses.
  const file = parseRcam(once);
  const reloaded = new CADDocument(file.canvas);
  applyFile(reloaded, file);
  const canonical = JSON.stringify(serializeDoc(reloaded, file.name ?? name), null, 2);

  writeFileSync(path, `${canonical}\n`);
}
