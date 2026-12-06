/**
 * Keep every line of an exported program short enough for the controller.
 * Applied where a program leaves the app (a download, a sender), not inside
 * the generators: RapidCAM's own readers (pre-flight lint, the cut oracle)
 * parse the generators' one-line `; NOTE:` and toolpath comments.
 */

/**
 * The longest line a program may carry. grblHAL counts a comment toward its
 * line buffer and answers `error:11` (line overflow) past it, and a sender such
 * as ncSender passes comments through, prefixing an `N` number. A ~520-character
 * `; Notes:` header line stopped a real job on a SuperLongBoard that way. 80 is
 * classic GRBL's whole line buffer, so a line within it fits every controller.
 */
export const MAX_GCODE_LINE = 80;

/**
 * Split every line longer than {@link MAX_GCODE_LINE} without changing what the
 * machine does: a `;` or `( … )` comment line becomes several comment lines, and
 * a code line's trailing `;` comment moves onto comment lines above it. Code is
 * never split, since breaking a block would change the motion.
 */
export function fitLineLength(g: string): string {
  if (!g.split("\n").some((l) => l.length > MAX_GCODE_LINE)) return g;
  const out: string[] = [];
  for (const line of g.split("\n")) {
    if (line.length <= MAX_GCODE_LINE) {
      out.push(line);
      continue;
    }
    const trimmed = line.trim();
    if (trimmed.startsWith(";")) {
      out.push(...wrapComment(trimmed.slice(1).trim(), "; ", ""));
      continue;
    }
    if (/^\([^()]*\)$/.test(trimmed)) {
      out.push(...wrapComment(trimmed.slice(1, -1).trim(), "(", ")"));
      continue;
    }
    const semi = line.indexOf(";");
    const paren = line.indexOf("(");
    if (semi > 0 && (paren < 0 || paren > semi)) {
      const code = line.slice(0, semi).trimEnd();
      if (code.length <= MAX_GCODE_LINE) {
        out.push(...wrapComment(line.slice(semi + 1).trim(), "; ", ""), code);
        continue;
      }
    }
    out.push(line);
  }
  return out.join("\n");
}

/** Word-wrap `text` into `open … close` comment lines, each within the cap. */
function wrapComment(text: string, open: string, close: string): string[] {
  const room = MAX_GCODE_LINE - open.length - close.length;
  const lines: string[] = [];
  let cur = "";
  for (let word of text.split(/\s+/).filter(Boolean)) {
    while (word.length > room) {
      if (cur) {
        lines.push(cur);
        cur = "";
      }
      lines.push(word.slice(0, room));
      word = word.slice(room);
    }
    if (!cur) cur = word;
    else if (cur.length + 1 + word.length <= room) cur += ` ${word}`;
    else {
      lines.push(cur);
      cur = word;
    }
  }
  if (cur) lines.push(cur);
  return lines.map((l) => `${open}${l}${close}`.trimEnd());
}
