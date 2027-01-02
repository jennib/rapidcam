/**
 * Cut a posted program into a block of stock and hand back the block.
 *
 * For tests that ask what comes off the machine. Everything in between (the sampled
 * picture, the tool's shape, the 3-D preview) can agree with itself and still be
 * wrong about the part, so this reads nothing but the G-code text.
 */

export interface CarvedBlock {
  /** Height of the wood at a point, mm. 0 is the top of the stock. */
  at(x: number, y: number): number;
  /** Centres of every cell, for walking the whole block. */
  cells(): Generator<{ x: number; y: number; z: number }>;
}

export interface CarveOptions {
  width: number;
  height: number;
  /** Size of one cell of the block, mm. */
  cell: number;
  /** Radius of the ball-nose that runs the whole program, mm. */
  ballRadius: number;
}

/** Cut `program` (one ball-nose, Z0 on the stock top, X0 Y0 at its corner) into a block. */
export function carveBall(program: string, o: CarveOptions): CarvedBlock {
  const { cell, ballRadius: R } = o;
  const nx = Math.round(o.width / cell);
  const ny = Math.round(o.height / cell);
  const wood = new Float64Array(nx * ny);
  const stamp = (px: number, py: number, pz: number): void => {
    const c0 = Math.max(0, Math.ceil((px - R) / cell - 0.5));
    const c1 = Math.min(nx - 1, Math.floor((px + R) / cell - 0.5));
    const r0 = Math.max(0, Math.ceil((py - R) / cell - 0.5));
    const r1 = Math.min(ny - 1, Math.floor((py + R) / cell - 0.5));
    for (let r = r0; r <= r1; r++) {
      const dy2 = ((r + 0.5) * cell - py) ** 2;
      for (let c = c0; c <= c1; c++) {
        const d2 = ((c + 0.5) * cell - px) ** 2 + dy2;
        if (d2 > R * R) continue;
        const z = pz + R - Math.sqrt(R * R - d2);
        if (z < wood[r * nx + c]) wood[r * nx + c] = z;
      }
    }
  };

  let x = 0;
  let y = 0;
  let z = 99;
  for (const line of program.split("\n")) {
    if (!/^G[01] /.test(line)) continue;
    const word = (k: string, was: number): number => {
      const m = line.match(new RegExp(`${k}(-?[\\d.]+)`));
      return m ? Number(m[1]) : was;
    };
    const [tx, ty, tz] = [word("X", x), word("Y", y), word("Z", z)];
    if (line.startsWith("G1")) {
      const steps = Math.max(1, Math.ceil(Math.hypot(tx - x, ty - y) / 0.15));
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        stamp(x + (tx - x) * t, y + (ty - y) * t, z + (tz - z) * t);
      }
    }
    [x, y, z] = [tx, ty, tz];
  }

  const idx = (v: number, n: number): number => Math.min(n - 1, Math.max(0, Math.floor(v / cell)));
  return {
    at: (px, py) => wood[idx(py, ny) * nx + idx(px, nx)],
    *cells() {
      for (let r = 0; r < ny; r++)
        for (let c = 0; c < nx; c++)
          yield { x: (c + 0.5) * cell, y: (r + 0.5) * cell, z: wood[r * nx + c] };
    },
  };
}
