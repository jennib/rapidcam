/**
 * How the Help guide turns a tip, a table cell or a callout into HTML.
 *
 * `[+]` draws as a glyph badge. `(Ctrl+B)` draws as a keyboard-key chip, without
 * its brackets. Any other brackets are words and stay as written: every bracketed
 * phrase used to draw as a key, so "Vertical (outside)" showed a key named
 * "outside". What counts as a key is decided here, so the guide's text needs no
 * markup of its own and a new shortcut is recognised by how it is written.
 */

const MODIFIER = "(?:Ctrl|Cmd|Shift|Alt|Option|Space)";
const KEY = "(?:[A-Z?]|F(?:[1-9]|1[0-2])|Esc|Escape|Enter|Tab|Space|Backspace|Delete|Home|End|[←→↑↓])";
const MOUSE = "(?:(?:Middle|Right) Mouse Button|Mouse (?:Scroll )?Wheel|(?:Left |Right )?Click(?: Drag)?)";
const PRESS = `(?:(?:${MODIFIER} ?\\+ ?)*(?:${KEY}|${MOUSE})|${MODIFIER})`;
const KEYS = new RegExp(`^${PRESS}(?: / ${PRESS})*$`);

/** Is this bracketed text something to press: a key, a chord, a mouse action, or a choice of them? */
export function isKeyPress(text: string): boolean {
  return KEYS.test(text);
}

export function formatHelpText(text: string): string {
  return text
    .replace(/\[([^\]]+)\]/g, (_match, glyph: string) => `<span class="help-glyph">${glyph}</span>`)
    .replace(/\(([^)]+)\)/g, (match, inner: string) =>
      isKeyPress(inner) ? `<kbd class="help-kbd">${inner}</kbd>` : match,
    );
}
