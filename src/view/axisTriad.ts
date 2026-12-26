/**
 * Which way X, Y and Z point on screen, as the inside of a 44 x 44 SVG with its
 * origin at 22, 22. Shown on the drawing's turn button.
 *
 * The axes are named in the DOCUMENT's terms (Z up, Y away from the operator), and
 * kept here with Y as height and Z as minus document Y. `over`: the part is turned
 * over, left to right ("h") or near to far ("v"), and its axes with it.
 */
const AXES: { name: string; dir: [number, number, number]; color: string }[] = [
  { name: "X", dir: [1, 0, 0], color: "#ff6b6b" },
  { name: "Y", dir: [0, 0, -1], color: "#6bdc7f" },
  { name: "Z", dir: [0, 1, 0], color: "#6bb8ff" },
];
const ARM = 17;

export function axisTriad(yaw: number, pitch: number, over: "h" | "v" | null = null): string {
  const sy = Math.sin(pitch);
  const cy = Math.cos(pitch);
  const sw = Math.sin(yaw);
  const cw = Math.cos(yaw);
  // Screen projection of a GL-space direction through the view's own basis:
  //   right = ( cos yaw, 0, -sin yaw )
  //   up    = ( -sin pitch sin yaw, cos pitch, -sin pitch cos yaw )
  // Screen Y is inverted because SVG's Y grows downward.
  const lie = ([x, up, z]: [number, number, number]): [number, number, number] =>
    over ? [over === "h" ? -x : x, -up, over === "v" ? -z : z] : [x, up, z];
  const project = (d: [number, number, number]): [number, number] => [
    d[0] * cw + d[2] * -sw,
    -(d[0] * -sy * sw + d[1] * cy + d[2] * -sy * cw),
  ];
  // Farthest first, so a near axis overlaps a far one rather than the reverse.
  const depth = (d: [number, number, number]) => d[0] * cy * sw + d[1] * sy + d[2] * cy * cw;
  return AXES.map((axis) => ({ ...axis, dir: lie(axis.dir) }))
    .sort((a, b) => depth(a.dir) - depth(b.dir))
    .map(({ name, dir, color }) => {
      const [px, py] = project(dir);
      // End on, an axis is a dot, and its letter would sit on the other two.
      if (Math.hypot(px, py) < 0.2) return `<circle cx="22" cy="22" r="2.6" fill="${color}"/>`;
      const x = 22 + px * ARM;
      const y = 22 + py * ARM;
      return (
        `<line x1="22" y1="22" x2="${x.toFixed(2)}" y2="${y.toFixed(2)}" ` +
        `stroke="${color}" stroke-width="1.8" stroke-linecap="round"/>` +
        `<text x="${(22 + px * (ARM + 5)).toFixed(2)}" y="${(22 + py * (ARM + 5)).toFixed(2)}" ` +
        `fill="${color}" font-size="9" font-weight="700" text-anchor="middle" ` +
        `dominant-baseline="central">${name}</text>`
      );
    })
    .join("");
}
