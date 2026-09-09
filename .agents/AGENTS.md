- **STRICT VERSION CONTROL RULE**: NEVER, under any circumstances, execute `git commit` or `git push` unless the user explicitly tells you to do so in their most recent request. Attempting to fix a past commit or auto-pushing work is strictly prohibited without first asking for and receiving a clear "okay". **CRITICAL ADDITION**: Do NOT assume that user approval to write or modify code is also approval to commit it. Approval to write code is NOT approval to commit code. You must stop and wait for a dedicated "commit and push" command.

## Deferred work — do not start

- **Direct-mesh STL carving (Track B) is DEFERRED — do not implement.** Persist the
  STL mesh (`Mesh3DEntity` / `meshes[]`), and build `dropZ` / `sliceAtZ` /
  `mesh-rough` / `mesh-finish` ops only if arbitrary-3D STL carving becomes a real
  product need. The heightfield relief path (`stlHeightfield` → raster → relief
  ops) remains the only STL path. Rationale (decided 2026-08-29): the browser can
  run it (Kiri:Moto precedent), but it forks the codebase's grid/2D architecture
  into a second triangle-soup geometry world, and current use cases (reliefs,
  signs, medallions) don't need it. The full plan for this is in
  [docs/stl-relief-milling-plan.md](../docs/stl-relief-milling-plan.md).

  **The stronger form of the argument, added 2026-08-29 after measuring:** on a
  3-axis machine the set of surfaces the tool can produce IS the set of
  single-valued height fields, because the tool only ever descends in Z. So a
  mesh adds fidelity to geometry the machine cannot cut. It is not a lossy
  approximation of the hardware's capability — it is an exact model of it. That
  holds with infinite memory, which the performance argument above does not.

  **And the tripwire is weaker than it looked.** The obvious one was "prismatic
  parts, where vertical walls come out as a cell-resolution staircase". Measured:
  they don't. `steep.ts` contours anything above 45°, so a 20 mm wall is machined
  by 43 constant-Z rings, and a flat end mill (admitted by the steep pass since
  #175) cuts the corner square. What mesh would still buy is wall POSITION below
  the grid cell — 0.05 mm at High detail — and undercuts, which no 3-axis machine
  can cut anyway. Reverse this decision only on evidence that 0.05 mm of wall
  placement is costing someone a part.

## Format publishing

- The `.rcam` format is open-sourced by mirror-publish: this repo is the single
  source of truth, and CI auto-publishes `public/schema/`,
  `docs/rcam-format-v3.md`, `examples/`, and `public/llms.txt` to the public
  `jennib/rcamhub-rcam-format` mirror after CI passes.
- Edit the source-of-truth files here — never `format-mirror/` (the mirror's own
  files) and never the mirror repo directly. See CLAUDE.md for details.

