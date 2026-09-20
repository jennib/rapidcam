/**
 * Ruida protocol byte swizzling & scrambling.
 *
 * Ruida .rd files are obfuscated with a reversible byte-level bit-swizzle
 * XORed with a machine-specific magic byte (default 0x88 for RDC6442G/S, RDC6445G, etc.).
 * Reference: meerk40t/ruida/rdjob.py and kkaempf/ruida.
 */

/**
 * Swizzle and scramble a single byte using the Ruida cipher.
 */
export function swizzleByte(b: number, magic = 0x88): number {
  let v = b & 0xff;
  v ^= (v >> 7) & 0xff;
  v ^= (v << 7) & 0xff;
  v ^= (v >> 7) & 0xff;
  v ^= magic & 0xff;
  v = (v + 1) & 0xff;
  return v;
}

/**
 * Unscramble and unswizzle a single byte. Inverse of {@link swizzleByte}.
 */
export function unswizzleByte(b: number, magic = 0x88): number {
  let v = (b - 1) & 0xff;
  v ^= magic & 0xff;
  v ^= (v >> 7) & 0xff;
  v ^= (v << 7) & 0xff;
  v ^= (v >> 7) & 0xff;
  return v;
}

/**
 * Scramble an entire byte buffer with the Ruida cipher.
 */
export function scrambleRuida(data: Uint8Array, magic = 0x88): Uint8Array {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) {
    out[i] = swizzleByte(data[i], magic);
  }
  return out;
}

/**
 * Descramble an entire byte buffer. Inverse of {@link scrambleRuida}.
 */
export function descrambleRuida(data: Uint8Array, magic = 0x88): Uint8Array {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) {
    out[i] = unswizzleByte(data[i], magic);
  }
  return out;
}
