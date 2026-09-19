/**
 * Render a small, self-contained SVG preview of a .rcam document's geometry —
 * used to turn the welcome-screen example/recent list into a visual gallery.
 *
 * Works directly off the serialized `RcamFile` (plain JSON), so it needs no
 * CADDocument, no constraint solve, and no font loading. Geometry is flipped to
 * Y-down (matching SVG) and the viewBox is fit to the geometry's bounding box —
 * not the stock canvas — so even a small part fills the thumbnail. Stroke width
 * scales with the viewBox so lines stay visible at any part size, and the SVG
 * inherits `currentColor` so the caller controls (and can hover-animate) colour.
 */

import type { RcamFile } from "../io/fileio";

const TAU = Math.PI * 2;

interface Pt {
  x: number;
  y: number;
}

/** A usable point from untrusted JSON — see the polybezier branch. */
const isPt = (v: unknown): v is Pt => {
  const p = v as Pt | null;
  return !!p && Number.isFinite(p.x) && Number.isFinite(p.y);
};

const n = (v: number): string => parseFloat(v.toFixed(3)).toString();
const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** SVG path for an arc (Y already flipped via `fy`); mirrors svgExport's sweep. */
function arcPath(
  cx: number,
  cy: number,
  r: number,
  sa: number,
  ea: number,
  fy: (y: number) => number,
): string {
  const span = (((ea - sa) % TAU) + TAU) % TAU;
  const sx = cx + r * Math.cos(sa),
    sy = fy(cy + r * Math.sin(sa));
  const ex = cx + r * Math.cos(ea),
    ey = fy(cy + r * Math.sin(ea));
  const largeArc = span > Math.PI ? 1 : 0;
  return `M ${n(sx)} ${n(sy)} A ${n(r)} ${n(r)} 0 ${largeArc} 0 ${n(ex)} ${n(ey)}`;
}

/**
 * Build an inline SVG string previewing the document's geometry, or null when
 * there's nothing drawable (empty doc / only construction geometry).
 */
export function renderThumbnailSvg(file: RcamFile): string | null {
  const H = file.canvas?.height ?? 0;
  const fy = (y: number): number => H - y;

  const prims: string[] = [];
  /**
   * Points, held back until the viewBox is known.
   *
   * A point has no extent, so its marker cannot be sized in world units the way
   * every other primitive here is — it has to scale with the finished view the
   * same way `strokeW` does. Collected now, emitted below.
   */
  const pointMarks: Pt[] = [];
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  const acc = (x: number, y: number): void => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };

  for (const e of (file.entities ?? []) as Record<string, unknown>[]) {
    if (!e || e.isConstruction) continue;
    switch (e.type) {
      case "line": {
        const a = e.a as Pt,
          b = e.b as Pt;
        if (!a || !b) break;
        acc(a.x, fy(a.y));
        acc(b.x, fy(b.y));
        prims.push(`<line x1="${n(a.x)}" y1="${n(fy(a.y))}" x2="${n(b.x)}" y2="${n(fy(b.y))}"/>`);
        break;
      }
      case "circle": {
        const c = e.center as Pt,
          r = e.radius as number;
        if (!c || !(r > 0)) break;
        acc(c.x - r, fy(c.y) - r);
        acc(c.x + r, fy(c.y) + r);
        prims.push(`<circle cx="${n(c.x)}" cy="${n(fy(c.y))}" r="${n(r)}"/>`);
        break;
      }
      case "polybezier": {
        // Raw JSON from a file this did not write, so every field is checked
        // rather than trusted — same as the ellipse and circle below. `nd`
        // rather than `n` for the loop variable: `n` is this module's number
        // formatter and shadowing it here would be a trap for the next edit.
        const nodes = Array.isArray(e.nodes) ? (e.nodes as Record<string, Pt>[]) : [];
        const ok = nodes.filter((nd) => nd && isPt(nd.pos) && isPt(nd.inH) && isPt(nd.outH));
        if (ok.length < 2) break;
        const closed = e.closed === true;
        const segs = closed ? ok.length : ok.length - 1;
        const d: string[] = [`M ${n(ok[0].pos.x)} ${n(fy(ok[0].pos.y))}`];
        for (let i = 0; i < segs; i++) {
          const a = ok[i];
          const c = ok[(i + 1) % ok.length];
          // The CONTROL polygon, not the curve: a cubic never reaches its
          // handles, so this box is a superset and the thumbnail can sit a
          // little small inside it. That is the right trade here — nothing is
          // ever cropped, and the alternative is flattening every cubic to
          // frame a 40px picture.
          for (const q of [a.pos, a.outH, c.inH, c.pos]) acc(q.x, fy(q.y));
          d.push(
            `C ${n(a.outH.x)} ${n(fy(a.outH.y))} ` +
              `${n(c.inH.x)} ${n(fy(c.inH.y))} ` +
              `${n(c.pos.x)} ${n(fy(c.pos.y))}`,
          );
        }
        if (closed) d.push("Z");
        prims.push(`<path d="${d.join(" ")}"/>`);
        break;
      }
      case "ellipse": {
        // Reads raw JSON from a file it did not write, so every field is
        // checked rather than trusted — same as the circle above.
        const c = e.center as Pt,
          rx = e.rx as number,
          ry = e.ry as number;
        if (!c || !(rx > 0) || !(ry > 0)) break;
        const ang = typeof e.angle === "number" ? e.angle : 0;
        // Bounds of the ROTATED ellipse: using rx/ry raw would crop a rotated
        // one out of its own thumbnail.
        const hx = Math.hypot(rx * Math.cos(ang), ry * Math.sin(ang));
        const hy = Math.hypot(rx * Math.sin(ang), ry * Math.cos(ang));
        acc(c.x - hx, fy(c.y) - hy);
        acc(c.x + hx, fy(c.y) + hy);
        // SVG rotates clockwise in a Y-down frame, which is the same sense as
        // CCW in the Y-up world once `fy` has flipped it — so the angle passes
        // through negated, exactly once.
        const deg = (-ang * 180) / Math.PI;
        const xf = ang ? ` transform="rotate(${n(deg)} ${n(c.x)} ${n(fy(c.y))})"` : "";
        prims.push(`<ellipse cx="${n(c.x)}" cy="${n(fy(c.y))}" rx="${n(rx)}" ry="${n(ry)}"${xf}/>`);
        break;
      }
      case "rectangle": {
        const p0 = e.p0 as Pt,
          p1 = e.p1 as Pt;
        if (!p0 || !p1) break;
        const x = Math.min(p0.x, p1.x),
          top = Math.max(p0.y, p1.y);
        const w = Math.abs(p1.x - p0.x),
          h = Math.abs(p1.y - p0.y);
        acc(x, fy(top));
        acc(x + w, fy(top) + h);
        prims.push(`<rect x="${n(x)}" y="${n(fy(top))}" width="${n(w)}" height="${n(h)}"/>`);
        break;
      }
      case "polyline": {
        const pts = (e.points ?? []) as Pt[];
        if (pts.length < 2) break;
        for (const p of pts) acc(p.x, fy(p.y));
        const ps = pts.map((p) => `${n(p.x)},${n(fy(p.y))}`).join(" ");
        prims.push(e.closed ? `<polygon points="${ps}"/>` : `<polyline points="${ps}"/>`);
        break;
      }
      case "arc": {
        const c = e.center as Pt,
          r = e.radius as number;
        if (!c || !(r > 0)) break;
        const sa = (e.startAngle as number) ?? 0,
          ea = (e.endAngle as number) ?? 0;
        const span = (((ea - sa) % TAU) + TAU) % TAU;
        for (let i = 0; i <= 16; i++) {
          const t = sa + span * (i / 16);
          acc(c.x + r * Math.cos(t), fy(c.y + r * Math.sin(t)));
        }
        prims.push(`<path d="${arcPath(c.x, c.y, r, sa, ea, fy)}"/>`);
        break;
      }
      case "bezier": {
        const p0 = e.p0 as Pt,
          p1 = e.p1 as Pt,
          p2 = e.p2 as Pt,
          p3 = e.p3 as Pt;
        if (!p0 || !p1 || !p2 || !p3) break;
        for (const p of [p0, p1, p2, p3]) acc(p.x, fy(p.y));
        prims.push(
          `<path d="M ${n(p0.x)} ${n(fy(p0.y))} C ${n(p1.x)} ${n(fy(p1.y))} ${n(p2.x)} ${n(fy(p2.y))} ${n(p3.x)} ${n(fy(p3.y))}"/>`,
        );
        break;
      }
      case "point": {
        const pos = e.pos as Pt;
        if (!pos) break;
        acc(pos.x, fy(pos.y));
        pointMarks.push({ x: pos.x, y: fy(pos.y) });
        break;
      }
      case "image": {
        // The placement box, not the pixels: a thumbnail is a shape preview, and
        // an image reads as its footprint here. Without this branch a document
        // made only of images collected no primitives at all and got NO
        // thumbnail — the welcome screen showed a blank card.
        const pos = e.position as Pt;
        const w = (e.widthMM as number) ?? 0;
        const h = (e.heightMM as number) ?? 0;
        if (!pos || w <= 0 || h <= 0) break;
        const top = fy(pos.y + h);
        acc(pos.x, top);
        acc(pos.x + w, top + h);
        const deg = n((-((e.angle as number) ?? 0) * 180) / Math.PI);
        const tf = deg !== "0" ? ` transform="rotate(${deg} ${n(pos.x)} ${n(fy(pos.y))})"` : "";
        prims.push(`<rect x="${n(pos.x)}" y="${n(top)}" width="${n(w)}" height="${n(h)}"${tf}/>`);
        break;
      }
      case "text": {
        const pos = e.position as Pt;
        if (!pos) break;
        const size = (e.sizeMM as number) ?? 5;
        const txt = String(e.text ?? "");
        // Approximate text extent (no font metrics here) so it factors into bounds.
        const w = Math.max(1, txt.length * size * 0.6);
        acc(pos.x, fy(pos.y));
        acc(pos.x + w, fy(pos.y) - size);
        const deg = n((-((e.angle as number) ?? 0) * 180) / Math.PI);
        const tf = deg !== "0" ? ` transform="rotate(${deg} ${n(pos.x)} ${n(fy(pos.y))})"` : "";
        prims.push(
          `<text x="${n(pos.x)}" y="${n(fy(pos.y))}" font-size="${n(size)}" fill="currentColor" stroke="none" font-family="sans-serif"${tf}>${esc(txt)}</text>`,
        );
        break;
      }
    }
  }

  if ((prims.length === 0 && pointMarks.length === 0) || !Number.isFinite(minX)) return null;

  // ---------------------------------------------------------------------
  // The wrap, for a rotary document.
  //
  // A rotary canvas IS the unrolled surface of the rod: one axis runs along its
  // length, the other is the circumference, and the diameter-to-canvas lock
  // keeps that axis exactly one turn (pi * D). Drawn flat with nothing to say
  // so, the spiral-dowel example is four disconnected strokes — two verticals
  // and two diagonals — and nobody would guess it is a dowel with two helical
  // flutes and a ring at each end. The geometry was never wrong; the context
  // was missing.
  //
  // This is the same answer view/rotaryOverlay.ts gives on the canvas, minus
  // its degree ruler: the ruler's labels are unreadable at thumbnail size, and
  // a thumbnail is answering "what is this" rather than "where is 90 degrees".
  // What survives is the pair of seam edges — the two lines that are the SAME
  // line on the rod — and the quarter turns between them.
  //
  // Drawn after the geometry so the marks sit behind nothing and, more
  // importantly, after the bounds are known: the seam spans whatever the
  // drawing spans, not the whole stock, because the view is fitted to the
  // geometry rather than to the canvas.
  const rotary = file.rotary as { wrapAxis?: string } | undefined;
  const isRotaryDoc =
    !!rotary && ["mill-rotary", "laser-rotary"].includes(String(file.machineKind ?? ""));
  if (isRotaryDoc) {
    const wrapY = (rotary.wrapAxis ?? "y") === "y";
    const extent = wrapY ? H : (file.canvas?.width ?? 0);
    if (extent > 0) {
      // 0 and one full turn are the seam; the quarters are the graduations
      // between. Fractions rather than angles: this says "it wraps, and this is
      // how far round", which is all a preview can carry.
      const marks: { at: number; seam: boolean }[] = [
        { at: 0, seam: true },
        { at: 0.25, seam: false },
        { at: 0.5, seam: false },
        { at: 0.75, seam: false },
        { at: 1, seam: true },
      ];
      const lines: string[] = [];
      for (const m of marks) {
        const v = extent * m.at;
        // A seam is solid and a quarter is dashed, and both are faint: they are
        // the paper this is drawn on, not part of the part.
        const style = m.seam
          ? ` stroke-opacity="0.55"`
          : ` stroke-opacity="0.3" stroke-dasharray="2 3"`;
        if (wrapY) {
          lines.push(
            `<line x1="${n(minX)}" y1="${n(fy(v))}" x2="${n(maxX)}" y2="${n(fy(v))}"${style}/>`,
          );
        } else {
          lines.push(`<line x1="${n(v)}" y1="${n(minY)}" x2="${n(v)}" y2="${n(maxY)}"${style}/>`);
        }
      }
      // The seam has to be INSIDE the view even when no geometry reaches it —
      // a design sitting in the middle of the rod would otherwise be framed
      // without the thing that explains it.
      if (wrapY) {
        acc(minX, fy(0));
        acc(maxX, fy(extent));
      } else {
        acc(0, minY);
        acc(extent, maxY);
      }
      // Unshifted onto the front so the geometry draws over the marks.
      prims.unshift(...lines);
    }
  }

  const bw = Math.max(maxX - minX, 0.001),
    bh = Math.max(maxY - minY, 0.001);
  const pad = Math.max(bw, bh) * 0.08 + 0.5;
  const vx = minX - pad,
    vy = minY - pad,
    vw = bw + pad * 2,
    vh = bh + pad * 2;
  // Stroke scales with the part so thin lines stay visible whatever the size.
  const strokeW = Math.max(vw, vh) * 0.012;

  // Point markers, now that there is a viewBox to size them against. A filled
  // dot rather than the canvas's cross: at thumbnail scale a cross's arms are
  // sub-pixel and it reads as nothing at all.
  for (const p of pointMarks) {
    prims.push(
      `<circle cx="${n(p.x)}" cy="${n(p.y)}" r="${n(strokeW * 2.5)}" fill="currentColor" stroke="none"/>`,
    );
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${n(vx)} ${n(vy)} ${n(vw)} ${n(vh)}" ` +
    `preserveAspectRatio="xMidYMid meet" fill="none" stroke="currentColor" ` +
    `stroke-width="${n(strokeW)}" stroke-linecap="round" stroke-linejoin="round">` +
    prims.join("") +
    `</svg>`
  );
}
