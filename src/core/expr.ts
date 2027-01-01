/**
 * Recursive descent expression evaluator for parametric dimension formulas.
 * Supports: + - * / ^ (right-assoc), unary -, parentheses, numeric literals, variable names.
 * Bare numbers are dimensionless (internal mm); a number may carry a length unit, `3mm` or
 * `1/4in`. Variable names must be valid JS identifiers.
 */

import { parseLength } from "./units";

export type VarMap = ReadonlyMap<string, number>;

/** A number with a unit after it: `3mm`, `0.5 in`, `1/4"`, `3 1/4in`. Group 1 is what precedes it. */
const WITH_UNIT =
  /(^|[^\w.])((?:\d+\s+)?\d+\/\d+|\d+\.?\d*|\.\d+)\s*(millimet(?:er|re)s?|mm|inch(?:es)?|in|"|″|'')(?!\w)/gi;

/**
 * Turn each number that carries a unit into plain millimetres, which is what
 * every bare number in a formula already is. A lone `3mm` was always understood
 * and `200 - 3mm` was not, so the one place a unit is worth writing (an inch
 * project, where `3` means 3 mm and does not say so) was the one place it was
 * refused.
 *
 * The number goes with its fraction: `1/4"` is a quarter inch, as it is on its own.
 */
export function unitsToMM(expr: string): string {
  return expr.replace(WITH_UNIT, (_all, before: string, num: string, unit: string) => {
    const mm = parseLength(`${num}${unit}`, "mm");
    // Never seen: the pattern only matches what parseLength reads. Left as typed,
    // the parser refuses it; made into something else, it would cut wrong.
    return mm === null ? _all : `${before}(${mm})`;
  });
}

/** Where the numbers that carry a unit stand in `expr`, the unit included. */
export function unitNumbers(expr: string): { start: number; end: number }[] {
  return [...expr.matchAll(WITH_UNIT)].map((m) => ({
    start: m.index + m[1].length,
    end: m.index + m[0].length,
  }));
}

const clean = (expr: string) => unitsToMM(expr.trim().replace(/(\d+),(\d+)/g, "$1.$2"));

/** Evaluate an expression string against a variable map. Returns null on any error. */
export function evalExpr(expr: string, vars: VarMap): number | null {
  try {
    const s = clean(expr);
    const p = new Parser(s, vars);
    const v = p.parseExpr();
    if (!p.done()) return null;
    return Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * Validate an expression. Returns null if valid, an error message if not.
 * Pass an empty map to check syntax only (unknown variables will still error).
 */
export function validateExpr(expr: string, vars: VarMap): string | null {
  try {
    const s = clean(expr);
    const p = new Parser(s, vars);
    const v = p.parseExpr();
    if (!p.done()) return "Unexpected characters after expression";
    // What evalExpr refuses, this must too, or a formula that has no value passes the check.
    return Number.isFinite(v) ? null : "The result is not a number that can be used";
  } catch (e) {
    return e instanceof Error ? e.message : "Invalid expression";
  }
}

// ---------------------------------------------------------------------------
// Parser implementation
// ---------------------------------------------------------------------------

class Parser {
  private pos = 0;
  constructor(
    private readonly src: string,
    private readonly vars: VarMap,
  ) {}

  done(): boolean {
    this.skipWs();
    return this.pos >= this.src.length;
  }

  parseExpr(): number {
    let left = this.parseTerm();
    this.skipWs();
    while (
      this.pos < this.src.length &&
      (this.src[this.pos] === "+" || this.src[this.pos] === "-")
    ) {
      const op = this.src[this.pos++];
      const right = this.parseTerm();
      left = op === "+" ? left + right : left - right;
      this.skipWs();
    }
    return left;
  }

  private parseTerm(): number {
    let left = this.parsePower();
    this.skipWs();
    while (
      this.pos < this.src.length &&
      (this.src[this.pos] === "*" || this.src[this.pos] === "/")
    ) {
      const op = this.src[this.pos++];
      const right = this.parsePower();
      if (op === "/" && right === 0) throw new Error("Division by zero");
      left = op === "*" ? left * right : left / right;
      this.skipWs();
    }
    return left;
  }

  private parsePower(): number {
    const base = this.parseUnary();
    this.skipWs();
    if (this.pos < this.src.length && this.src[this.pos] === "^") {
      this.pos++;
      return base ** this.parseExponent();
    }
    return base;
  }

  /** Right-associative: `2^3^2` is `2^(3^2)`, and a sign takes in all that follows it. */
  private parseExponent(): number {
    this.skipWs();
    if (this.src[this.pos] === "-") {
      this.pos++;
      return -this.parsePower();
    }
    return this.parsePower();
  }

  private parseUnary(): number {
    this.skipWs();
    if (this.pos < this.src.length && this.src[this.pos] === "-") {
      this.pos++;
      return -this.parsePrimary();
    }
    if (this.pos < this.src.length && this.src[this.pos] === "+") {
      this.pos++;
    }
    return this.parsePrimary();
  }

  private parsePrimary(): number {
    this.skipWs();
    if (this.pos >= this.src.length) throw new Error("Unexpected end of expression");

    // Parenthesised sub-expression
    if (this.src[this.pos] === "(") {
      this.pos++;
      const v = this.parseExpr();
      this.skipWs();
      if (this.pos >= this.src.length || this.src[this.pos] !== ")")
        throw new Error("Missing closing parenthesis");
      this.pos++;
      return v;
    }

    // Variable name (identifier)
    if (/[a-zA-Z_]/.test(this.src[this.pos])) {
      const start = this.pos;
      while (this.pos < this.src.length && /[a-zA-Z0-9_]/.test(this.src[this.pos])) this.pos++;
      const name = this.src.slice(start, this.pos);
      if (!this.vars.has(name)) throw new Error(`Unknown variable: ${name}`);
      return this.vars.get(name)!;
    }

    // Numeric literal
    const numMatch = this.src.slice(this.pos).match(/^[0-9]*\.?[0-9]+([eE][+-]?[0-9]+)?/);
    if (numMatch) {
      this.pos += numMatch[0].length;
      return parseFloat(numMatch[0]);
    }

    throw new Error(`Unexpected character: '${this.src[this.pos]}'`);
  }

  private skipWs(): void {
    while (this.pos < this.src.length && this.src[this.pos] === " ") this.pos++;
  }
}
