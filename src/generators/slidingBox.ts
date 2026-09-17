/**
 * Sliding-Lid Box Generator — a 6-panel coordinated gift box with finger-jointed
 * corners, captive bottom dado groove, and sliding lid runners with thumb pull.
 *
 * Emits:
 *  - 4× Walls (front wall with dropped top edge; back/left/right with sliding lid tracks).
 *  - 1× Bottom panel.
 *  - 1× Sliding top lid with thumb pull.
 *  - Dado pockets for bottom floor and top lid tracks on a "Grooves" layer.
 *
 * Centred on the origin; the runner places it in the work area.
 */

import type { Generator } from "./index";
import type { Handle, Pt } from "./sketch";

interface CombSpec {
  fingerW: number;
  depth: number;
  protrude: boolean;
  firstActive: boolean;
  insetStart: number;
  insetEnd: number;
  clearance: number;
}

function comb(len: number, spec: CombSpec): Pt[] {
  const s = spec.insetStart;
  const e = len - spec.insetEnd;
  const span = e - s;
  const n = Math.max(2, Math.round(span / spec.fingerW));
  const w = span / n;
  const sign = spec.protrude ? 1 : -1;
  const c = spec.clearance;
  const isActive = (i: number) => (spec.firstActive ? i % 2 === 0 : i % 2 === 1);

  const boundary = (k: number): number => {
    const x = s + w * k;
    if (k <= 0 || k >= n) return x;
    return isActive(k - 1) ? Math.min(e, x + c / 2) : Math.max(s, x - c / 2);
  };

  const pts: Pt[] = [
    { x: 0, y: 0 },
    { x: s, y: 0 },
  ];
  let curY = 0;
  for (let i = 0; i < n; i++) {
    const active = isActive(i);
    const y = active ? sign * spec.depth : 0;
    const x0 = boundary(i);
    const x1 = boundary(i + 1);
    if (y !== curY) {
      pts.push({ x: x0, y });
      curY = y;
    }
    pts.push({ x: x1, y });
  }
  if (curY !== 0) pts.push({ x: e, y: 0 });
  pts.push({ x: len, y: 0 });
  return pts;
}

function straight(len: number): Pt[] {
  return [
    { x: 0, y: 0 },
    { x: len, y: 0 },
  ];
}

function place(pts: Pt[], a: Pt, b: Pt, out: Pt): Pt[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L = Math.hypot(dx, dy) || 1;
  const ux = dx / L;
  const uy = dy / L;
  return pts.map((p) => ({
    x: a.x + ux * p.x + out.x * p.y,
    y: a.y + uy * p.x + out.y * p.y,
  }));
}

const near = (a: Pt, b: Pt) => Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9;

interface PanelSpecs {
  bottom?: CombSpec;
  right?: CombSpec;
  top?: CombSpec;
  left?: CombSpec;
}

function removeSpurs(pts: Pt[]): Pt[] {
  let cur = pts;
  for (let pass = 0; pass < pts.length; pass++) {
    let changed = false;
    const n = cur.length;
    const next: Pt[] = [];
    for (let i = 0; i < n; i++) {
      const prev = cur[(i - 1 + n) % n];
      const v = cur[i];
      const after = cur[(i + 1) % n];
      const ax = v.x - prev.x;
      const ay = v.y - prev.y;
      const bx = after.x - v.x;
      const by = after.y - v.y;
      const cross = ax * by - ay * bx;
      const dot = ax * bx + ay * by;
      if (Math.abs(cross) < 1e-9 && dot < -1e-9) {
        changed = true;
        continue;
      }
      next.push(v);
    }
    cur = next;
    if (!changed) break;
  }
  return cur;
}

function makePanel(w: number, h: number, specs: PanelSpecs): Pt[] {
  const bl = { x: 0, y: 0 };
  const br = { x: w, y: 0 };
  const tr = { x: w, y: h };
  const tl = { x: 0, y: h };
  const edge = (len: number, spec: CombSpec | undefined) =>
    spec ? comb(len, spec) : straight(len);

  const segs: Pt[][] = [
    place(edge(w, specs.bottom), bl, br, { x: 0, y: -1 }),
    place(edge(h, specs.right), br, tr, { x: 1, y: 0 }),
    place(edge(w, specs.top), tl, tr, { x: 0, y: 1 }).reverse(),
    place(edge(h, specs.left), bl, tl, { x: -1, y: 0 }).reverse(),
  ];

  const out: Pt[] = [];
  for (const seg of segs) {
    for (const p of seg) {
      if (out.length && near(out[out.length - 1], p)) continue;
      out.push(p);
    }
  }
  if (out.length > 1 && near(out[0], out[out.length - 1])) out.pop();
  return removeSpurs(out);
}

function notchedRect(w: number, h: number, notch: number): Pt[] {
  const n = Math.max(0, notch);
  return [
    { x: n, y: 0 },
    { x: w - n, y: 0 },
    { x: w - n, y: n },
    { x: w, y: n },
    { x: w, y: h - n },
    { x: w - n, y: h - n },
    { x: w - n, y: h },
    { x: n, y: h },
    { x: n, y: h - n },
    { x: 0, y: h - n },
    { x: 0, y: n },
    { x: n, y: n },
  ];
}

function rectPoly(w: number, h: number): Pt[] {
  return [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ];
}

export const slidingBox: Generator = {
  id: "sliding-box",
  name: "Sliding-Lid Box",
  description:
    "A 6-panel gift box with finger-jointed corners, bottom groove, and a sliding lid with thumb pull.",
  build(s) {
    const length = s.param("length", 120, { unit: "len", min: 30, label: "Internal length" });
    const width = s.param("width", 80, { unit: "len", min: 30, label: "Internal width" });
    const height = s.param("height", 50, { unit: "len", min: 20, label: "Internal height" });
    const t = s.param("thickness", 4, { unit: "len", min: 1.5, label: "Material thickness" });
    const f = s.param("fingerW", 8, { unit: "len", min: 2, label: "Finger comb width" });
    const clearance = s.param("clearance", 0.1, { unit: "len", min: 0, label: "Joint clearance" });
    const lidClearance = s.param("lidClearance", 0.3, {
      unit: "len",
      min: 0,
      label: "Lid clearance",
    });
    const thumbPull = s.param("thumbPull", 1, {
      choices: [
        { value: 0, label: "None" },
        { value: 1, label: "Half-moon notch" },
        { value: 2, label: "Center hole" },
      ],
      label: "Thumb pull style",
    });

    // Total outer dimensions
    const outerL = length + 2 * t;
    const outerW = width + 2 * t;
    const totalH = height + 2 * t;

    // Corner combs
    const cornerFB: CombSpec = {
      fingerW: f,
      depth: t,
      protrude: true,
      firstActive: true,
      insetStart: 0,
      insetEnd: 0,
      clearance,
    };
    const cornerSide: CombSpec = {
      fingerW: f,
      depth: t,
      protrude: false,
      firstActive: false,
      insetStart: 0,
      insetEnd: 0,
      clearance,
    };

    const lidTrackOffsetFromTop = t; // top wall margin above track
    const lidTrackWidth = t + lidClearance;
    const frontDrop = lidTrackOffsetFromTop + lidTrackWidth; // drop front wall so lid slides over it

    // Wall panels
    const back = makePanel(outerL, totalH, { left: cornerFB, right: cornerFB });
    const left = makePanel(outerW, totalH, { left: cornerSide, right: cornerSide });
    const right = makePanel(outerW, totalH, { left: cornerSide, right: cornerSide });
    const front = makePanel(outerL, totalH - frontDrop, { left: cornerFB, right: cornerFB });

    // Bottom panel (notched corners to clear corner joints)
    const bottom = notchedRect(outerL - t - clearance, outerW - t - clearance, t / 2);

    // Sliding Lid panel: spans from back wall groove to front wall outer edge
    const lidW = outerW - t - lidClearance;
    const lidL = outerL - t / 2 - lidClearance;
    const lidOutline: Pt[] = [
      { x: 0, y: 0 },
      { x: lidL, y: 0 },
      { x: lidL, y: lidW },
      { x: 0, y: lidW },
    ];

    const shift = (pts: Pt[], ox: number, oy: number): Pt[] =>
      pts.map((p) => ({ x: p.x + ox, y: p.y + oy }));

    const g = Math.max(4 * t, 6);

    // Layout arrangement (2 columns)
    const xCol1 = 0;
    const xCol2 = Math.max(outerL, outerW) + g;

    const yBack = 0;
    const yFront = totalH + g;
    const yLeft = yFront + (totalH - frontDrop) + g;
    const yRight = yLeft + totalH + g;

    const yBottom = 0;
    const yLid = outerW - t + g;

    const keyed = (k: string, pts: Pt[]): Handle => {
      s.key(k);
      return s.polyline(pts, { closed: true });
    };

    const profiles: Handle[] = [
      keyed("back-wall", shift(back, xCol1, yBack)),
      keyed("front-wall", shift(front, xCol1, yFront)),
      keyed("left-wall", shift(left, xCol1, yLeft)),
      keyed("right-wall", shift(right, xCol1, yRight)),
      keyed("bottom-panel", shift(bottom, xCol2, yBottom)),
      keyed("lid-panel", shift(lidOutline, xCol2, yLid)),
    ];

    // Optional thumb pull on the lid
    const lidPulls: Handle[] = [];
    if (thumbPull === 1) {
      // Through hole for finger pull
      s.key("thumb-hole");
      const holeR = Math.min(8, lidW / 6);
      const holeCenter = { x: xCol2 + lidL - 25, y: yLid + lidW / 2 };
      lidPulls.push(s.circle(holeCenter, holeR));
    } else if (thumbPull === 2) {
      // Recessed finger pocket
      s.layer("Lid Pull Recess", "#3b82f6");
      s.key("thumb-recess");
      const holeR = Math.min(10, lidW / 5);
      const holeCenter = { x: xCol2 + lidL - 25, y: yLid + lidW / 2 };
      lidPulls.push(s.circle(holeCenter, holeR));
      s.layer();
    }

    // Grooves / Dado tracks (bottom dados and lid runners)
    s.layer("Groove pockets", "#f59e0b");
    const bottomGrooveY = t;
    const lidGrooveY = totalH - lidTrackOffsetFromTop - lidTrackWidth;

    const grooveOf = (len: number, w: number): Pt[] => rectPoly(len - 2 * t, w);
    const groove = (len: number, ox: number, oy: number, w = t + clearance) =>
      shift(grooveOf(len, w), ox + t, oy);

    const grooves: Handle[] = [
      // Bottom dados
      keyed("groove-bottom-back", groove(outerL, xCol1, yBack + bottomGrooveY)),
      keyed("groove-bottom-front", groove(outerL, xCol1, yFront + bottomGrooveY)),
      keyed("groove-bottom-left", groove(outerW, xCol1, yLeft + bottomGrooveY)),
      keyed("groove-bottom-right", groove(outerW, xCol1, yRight + bottomGrooveY)),
      // Top lid tracks
      keyed("groove-lid-back", groove(outerL, xCol1, yBack + lidGrooveY, lidTrackWidth)),
      keyed("groove-lid-left", groove(outerW, xCol1, yLeft + lidGrooveY, lidTrackWidth)),
      keyed("groove-lid-right", groove(outerW, xCol1, yRight + lidGrooveY, lidTrackWidth)),
    ];
    s.layer(); // back to default

    const slotW = totalH / Math.max(2, Math.round(totalH / f));

    s.suggestOp({
      name: "Dado grooves & Lid tracks — Pocket",
      kind: "pocket",
      targets: grooves,
      depth: -t / 2,
      cornerStyle: "dogbone",
      toolDiameter: Math.max(1, Math.min(6, t / 2)),
    });

    if (lidPulls.length > 0 && thumbPull === 1) {
      s.suggestOp({
        name: "Lid thumb hole — Inside profile",
        kind: "profile-inside",
        targets: lidPulls,
        depth: "through",
        toolDiameter: Math.max(1, Math.min(3.175, slotW)),
      });
    } else if (lidPulls.length > 0 && thumbPull === 2) {
      s.suggestOp({
        name: "Lid finger recess — Pocket",
        kind: "pocket",
        targets: lidPulls,
        depth: -t / 2,
        toolDiameter: Math.max(1, Math.min(3.175, slotW)),
      });
    }

    s.suggestOp({
      name: "Sliding box panels — Profile (outside)",
      kind: "profile-outside",
      targets: profiles,
      depth: "through",
      cornerStyle: "dogbone",
      toolDiameter: Math.max(1, Math.min(6, slotW)),
    });

    return [...profiles, ...grooves, ...lidPulls];
  },
};
