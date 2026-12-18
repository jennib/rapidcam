// A test plugin, written from docs/plugins.md alone (nothing read from src/), and
// driven by e2e/plugins.e2e.ts: choices, notes, layers, variables, keys through
// an edit, and a placement: "stock" part that follows a resize of the blank.
// Two parts: a cabinet door with cup-hinge bores, and clamp keep-outs on the blank.
definePlugin({
  id: "test.cabinet-door",
  name: "Cabinet door (test)",
  version: "0.1.0",
  author: "RapidCAM test",
  description: "A door panel with 35 mm hinge cups, and clamp keep-outs for the blank",
  api: 1,
  generators: [
    {
      id: "door",
      name: "Cabinet door with hinge cups",
      description: "Rounded-corner door, 35 mm cup bores and pilot holes",
      build(s) {
        const w = s.param("width", 400, { min: 100, max: 1200, unit: "len", label: "Width" });
        const h = s.param("height", 700, { min: 150, max: 2400, unit: "len", label: "Height" });
        const r = s.param("corner", 6, { min: 0, max: 50, unit: "len", label: "Corner radius" });
        const count = s.param("hinges", 2, {
          label: "Hinges",
          choices: [
            { value: 2, label: "2 hinges" },
            { value: 3, label: "3 hinges" },
            { value: 4, label: "4 hinges" },
          ],
        });
        const side = s.param("side", 0, {
          label: "Hinge side",
          choices: [
            { value: 0, label: "Left" },
            { value: 1, label: "Right" },
          ],
        });
        const inset = s.param("inset", 100, { min: 40, max: 400, unit: "len", label: "First hinge from end" });

        const x0 = -w / 2, x1 = w / 2, y0 = -h / 2, y1 = h / 2;
        const rr = Math.min(r, w / 2 - 0.01, h / 2 - 0.01);

        // Door outline: one closed polyline when square, lines and arcs when rounded.
        const outline = [];
        if (rr <= 0) {
          s.key("outline");
          outline.push(s.polyline([{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], { closed: true }));
        } else {
          s.key("edge-bottom"); outline.push(s.line({ x: x0 + rr, y: y0 }, { x: x1 - rr, y: y0 }));
          s.key("corner-br"); outline.push(s.arc({ x: x1 - rr, y: y0 + rr }, rr, 270, 360));
          s.key("edge-right"); outline.push(s.line({ x: x1, y: y0 + rr }, { x: x1, y: y1 - rr }));
          s.key("corner-tr"); outline.push(s.arc({ x: x1 - rr, y: y1 - rr }, rr, 0, 90));
          s.key("edge-top"); outline.push(s.line({ x: x1 - rr, y: y1 }, { x: x0 + rr, y: y1 }));
          s.key("corner-tl"); outline.push(s.arc({ x: x0 + rr, y: y1 - rr }, rr, 90, 180));
          s.key("edge-left"); outline.push(s.line({ x: x0, y: y1 - rr }, { x: x0, y: y0 + rr }));
          s.key("corner-bl"); outline.push(s.arc({ x: x0 + rr, y: y0 + rr }, rr, 180, 270));
        }

        // Hinge cups: 35 mm bore, centre 22.5 mm in from the hinge edge,
        // pilot holes 45 mm apart along the edge, 9.5 mm further in.
        const n = Math.round(count);
        const sign = side === 1 ? -1 : 1;
        const edgeX = side === 1 ? x1 : x0;
        const cupX = edgeX + sign * 22.5;
        const pilotX = cupX + sign * 9.5;
        const span = h - 2 * inset;
        if (span < 120 * (n - 1)) s.note(`${n} hinges sit closer than ${s.len(120)} apart: use fewer or a smaller inset`);
        if (s.stock.thickness < 16) s.note(`Hinge cups are 12.5 mm deep: the blank is only ${s.len(s.stock.thickness)} thick`);
        if (w < 22.5 + 17.5 + 50) s.note(`The door is too narrow for a hinge cup: make it wider than ${s.len(90)}`);

        s.layer("Hinges", "#f59e0b");
        const cups = [], pilots = [];
        for (let i = 0; i < n; i++) {
          const y = n === 1 ? 0 : y0 + inset + (span * i) / (n - 1);
          s.key(`cup-${i}`); cups.push(s.circle({ x: cupX, y }, 17.5));
          s.key(`pilot-${i}-a`); pilots.push(s.circle({ x: pilotX, y: y - 22.5 }, 1.5));
          s.key(`pilot-${i}-b`); pilots.push(s.circle({ x: pilotX, y: y + 22.5 }, 1.5));
        }
        s.layer();

        s.variable("doorWidth", String(w));
        s.suggestOp({ name: "Hinge cups", kind: "pocket", targets: cups, depth: -12.5, toolDiameter: 6, stepdown: 3 });
        s.suggestOp({ name: "Hinge pilots", kind: "drill", targets: pilots, depth: -10, toolDiameter: 3 });
        s.suggestOp({ name: "Door outline", kind: "profile-outside", targets: outline, depth: "through", toolDiameter: 6 });
        return [...outline, ...cups, ...pilots];
      },
    },
    {
      id: "clamps",
      name: "Clamp keep-outs on the blank",
      description: "Four clamp pads at the blank's corners, as a workholding layer",
      placement: "stock",
      build(s) {
        const size = s.param("size", 40, { min: 10, max: 150, unit: "len", label: "Pad size" });
        const height = s.param("height", 20, { min: 1, max: 100, unit: "len", label: "Clamp height" });
        const st = s.stock;
        s.layer("Clamps", "#888888", { fixture: true, fixtureHeight: height });
        const pads = [];
        const corners = [
          ["bl", st.x, st.y],
          ["br", st.x + st.width - size, st.y],
          ["tr", st.x + st.width - size, st.y + st.height - size],
          ["tl", st.x, st.y + st.height - size],
        ];
        for (const [k, x, y] of corners) {
          s.key(`pad-${k}`);
          pads.push(s.rect({ x, y }, { w: size, h: size }));
        }
        s.layer();
        if (size * 2 > Math.min(st.width, st.height)) s.note("The pads overlap: the blank is smaller than two pads");
        return pads;
      },
    },
  ],
});
