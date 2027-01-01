/**
 * What a plain number means in a sum typed into a length box of an inch drawing.
 *
 * A stored formula's bare numbers are millimetres whatever the drawing is in, and
 * that cannot change under designs already saved. So the sum is written down with
 * its units instead: `20 + 1/2` typed in inches is stored as `20in + 1/2in`, which
 * every reader of the format already understands.
 *
 * Not every number is a length. In `width / 2` the 2 is not, and marking it would
 * make a formula that no longer gives a length. Which ones are follows from the
 * answer having to be one: {@link withUnit} marks as many as that takes, so the
 * result is the one you get by doing the whole sum in the drawing's unit.
 */

import { evalExpr, unitNumbers, type VarMap } from "./expr";
import { parseLength, tidyNumbers, type Unit } from "./units";

/** What a formula can name: every value, and which of them are plain numbers. */
export interface FormulaNames {
  vars: VarMap;
  scalars: ReadonlySet<string>;
}

const DASHED =
  /(^|[(+-])(\s*)(\d+)-(\d+)\/(\d+)(?=\s*(?:in(?:ch(?:es)?)?(?!\w)|"|″|'')?\s*(?:$|[)+-]))/gi;

/**
 * `23-5/16` is how a woodworker writes 23 and 5/16. Read it so only where it stands
 * as a number of its own: no spaces, whole numbers, a proper fraction, and not part
 * of a product. `23 - 5/16` is still a subtraction.
 *
 * After a minus both readings are worth the same, `w - 3-1/2` being w less 3.5.
 */
export function dashedInches(text: string): string {
  return text.replace(
    DASHED,
    (all, before: string, gap: string, whole: string, num: string, den: string, at: number) => {
      // A sign, not a sum: in `2*-3-1/2` the half comes off the product.
      const inProduct = /[*/^]\s*$/.test(text.slice(0, at));
      if (inProduct || Number(num) >= Number(den)) return all;
      return `${before}${gap}${whole} ${num}/${den}`;
    },
  );
}

/** `start` and `end` are where the node sits in the text. */
type Node = { start: number; end: number } & (
  | { kind: "number"; mixed: boolean }
  | { kind: "length" }
  | { kind: "scalar" }
  | { kind: "wrap"; inner: Node } // brackets, or a sign
  | { kind: "power"; base: Node; exponent: Node; by: number }
  | { kind: "product"; factors: { node: Node; under: boolean }[] }
  | { kind: "sum"; terms: Node[] }
);

/** Mirrors the grammar in expr.ts; anything that one refuses throws here too. */
class Reader {
  private pos = 0;
  /** Numbers that already carry a unit, as evalExpr finds them: start to end. */
  private readonly united: Map<number, number>;

  constructor(
    private readonly src: string,
    private readonly vars: VarMap,
    private readonly scalars: ReadonlySet<string>,
  ) {
    this.united = new Map(unitNumbers(src).map((n) => [n.start, n.end]));
  }

  read(): Node {
    const node = this.sum();
    if (this.peek() !== "") throw new Error("Unexpected characters");
    return node;
  }

  /** The next character that is not a space, which `pos` is then on. */
  private peek(): string {
    while (this.src[this.pos] === " ") this.pos++;
    return this.src[this.pos] ?? "";
  }

  private sum(): Node {
    const terms = [this.product()];
    while (this.peek() === "+" || this.peek() === "-") {
      this.pos++;
      terms.push(this.product());
    }
    if (terms.length === 1) return terms[0];
    return { kind: "sum", terms, start: terms[0].start, end: terms[terms.length - 1].end };
  }

  private product(): Node {
    const factors = [{ node: this.power(), under: false }];
    while (this.peek() === "*" || this.peek() === "/") {
      const under = this.src[this.pos++] === "/";
      factors.push({ node: this.power(), under });
    }
    if (factors.length === 1) return factors[0].node;
    const end = factors[factors.length - 1].node.end;
    return { kind: "product", factors, start: factors[0].node.start, end };
  }

  private power(): Node {
    const base = this.signed();
    if (this.peek() !== "^") return base;
    this.pos++;
    const from = this.pos;
    const exponent = this.exponent();
    const by = evalExpr(this.src.slice(from, exponent.end), this.vars);
    if (by === null) throw new Error("Unreadable exponent");
    return { kind: "power", base, exponent, by, start: base.start, end: exponent.end };
  }

  private exponent(): Node {
    if (this.peek() !== "-") return this.power();
    const start = this.pos++;
    const inner = this.power();
    return { kind: "wrap", inner, start, end: inner.end };
  }

  private signed(): Node {
    const sign = this.peek();
    if (sign !== "-" && sign !== "+") return this.primary();
    const start = this.pos++;
    const inner = this.primary();
    return { kind: "wrap", inner, start, end: inner.end };
  }

  private primary(): Node {
    const open = this.peek() === "(";
    const start = this.pos;
    if (open) {
      this.pos++;
      const inner = this.sum();
      if (this.peek() !== ")") throw new Error("Missing closing parenthesis");
      return { kind: "wrap", inner, start, end: ++this.pos };
    }
    const unitEnd = this.united.get(start);
    if (unitEnd !== undefined) {
      this.pos = unitEnd;
      return { kind: "length", start, end: unitEnd };
    }
    const rest = this.src.slice(start);
    const name = /^[a-zA-Z_]\w*/.exec(rest)?.[0];
    if (name) {
      if (!this.vars.has(name)) throw new Error("Unknown variable");
      this.pos += name.length;
      return { kind: this.scalars.has(name) ? "scalar" : "length", start, end: this.pos };
    }
    const mixed = /^\d+ +\d+\/\d+/.exec(rest)?.[0];
    const number = mixed ?? /^\d*\.?\d+(?:[eE][+-]?\d+)?/.exec(rest)?.[0];
    if (!number) throw new Error("Unexpected character");
    this.pos += number.length;
    return { kind: "number", mixed: mixed !== undefined, start, end: this.pos };
  }
}

/** How many lengths are multiplied together in `node`; null if plain numbers leave it open. */
function lengths(node: Node): number | null {
  switch (node.kind) {
    case "number":
      return null;
    case "length":
      return 1;
    case "scalar":
      return 0;
    case "wrap":
      return lengths(node.inner);
    case "power": {
      const base = lengths(node.base);
      return base === null ? null : base * node.by;
    }
    case "sum":
      for (const term of node.terms) {
        const n = lengths(term);
        if (n !== null) return n;
      }
      return null;
    case "product": {
      let total: number | null = null;
      for (const f of node.factors) {
        const n = lengths(f.node);
        if (n !== null) total = (total ?? 0) + (f.under ? -n : n);
      }
      return total;
    }
  }
}

/**
 * Write `unit` on the plain numbers of `expr` that are lengths, given that the
 * whole is one. `scalars` are the variables that hold a plain number.
 *
 * With "mm" this spells out what a stored formula already means. Text that is not a
 * formula comes back as it was, for the caller's own check to refuse.
 */
export function withUnit(
  expr: string,
  unit: Unit,
  vars: VarMap,
  scalars: ReadonlySet<string>,
): string {
  const src = tidyNumbers(expr);
  const edits: { from: number; to: number; text: string }[] = [];
  const insert = (at: number, text: string) => edits.push({ from: at, to: at, text });
  /** Multiply what ends at `at` by the unit, `n` times over. */
  const times = (at: number, n: number) => {
    if (Math.abs(n) < 1e-9) return;
    insert(at, n === 1 ? `*1${unit}` : `*(1${unit})^(${n})`);
  };

  const mark = (node: Node, want: number): void => {
    switch (node.kind) {
      case "number": {
        const text = src.slice(node.start, node.end);
        if (want === 1 && !/e/i.test(text)) {
          // `1/2` takes its mark after the fraction, the way it is written by hand.
          const under = /^\d+$/.test(text)
            ? /^\/\d+(?![\w.]| *\^)/.exec(src.slice(node.end))?.[0]
            : undefined;
          insert(node.end + (under?.length ?? 0), unit);
          return;
        }
        if (node.mixed) {
          // The evaluator reads a mixed number only with a unit on it.
          const from = node.start + text.indexOf(" ");
          const to = node.start + text.lastIndexOf(" ") + 1;
          insert(node.start, "(");
          edits.push({ from, to, text: "+" });
          insert(node.end, ")");
        }
        times(node.end, want);
        return;
      }
      case "length":
        times(node.end, want - 1);
        return;
      case "scalar":
        times(node.end, want);
        return;
      case "wrap":
        mark(node.inner, want);
        return;
      case "power": {
        const base = lengths(node.base) ?? 0;
        mark(node.base, base);
        mark(node.exponent, 0);
        times(node.end, want - base * node.by);
        return;
      }
      case "sum":
        for (const term of node.terms) mark(term, want);
        return;
      case "product": {
        let need = want - (lengths(node) ?? 0);
        for (const { node: factor, under } of node.factors) {
          const own = lengths(factor);
          const take = own === null && (under ? need <= -1 : need >= 1);
          if (!take) {
            mark(factor, own ?? 0);
            continue;
          }
          need += under ? 1 : -1;
          // In brackets, or `3/2in` would read as 3/2 of an inch.
          if (under) insert(factor.start, "(");
          mark(factor, 1);
          if (under) insert(factor.end, ")");
        }
        times(node.end, need);
      }
    }
  };

  try {
    mark(new Reader(src, vars, scalars).read(), 1);
  } catch {
    return expr;
  }
  // Stable, so two at one place stay in the order they were asked for.
  edits.sort((a, b) => a.from - b.from);
  let out = "";
  let at = 0;
  for (const e of edits) {
    out += src.slice(at, e.from) + e.text;
    at = e.to;
  }
  return out + src.slice(at);
}

/**
 * A length typed on its own, in mm; null when it is not one. Only for text as it is
 * typed: a stored `23-5/16` is a formula in millimetres, and {@link parseLength}
 * leaves it one.
 */
export function typedLength(raw: string, unit: Unit): number | null {
  return parseLength(unit === "in" ? dashedInches(raw) : raw, unit);
}

/** The formula to store for what was typed into a length box that reads in `unit`. */
export function typedFormula(raw: string, unit: Unit, { vars, scalars }: FormulaNames): string {
  return unit === "in" ? withUnit(dashedInches(raw), "in", vars, scalars) : raw;
}

/**
 * A stored formula as a length box that reads in `unit` shows it. In inches its bare
 * numbers get the millimetres they are: typed back in, they would be inches.
 */
export function shownFormula(expr: string, unit: Unit, { vars, scalars }: FormulaNames): string {
  return unit === "in" ? withUnit(expr, "mm", vars, scalars) : expr;
}
