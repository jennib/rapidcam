/**
 * Ruida protocol bytecode disassembler / decoder.
 *
 * Parses decrypted Ruida byte streams into structured commands for inspection
 * and automated testing.
 * Reference: meerk40t/ruida/rdjob.py and kkaempf/ruida.
 */

export interface RuidaMoveEvent {
  kind: "move" | "cut";
  x: number; // mm
  y: number; // mm
}

export interface RuidaSpeedEvent {
  kind: "speed";
  speedMmPerMin: number;
}

export interface RuidaPowerEvent {
  kind: "power";
  channel: number; // 1 or 2
  isMax: boolean;
  percent: number;
}

export interface RuidaAirEvent {
  kind: "air";
  on: boolean;
}

export interface RuidaBBoxEvent {
  kind: "bbox";
  x0: number; // mm
  y0: number; // mm
  x1: number; // mm
  y1: number; // mm
}

export interface RuidaEofEvent {
  kind: "eof";
}

export type RuidaEvent =
  | RuidaMoveEvent
  | RuidaSpeedEvent
  | RuidaPowerEvent
  | RuidaAirEvent
  | RuidaBBoxEvent
  | RuidaEofEvent;

export function decode14(b0: number, b1: number): number {
  return ((b0 & 0x7f) << 7) | (b1 & 0x7f);
}

export function decode35(b0: number, b1: number, b2: number, b3: number, b4: number): number {
  return (
    ((b0 & 0x7f) << 28) |
    ((b1 & 0x7f) << 21) |
    ((b2 & 0x7f) << 14) |
    ((b3 & 0x7f) << 7) |
    (b4 & 0x7f)
  );
}

export function decodePower(b0: number, b1: number): number {
  const raw = decode14(b0, b1);
  return (raw * 100.0) / 16383.0;
}

export function decodeSpeed(b0: number, b1: number, b2: number, b3: number, b4: number): number {
  const umPerSec = decode35(b0, b1, b2, b3, b4);
  return (umPerSec * 60.0) / 1000.0; // mm/min
}

export function decodeCoord(b0: number, b1: number, b2: number, b3: number, b4: number): number {
  const um = decode35(b0, b1, b2, b3, b4);
  return um / 1000.0; // mm
}

/**
 * Disassemble a decrypted Ruida bytecode buffer into a list of parsed events.
 */
export function disassembleRuida(data: Uint8Array): RuidaEvent[] {
  const events: RuidaEvent[] = [];
  let i = 0;
  const len = data.length;

  while (i < len) {
    const cmd = data[i];
    if (cmd === 0x88) {
      // Move Absolute: 0x88 <x:5> <y:5>
      if (i + 10 < len) {
        const x = decodeCoord(data[i + 1], data[i + 2], data[i + 3], data[i + 4], data[i + 5]);
        const y = decodeCoord(data[i + 6], data[i + 7], data[i + 8], data[i + 9], data[i + 10]);
        events.push({ kind: "move", x, y });
        i += 11;
        continue;
      }
    } else if (cmd === 0xa8) {
      // Cut Absolute: 0xA8 <x:5> <y:5>
      if (i + 10 < len) {
        const x = decodeCoord(data[i + 1], data[i + 2], data[i + 3], data[i + 4], data[i + 5]);
        const y = decodeCoord(data[i + 6], data[i + 7], data[i + 8], data[i + 9], data[i + 10]);
        events.push({ kind: "cut", x, y });
        i += 11;
        continue;
      }
    } else if (cmd === 0xc9 && i + 6 < len && data[i + 1] === 0x02) {
      // Speed: 0xC9 0x02 <speed:5>
      const speed = decodeSpeed(data[i + 2], data[i + 3], data[i + 4], data[i + 5], data[i + 6]);
      events.push({ kind: "speed", speedMmPerMin: speed });
      i += 7;
      continue;
    } else if (cmd === 0xc6 && i + 3 < len) {
      const sub = data[i + 1];
      const p = decodePower(data[i + 2], data[i + 3]);
      if (sub === 0x01) events.push({ kind: "power", channel: 1, isMax: false, percent: p });
      else if (sub === 0x02) events.push({ kind: "power", channel: 1, isMax: true, percent: p });
      else if (sub === 0x21) events.push({ kind: "power", channel: 2, isMax: false, percent: p });
      else if (sub === 0x22) events.push({ kind: "power", channel: 2, isMax: true, percent: p });
      i += 4;
      continue;
    } else if (cmd === 0xca && i + 2 < len && data[i + 1] === 0x01) {
      const state = data[i + 2];
      if (state === 0x13) events.push({ kind: "air", on: true });
      else if (state === 0x12) events.push({ kind: "air", on: false });
      i += 3;
      continue;
    } else if (cmd === 0xe7 && i + 11 < len && (data[i + 1] === 0x03 || data[i + 1] === 0x07)) {
      // Bounding box TL or BR
      const x = decodeCoord(data[i + 2], data[i + 3], data[i + 4], data[i + 5], data[i + 6]);
      const y = decodeCoord(data[i + 7], data[i + 8], data[i + 9], data[i + 10], data[i + 11]);
      events.push({ kind: "bbox", x0: x, y0: y, x1: x, y1: y });
      i += 12;
      continue;
    } else if (cmd === 0xd7) {
      // End Of File
      events.push({ kind: "eof" });
      i += 1;
      continue;
    }

    // Skip unparsed / vendor packet byte
    i++;
  }

  return events;
}
