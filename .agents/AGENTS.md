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

