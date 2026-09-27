/**
 * Living Hinge Generator — flexible laser-cut lattice patterns that allow rigid
 * sheet material (plywood, MDF, acrylic) to bend around tight radii.
 *
 * Emits:
 *  - An array of alternating slit cut lines on a "Hinge Cuts" layer.
 *  - An outer perimeter bounding box (through profile cutout).
 *
 * Centred on the origin; the runner places it in the work area.
 */

import type { Generator } from "./index";
import type { Handle, Pt } from "./sketch";

export const livingHinge: Generator = {
  id: "living-hinge",
  name: "Living Hinge",
  description:
    "A flexible laser-cut lattice pattern that lets wood and acrylic bend smoothly around curved corners.",
  build(s) {
    const width = s.param("width", 100, { unit: "len", min: 10, label: "Total width" });
    const height = s.param("height", 60, { unit: "len", min: 10, label: "Hinge height" });
    const cutPitch = s.param("cutPitch", 3, { unit: "len", min: 1, label: "Column cut pitch" });
    const slitLength = s.param("slitLength", 15, {
      unit: "len",
      min: 2,
      label: "Slit segment length",
    });
    const gap = s.param("gap", 2, { unit: "len", min: 0.5, label: "Vertical segment gap" });
    const border = s.param("border", 5, { unit: "len", min: 0, label: "Solid margin" });
    const pattern = s.param("pattern", 1, {
      choices: [
        { value: 1, label: "Straight alternating slits" },
        { value: 2, label: "Wavy sine flex" },
      ],
      label: "Hinge style",
    });

    const halfW = width / 2;
    const halfH = height / 2;

    // Outer perimeter
    s.key("outer");
    const outer = s.rect({ x: -halfW, y: -halfH }, { w: width, h: height });

    const activeW = width - 2 * border;
    const activeH = height - 2 * border;

    if (activeW <= cutPitch || activeH <= slitLength) {
      s.note("Border margin is too large for the hinge dimensions — hinge cuts omitted.", {
        key: "hingeMarginTooLarge",
      });
      return [outer];
    }

    const numCols = Math.max(1, Math.floor(activeW / cutPitch));
    const startX = -halfW + border + (activeW - (numCols - 1) * cutPitch) / 2;
    const startY = -halfH + border;
    const endY = halfH - border;
    const period = slitLength + gap;

    s.layer("Hinge Cuts", "#ef4444");
    const slitHandles: Handle[] = [];

    for (let col = 0; col < numCols; col++) {
      const cx = startX + col * cutPitch;
      const isEven = col % 2 === 0;
      const offset = isEven ? 0 : period / 2;

      let y = startY - period + offset;
      let slitIdx = 0;

      while (y < endY + period) {
        const y0 = Math.max(startY, y);
        const y1 = Math.min(endY, y + slitLength);

        if (y1 - y0 >= 1.0) {
          s.key(`slit-${col}-${slitIdx}`);
          if (pattern === 2) {
            // Wavy sine flex
            const amp = Math.min(cutPitch * 0.35, 1.2);
            const segs = 6;
            const pts: Pt[] = [];
            for (let i = 0; i <= segs; i++) {
              const t = i / segs;
              const curY = y0 + t * (y1 - y0);
              const curX = cx + amp * Math.sin(t * Math.PI * 2);
              pts.push({ x: curX, y: curY });
            }
            slitHandles.push(s.polyline(pts, { closed: false }));
          } else {
            // Straight slit line
            slitHandles.push(s.line({ x: cx, y: y0 }, { x: cx, y: y1 }));
          }
          slitIdx++;
        }

        y += period;
      }
    }

    s.layer(); // back to default

    if (slitHandles.length > 0) {
      s.suggestOp({
        name: "Living hinge — Slit cuts",
        kind: "engrave",
        targets: slitHandles,
        depth: "through",
      });
    }

    s.suggestOp({
      name: "Living hinge — Perimeter cutout",
      kind: "profile-outside",
      targets: [outer],
      depth: "through",
    });

    return [outer, ...slitHandles];
  },
};
