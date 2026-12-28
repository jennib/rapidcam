/**
 * Units system.
 *
 * The document stores ALL lengths internally in millimetres (mm). This module is
 * the single place that converts between the internal mm value and whatever unit
 * the user is currently working in, and it parses free-text length input such as
 * "10", "10mm", "0.5in", or '1/2"'.
 */

export type Unit = "mm" | "in";

export const MM_PER_INCH = 25.4;

/** Convert a value expressed in `unit` to internal millimetres. */
export function toMM(value: number, unit: Unit): number {
  return unit === "in" ? value * MM_PER_INCH : value;
}

/** Convert an internal millimetre value to `unit`. */
export function fromMM(mm: number, unit: Unit): number {
  return unit === "in" ? mm / MM_PER_INCH : mm;
}

const UNIT_ALIASES: Record<string, Unit> = {
  mm: "mm",
  millimeter: "mm",
  millimetre: "mm",
  millimeters: "mm",
  millimetres: "mm",
  in: "in",
  inch: "in",
  inches: "in",
  '"': "in",
  "''": "in",
  "″": "in", // ″ double prime
};

/**
 * Tidy the numbers in typed text, a lone value or a formula: a decimal comma
 * becomes a point, and zeros in front of a number go (0922,5 to 922.5).
 *
 * Only zeros in FRONT. A word boundary also sits between a point and the digit
 * after it, and matching on that turned 3.05 into 3.5.
 */
export function tidyNumbers(text: string): string {
  return text.replace(/(\d+),(\d+)/g, "$1.$2").replace(/(^|[^\w.])0+(?=[1-9])/g, "$1");
}

/**
 * Parse a length string into internal millimetres.
 *
 * - A bare number ("12.5") is interpreted in `displayUnit`.
 * - A trailing unit suffix overrides it ("10mm", "0.5 in", '2"').
 * - Inch fractions are supported ("1/2in", '3 1/4"').
 *
 * Returns `null` when the input cannot be parsed.
 */
export function parseLength(input: string, displayUnit: Unit): number | null {
  if (input == null) return null;
  let s = input
    .trim()
    .toLowerCase()
    .replace(/(\d+),(\d+)/g, "$1.$2");
  if (s === "") return null;

  // Pull off a trailing unit suffix if present.
  let unit: Unit = displayUnit;
  for (const alias of Object.keys(UNIT_ALIASES).sort((a, b) => b.length - a.length)) {
    if (s.endsWith(alias)) {
      unit = UNIT_ALIASES[alias];
      s = s.slice(0, s.length - alias.length).trim();
      break;
    }
  }
  if (s === "") return null;

  const value = parseNumberOrFraction(s);
  if (value === null) return null;
  return toMM(value, unit);
}

/** Parse "3", "3.5", "1/2", or "3 1/4" into a number; `null` if it is none of those. */
export function parseNumberOrFraction(s: string): number | null {
  // mixed fraction: "3 1/4"
  const mixed = s.match(/^(-?\d+)\s+(\d+)\/(\d+)$/);
  if (mixed) {
    const whole = parseInt(mixed[1], 10);
    const num = parseInt(mixed[2], 10);
    const den = parseInt(mixed[3], 10);
    if (den === 0) return null;
    // Read from the text: -0 is not below zero, and "-0 1/4" is.
    const sign = mixed[1].startsWith("-") ? -1 : 1;
    return whole + sign * (num / den);
  }
  // simple fraction: "1/2"
  const frac = s.match(/^(-?\d+)\/(\d+)$/);
  if (frac) {
    const den = parseInt(frac[2], 10);
    if (den === 0) return null;
    return parseInt(frac[1], 10) / den;
  }
  // plain number
  if (/^-?(\d+\.?\d*|\.\d+)$/.test(s)) {
    return parseFloat(s);
  }
  return null;
}

const DEFAULT_PRECISION: Record<Unit, number> = { mm: 2, in: 3 };

/** Format an internal mm value for display in `unit`. */
export function formatLength(mm: number, unit: Unit, precision?: number): string {
  const p = precision ?? DEFAULT_PRECISION[unit];
  return fromMM(mm, unit).toFixed(p);
}

/**
 * {@link formatLength} for a field where the last digit matters, such as a fit: a digit
 * more when the size needs it, to a micron or a ten-thousandth of an inch. 1/16" is
 * "0.0625" and a 1/8" bit is "3.175", where the usual "0.063" and "3.17" are other sizes.
 */
export function formatLengthFine(mm: number, unit: Unit): string {
  const usual = formatLength(mm, unit);
  const fine = formatLength(mm, unit, unit === "in" ? 4 : 3).replace(/0+$/, "");
  return fine.length > usual.length ? fine : usual;
}

/** Format with the unit suffix, e.g. "10.00 mm". */
export function formatLengthWithUnit(mm: number, unit: Unit, precision?: number): string {
  return `${formatLength(mm, unit, precision)} ${unit}`;
}

/** Sizes in one unit, as short as they go: "300 × 200 × 12.5 mm", "11.811 × 7.874 in". */
export function formatSizes(mm: readonly number[], unit: Unit): string {
  return `${mm.map((v) => Number(formatLength(v, unit))).join(" × ")} ${unit}`;
}

/**
 * Format a canvas/sheet size for a summary line: "300 × 200 mm", "11.81 × 7.87 in".
 *
 * A canvas is stored in mm like all other geometry, so a caller that interpolates
 * `canvas.width` next to the document's `displayUnit` prints millimetres wearing
 * an inch label. Going through here converts instead.
 *
 * The precision is coarser than DEFAULT_PRECISION on purpose: this is a summary,
 * not a dimension readout. A wrapped rotary sheet is 251.32741228718345 mm tall
 * and a card should say "251"; at the default it would say "251.33", and every
 * plain 300×200 sheet would read "300.00 × 200.00".
 */
export function formatCanvasSize(widthMM: number, heightMM: number, unit: Unit): string {
  const p = unit === "in" ? 2 : 0;
  return `${formatLength(widthMM, unit, p)} × ${formatLength(heightMM, unit, p)} ${unit}`;
}

/**
 * Format an internal mm/min rate for display in `unit`/min. A feed rate's
 * useful precision is coarser than a length's (a whole mm/min, or one decimal
 * of in/min reads better than 2-3 decimals of noise), so this has its own
 * (undivided-by-DEFAULT_PRECISION) rounding rather than reusing formatLength's.
 */
export function formatFeed(mmPerMin: number, unit: Unit): string {
  return fromMM(mmPerMin, unit).toFixed(unit === "in" ? 1 : 0);
}

const INCH_FRACTION_DENOMINATORS = [64, 32, 16, 8, 4, 2] as const;
const INCH_FRACTION_TOLERANCE = 1 / 256;

function gcd(a: number, b: number): number {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a || 1;
}

/**
 * Format an inch value as the clean fraction a machinist would name a cutter by
 * ("1/4", "3/16", "1 1/8"), or null when it is not close to a nominal size
 * (or is negative / non-finite).
 */
export function formatInchFraction(inches: number): string | null {
  if (!Number.isFinite(inches) || inches < 0) return null;
  for (const den of INCH_FRACTION_DENOMINATORS) {
    const num = Math.round(inches * den);
    if (Math.abs(inches - num / den) > INCH_FRACTION_TOLERANCE) continue;
    if (num === 0) return "0";
    const g = gcd(num, den);
    const n = num / g;
    const d = den / g;
    const whole = Math.floor(n / d);
    const rem = n % d;
    if (whole === 0) return `${rem}/${d}`;
    if (rem === 0) return `${whole}`;
    return `${whole} ${rem}/${d}`;
  }
  return null;
}

/**
 * Format a length in the unit it is "native" to, for places where the unit is
 * part of a tool's identity: imperial sizes come out as fractions ("1/4\""),
 * metric as "6 mm", falling back to a decimal ("0.394 in") when an imperial
 * value is not a nominal fraction.
 */
export function formatNativeLength(mm: number, unit: Unit): string {
  if (unit === "in") {
    const frac = formatInchFraction(fromMM(mm, "in"));
    if (frac !== null) return `${frac}"`;
    return `${formatLength(mm, "in")} in`;
  }
  return `${formatLength(mm, "mm")} mm`;
}

/** Parse an angle string to radians. Bare numbers or "45°" / "45deg" → degrees; "1.5rad" → radians. */
export function parseAngle(input: string): number | null {
  let s = input.trim().toLowerCase();
  if (s === "") return null;
  let isDeg = true;
  if (s.endsWith("rad")) {
    isDeg = false;
    s = s.slice(0, -3).trim();
  } else if (s.endsWith("°")) {
    s = s.slice(0, -1).trim();
  } else if (s.endsWith("deg")) {
    s = s.slice(0, -3).trim();
  }
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const v = parseFloat(s);
  if (Number.isNaN(v)) return null;
  return isDeg ? (v * Math.PI) / 180 : v;
}

/** Format radians as a degree string, e.g. "45.00°". */
export function formatAngle(radians: number): string {
  return `${((radians * 180) / Math.PI).toFixed(2)}°`;
}
