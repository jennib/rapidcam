/**
 * A small ZIP reader for text files: enough to open a plugin package.
 *
 * It reads the CENTRAL DIRECTORY, not the local headers one after another. A
 * zip written with a data descriptor (macOS Archive Utility, many streaming
 * writers, set flag bit 3) puts zeros in the local header's sizes and the real
 * ones after the data; a reader that trusts the local header reads nothing.
 * The central directory always has the sizes.
 *
 * Stored (0) and deflated (8) entries only; no ZIP64, no encryption. Each is
 * refused with a reason rather than read wrongly. `maxBytes` caps the total
 * unpacked size, checked against what was actually inflated, not only against
 * what the archive claims: a zip bomb lies about its sizes.
 */

export class UnzipError extends Error {}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

async function inflateRaw(data: Uint8Array, limit: number): Promise<Uint8Array> {
  const stream = new Blob([data.slice()]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel();
      throw new UnzipError("the archive unpacks to more than it may");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/**
 * The text files in a ZIP archive, by their path inside it. Folders are left
 * out. Throws {@link UnzipError} for anything it cannot read faithfully.
 */
export async function unzipText(bytes: Uint8Array, maxBytes: number): Promise<Map<string, string>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The end record is the last 22 bytes, plus a comment of up to 65535.
  let eocd = -1;
  for (let p = bytes.length - 22; p >= Math.max(0, bytes.length - 22 - 0xffff); p--) {
    if (view.getUint32(p, true) === EOCD) {
      eocd = p;
      break;
    }
  }
  if (eocd < 0) throw new UnzipError("it is not a ZIP archive");
  const count = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new UnzipError("ZIP64 archives are not supported");

  const decoder = new TextDecoder("utf-8");
  const files = new Map<string, string>();
  let total = 0;
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > bytes.length || view.getUint32(p, true) !== CENTRAL) {
      throw new UnzipError("the archive's file list is damaged");
    }
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    const compSize = view.getUint32(p + 20, true);
    const size = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOffset = view.getUint32(p + 42, true);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith("/")) continue;
    if (flags & 1) throw new UnzipError(`"${name}" is encrypted`);
    if (method !== 0 && method !== 8) throw new UnzipError(`"${name}" uses a compression this reader does not support`);
    total += size;
    if (total > maxBytes) throw new UnzipError("the archive unpacks to more than it may");

    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== LOCAL) {
      throw new UnzipError(`"${name}" is damaged`);
    }
    const start = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
    if (start + compSize > bytes.length) throw new UnzipError(`"${name}" is cut short`);
    const raw = bytes.subarray(start, start + compSize);
    const data = method === 0 ? raw : await inflateRaw(raw, maxBytes);
    if (data.length !== size) throw new UnzipError(`"${name}" is damaged`);
    files.set(name, decoder.decode(data));
  }
  return files;
}
