/**
 * A ZIP writer for the cases src/io/zip.ts (store-only, sizes up front) cannot
 * make: deflated entries, data descriptors (sizes after the data, zeros in the
 * local header, as macOS Archive Utility writes), encryption flags and lying
 * sizes. For the archive readers' tests.
 */

import { crc32, deflateRawSync } from "node:zlib";

export interface ZipFile {
  name: string;
  data: string | Buffer;
  /** Deflate it (method 8) rather than store it. */
  deflate?: boolean;
  /** Sizes and CRC after the data, zeros in the local header (flag bit 3). */
  descriptor?: boolean;
  /** Claim this unpacked size in the central directory. */
  claimSize?: number;
  encrypted?: boolean;
}

export function makeZip(files: ZipFile[]): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, "utf8");
    const raw = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, "utf8");
    const body = f.deflate ? deflateRawSync(raw) : raw;
    const crc = crc32(raw);
    const flags = 0x0800 | (f.descriptor ? 0x0008 : 0) | (f.encrypted ? 0x0001 : 0);
    const method = f.deflate ? 8 : 0;
    const size = f.claimSize ?? raw.length;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(flags, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(f.descriptor ? 0 : crc, 14);
    lh.writeUInt32LE(f.descriptor ? 0 : body.length, 18);
    lh.writeUInt32LE(f.descriptor ? 0 : size, 22);
    lh.writeUInt16LE(name.length, 26);
    const parts = [lh, name, body];
    if (f.descriptor) {
      const dd = Buffer.alloc(16);
      dd.writeUInt32LE(0x08074b50, 0);
      dd.writeUInt32LE(crc, 4);
      dd.writeUInt32LE(body.length, 8);
      dd.writeUInt32LE(size, 12);
      parts.push(dd);
    }
    const local = Buffer.concat(parts);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(flags, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(size, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([ch, name]));
    locals.push(local);
    offset += local.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, end]));
}

