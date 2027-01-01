/**
 * Inline SVG icons for the Layers panel, the Design Tree and the panel/dialog
 * chrome around them. 24×24 on a currentColor stroke, matching tools/icons.ts.
 *
 * These replace emoji (👁 / 🕶). The sunglasses glyph was the specific
 * complaint: it is a DARK glyph, so on a dark panel it read as a smudge, and no
 * amount of framing fixes a shape that is the same colour as its background.
 * Outlining it would have papered over that; a stroked icon inherits the
 * button's colour instead, so it can never be invisible against it.
 *
 * That last clause has a catch, and it bit: a <button> does not inherit colour.
 * The UA stylesheet gives it `buttontext`, i.e. BLACK, so `currentColor` here
 * resolves to black unless the button's own rule says otherwise. `.icon-btn` set
 * `color: var(--text)` and `.tree-action-btn` did not, so the same icons read
 * correctly in the Layers panel and were near-invisible in the Design Tree.
 * Any new home for these icons must set a colour on the button.
 *
 * The pair is also the conventional one — an eye, and the same eye struck
 * through — so "hidden" is legible from the SHAPE rather than from noticing
 * that one dark blob differs from another. Emoji additionally render
 * differently per platform, which a drawn icon does not.
 *
 * That reasoning applied to the eye and the padlock and stopped there, so the
 * Layers panel shipped a row reading [SVG eye] [SVG padlock] [🗜] [🗑] — two
 * hairline strokes that inherit the button's colour beside two filled glyphs
 * that don't, measured at 20×20, 20×20, 17.2×19 and 15.1×19 because an emoji's
 * width is whatever the platform's emoji font says it is. `bin`, `clamp`,
 * `bolt` and `search` below close that out; test/noEmojiIcons.test.ts is what
 * stops the next one arriving.
 */

const wrap = (inner: string): string =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ` +
  `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;

/** The eye outline both states share. */
const EYE =
  '<path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6z"/><circle cx="12" cy="12" r="2.6"/>';

export const STATE_ICONS = {
  /** Shown / visible. */
  eye: wrap(EYE),
  /**
   * Hidden. The slash is drawn twice — once in the panel's background colour
   * beneath the stroke — so it reads as cutting THROUGH the eye rather than
   * lying on top of it, which is what makes the state obvious at 13px.
   */
  eyeOff: wrap(
    `${EYE}<line x1="3" y1="21" x2="21" y2="3" stroke="var(--panel)" stroke-width="3.4"/>` +
      '<line x1="3" y1="21" x2="21" y2="3"/>',
  ),
  /** Locked: shackle closed. */
  lock: wrap(
    '<rect x="5" y="11" width="14" height="9" rx="1.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  ),
  /** Unlocked: shackle swung open to the right. */
  unlock: wrap(
    '<rect x="5" y="11" width="14" height="9" rx="1.5"/><path d="M8 11V8a4 4 0 0 1 7.5-2"/>',
  ),
  /** A banana, for scale: the bend, its stem, and one ridge along it. */
  banana: wrap(
    '<path d="M17 3.2l2.6.5c1.6 7-2.6 15.8-12.4 17-2 .2-3.9-.4-4.7-1.7 6.8-1 12.6-5 14.8-12z"/>' +
      '<path d="M18.4 8.8c-1.7 5-5.4 8.3-10.4 9.7"/>',
  ),
  /** Delete. Lid, handle, tapered body — the conventional bin, replacing 🗑. */
  bin: wrap(
    '<path d="M4 7h16"/><path d="M10 4h4a1 1 0 0 1 1 1v2H9V5a1 1 0 0 1 1-1z"/>' +
      '<path d="M6.5 7l.9 12.1A1 1 0 0 0 8.4 20h7.2a1 1 0 0 0 1-.9L17.5 7"/>' +
      '<path d="M10.5 10.5v6M13.5 10.5v6"/>',
  ),
  /**
   * Workholding (fixture) layer. A hold-down bar studded to the table over the
   * stock — what the layer actually means — rather than 🗜, which at 19px read
   * as two arrows pointing at each other and named nothing.
   */
  clamp: wrap(
    '<rect x="3" y="15.5" width="18" height="5.5" rx="1"/>' +
      '<path d="M5.5 15.5v-3h13v3"/><path d="M12 12.5V4.5"/><path d="M9.5 4.5h5"/>',
  ),
  /** Per-layer beam recipe (power/speed). The conventional power bolt, replacing ⚡. */
  bolt: wrap('<path d="M13.5 2.5L5 13.5h6l-.5 8L19 10.5h-6z"/>'),
  /** Search / no results. Replaces 🔍. */
  search: wrap('<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.3 15.3L20.5 20.5"/>'),
} as const;
