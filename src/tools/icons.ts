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
  ellipse: wrap(
    '<ellipse cx="12" cy="12" rx="9" ry="5.5"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/>',
  ),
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
  offset: wrap('<circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="8.5"/>'),
  bezier: wrap(
    '<path d="M4 18 C6 4 18 20 20 6"/><circle cx="4" cy="18" r="1.5" fill="currentColor"/><circle cx="20" cy="6" r="1.5" fill="currentColor"/><line x1="4" y1="18" x2="6" y2="4" opacity="0.5"/><line x1="20" y1="6" x2="18" y2="20" opacity="0.5"/>',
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
  // A line split at a crossing edge, with the middle dashed to indicate removal.
  trim: wrap(
    '<line x1="3" y1="12" x2="10" y2="12"/>' +
      '<line x1="14" y1="12" x2="21" y2="12"/>' +
      '<line x1="12" y1="5" x2="12" y2="19"/>',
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
} as const;
