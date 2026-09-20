import { describe, expect, it } from "vitest";
import {
  descrambleRuida,
  scrambleRuida,
  swizzleByte,
  unswizzleByte,
} from "../src/cam/dsp/ruida/ruidaScramble";

describe("ruidaScramble", () => {
  it("unswizzle is the exact inverse of swizzle for all 256 byte values", () => {
    for (const magic of [0x88, 0x00, 0x55, 0xaa, 0xff]) {
      for (let b = 0; b < 256; b++) {
        const swizzled = swizzleByte(b, magic);
        expect(swizzled).toBeGreaterThanOrEqual(0);
        expect(swizzled).toBeLessThanOrEqual(255);
        const recovered = unswizzleByte(swizzled, magic);
        expect(recovered).toBe(b);
      }
    }
  });

  it("swizzleByte produces a true permutation (no collisions across 0..255)", () => {
    const seen = new Set<number>();
    for (let b = 0; b < 256; b++) {
      seen.add(swizzleByte(b, 0x88));
    }
    expect(seen.size).toBe(256);
  });

  it("scrambleRuida and descrambleRuida roundtrip arbitrary byte buffers", () => {
    const payload = new Uint8Array([
      0x88, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      0xa8, 0x00, 0x00, 0x00, 0x00, 0x64, 0x00, 0x00, 0x00, 0x00, 0x64,
      0xd7,
    ]);
    const scrambled = scrambleRuida(payload, 0x88);
    expect(scrambled).not.toEqual(payload);
    const recovered = descrambleRuida(scrambled, 0x88);
    expect(recovered).toEqual(payload);
  });
});
