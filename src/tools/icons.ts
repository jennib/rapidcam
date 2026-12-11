/** Inline SVG icons for tool-palette buttons. 24×24, currentColor stroke. */

const wrap = (inner: string): string =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ` +
  `stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;

export const ICONS = {
  select: wrap('<path d="M5 3l6 14 2-5 5-2z"/>'),
  line: wrap(
    '<line x1="5" y1="19" x2="19" y2="5"/><circle cx="5" cy="19" r="1.6" fill="currentColor"/><circle cx="19" cy="5" r="1.6" fill="currentColor"/>',
  ),
  rect: wrap('<rect x="4" y="6" width="16" height="12" rx="0.5"/>'),
  // A drill-centre mark: the crosshair CAD draws a point as, with the point
  // itself filled so it reads at 24px.
  point: wrap(
    '<circle cx="12" cy="12" r="2.2" fill="currentColor"/><line x1="12" y1="3" x2="12" y2="7.5"/><line x1="12" y1="16.5" x2="12" y2="21"/><line x1="3" y1="12" x2="7.5" y2="12"/><line x1="16.5" y1="12" x2="21" y2="12"/>',
  ),
  // Tilted, and with no centre dot. An axis-aligned ellipse with a filled pupil
  // is the eye — the same figure STATE_ICONS.eye draws for "layer visible", two
  // panels away and on screen at the same time. A tilt no eye has settles it;
  // adding axis marks instead did not (it read as a crosshair or a lash line).
  ellipse: wrap('<ellipse cx="12" cy="12" rx="9.5" ry="5.5" transform="rotate(-27 12 12)"/>'),
  circle: wrap(
    '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/>',
  ),
  polyline: wrap('<polyline points="4,18 9,8 14,14 20,5"/>'),
  dimension: wrap(
    '<path d="M4 7v10M20 7v10"/><path d="M4 12h16"/><path d="M7 9l-3 3 3 3M17 9l3 3-3 3"/>',
  ),
  arc: wrap(
    '<path d="M5 19 A10 10 0 0 1 19 5"/><circle cx="5" cy="19" r="1.4" fill="currentColor"/><circle cx="19" cy="5" r="1.4" fill="currentColor"/>',
  ),
  // A shape and a parallel copy of it. Two concentric CIRCLES — what this drew
  // before — is the Concentric constraint's icon in the bar directly above.
  // Offset applies to any chain, so a rounded box says it without borrowing a
  // circle; the corner radius also keeps it apart from the Rect tool.
  offset: wrap(
    '<rect x="7.5" y="9" width="9" height="6" rx="1.5"/><rect x="3" y="5" width="18" height="14" rx="3"/>',
  ),
  // One cubic with its handles, drawn the way a vector editor draws one: a
  // filled anchor at each end, a hollow control point, and a bar between them.
  //
  // The handles used to run from (4,18) to (6,4) and from (20,6) to (18,20) —
  // fourteen units of near-vertical line at each end, which with the curve
  // between them came out as a slanted "H". They are horizontal now, along the
  // curve's own tangent at each end, which is both what a handle IS and the one
  // direction that cannot be mistaken for a letter's stem. Rendered at button
  // size before being accepted; a first draft with square anchors AND control
  // circles was legible at 64px and a tangle at 20.
  bezier: wrap(
    '<path d="M4 17 C10 17 14 7 20 7"/>' +
      '<line x1="4" y1="17" x2="10" y2="17" opacity="0.45"/>' +
      '<line x1="20" y1="7" x2="14" y2="7" opacity="0.45"/>' +
      '<circle cx="4" cy="17" r="1.7" fill="currentColor"/>' +
      '<circle cx="20" cy="7" r="1.7" fill="currentColor"/>' +
      '<circle cx="10" cy="17" r="1.3"/><circle cx="14" cy="7" r="1.3"/>',
  ),
  // A curve with a node in the MIDDLE and its arms out — the thing that
  // distinguishes a pen chain from the single cubic above it, whose icon shows
  // arms only at the two ends.
  pen: wrap(
    '<path d="M3 17 C7 5 13 19 21 7"/>' +
      '<line x1="6.6" y1="11.3" x2="14.5" y2="12.7" opacity="0.5"/>' +
      '<circle cx="3" cy="17" r="1.5" fill="currentColor"/>' +
      '<circle cx="21" cy="7" r="1.5" fill="currentColor"/>' +
      '<rect x="9.3" y="10.8" width="2.4" height="2.4" fill="currentColor" stroke="none"/>' +
      '<circle cx="6.6" cy="11.3" r="1.4"/><circle cx="14.5" cy="12.7" r="1.4"/>',
  ),
  // Points with a fair curve threaded through them — the dots are the input,
  // where the Pen's icon shows handles, which are not part of this tool.
  spline: wrap(
    '<path d="M3 18 C7 18 8 6 12 6 C16 6 17 15 21 15"/>' +
      '<circle cx="3" cy="18" r="1.7" fill="currentColor"/>' +
      '<circle cx="12" cy="6" r="1.7" fill="currentColor"/>' +
      '<circle cx="21" cy="15" r="1.7" fill="currentColor"/>',
  ),
  rotate: wrap('<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>'),
  scale: wrap('<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>'),
  text: wrap('<path d="M4 7V4h16v3M9 20h6M12 4v16"/>'),
  // Two chevrons facing each other across a dashed axis — classic mirror symbol.
  mirror: wrap(
    '<line x1="12" y1="3" x2="12" y2="21" stroke-dasharray="2 2"/>' +
      '<polyline points="9,7 5,12 9,17"/>' +
      '<polyline points="15,7 19,12 15,17"/>',
  ),
  // Two lines meeting at a corner, with a rounded arc replacing the sharp vertex.
  fillet: wrap(
    '<line x1="4" y1="4" x2="4" y2="12"/>' +
      '<path d="M4,12 A8,8 0 0,1 12,20"/>' +
      '<line x1="12" y1="20" x2="20" y2="20"/>',
  ),
  // Two lines meeting at a corner, with a straight bevel cutting across.
  chamfer: wrap(
    '<line x1="4" y1="4" x2="4" y2="14"/>' +
      '<line x1="4" y1="14" x2="14" y2="20"/>' +
      '<line x1="14" y1="20" x2="20" y2="20"/>',
  ),
  // Two boards meshing along a seam: one board's fingers in the other's slots.
  fingerJoint: wrap(
    '<path d="M3 4 H11 V8 H14 V12 H11 V16 H14 V20 H3 Z"/>' +
      '<path d="M21 4 H12 V8 H15 V12 H12 V16 H15 V20 H21"/>',
  ),
  // Scissors over the line they cut — AutoCAD's TRIM symbol.
  //
  // This used to be a horizontal line with a 4-unit gap at the centre and a
  // vertical line through it, described in this comment as "the middle dashed
  // to indicate removal". It was not dashed: three plain strokes, and a gap
  // that size vanishes at 24px, so the icon rendered as a plain `+` — one the
  // Point tool's crosshair also renders as, nine buttons away. Dashing the
  // removed stub for real was tried and reads as `⊢`, i.e. as Extend.
  trim: wrap(
    '<path d="M2.5 20.5h19"/>' +
      '<path d="M7.5 3.5 15.5 14M15.5 3.5 7.5 14"/>' +
      '<circle cx="6.6" cy="15.6" r="2"/><circle cx="16.4" cy="15.6" r="2"/>',
  ),
  // A line growing (dashed extension) to meet a wall on the right.
  extend: wrap(
    '<line x1="3" y1="12" x2="11" y2="12"/>' +
      '<line x1="11" y1="12" x2="18" y2="12" stroke-dasharray="2 2"/>' +
      '<line x1="18" y1="5" x2="18" y2="19"/>',
  ),
  // Stadium / oblong: two semicircles joined by parallel lines.
  slot: wrap('<path d="M9 7 A5 5 0 0 0 9 17 H15 A5 5 0 0 0 15 7 Z"/>'),
  // Regular hexagon (flat-top orientation).
  polygon: wrap('<polygon points="12,4 18.9,8 18.9,16 12,20 5.1,16 5.1,8"/>'),
  // A ruler with tick marks.
  measure: wrap(
    '<rect x="2" y="8" width="20" height="8" rx="1"/>' +
      '<line x1="6" y1="8" x2="6" y2="12"/>' +
      '<line x1="10" y1="8" x2="10" y2="12"/>' +
      '<line x1="14" y1="8" x2="14" y2="12"/>' +
      '<line x1="18" y1="8" x2="18" y2="12"/>',
  ),
  // Chrome icons — undo/redo (top bar) and the design-tree toggle (palette) —
  // share the 24x24 stroke style even though they sit outside the tool list.
  undo: wrap(`<path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/>`),
  redo: wrap(`<path d="M21 7v6h-6"/><path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3L21 13"/>`),
  fullscreen: wrap(
    `<path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/>`,
  ),
  exitFullscreen: wrap(
    `<path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"/>`,
  ),
  tree: wrap(
    `<rect x="9" y="2" width="6" height="5" rx="1"/><rect x="2" y="17" width="6" height="5" rx="1"/><rect x="16" y="17" width="6" height="5" rx="1"/><path d="M12 7v4"/><path d="M12 11H5v6"/><path d="M12 11h7v6"/>`,
  ),
  // Transport controls for the 3-D preview's simulation, and the clock the CAM
  // list marks its run-time estimates with. These were `▶ ⏸ ⟳ ⏱` typed into
  // `textContent`, which is what `ui/stateIcons.ts` and test/noEmojiIcons.test.ts
  // argue against — except those four sat outside `src/ui`, or outside the
  // test's character ranges, so nothing said so. `⏸` and `⏱` in particular are
  // in the block Segoe UI Emoji claims, so on Windows they could come back
  // coloured and at whatever advance width that font chose.
  play: wrap('<path d="M7 4.5 19.5 12 7 19.5z" fill="currentColor"/>'),
  pause: wrap(
    '<rect x="6.5" y="4.5" width="4" height="15" rx="1" fill="currentColor" stroke="none"/>' +
      '<rect x="13.5" y="4.5" width="4" height="15" rx="1" fill="currentColor" stroke="none"/>',
  ),
  resetView: wrap('<path d="M3 12a9 9 0 1 0 2.6-6.4L3 8"/><path d="M3 3v5h5"/>'),
  clock: wrap('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'),
} as const;
