# Sea Otter "Momo" — Tripo generation notes

- Source: Tripo text-to-3D, task `bf511ef4-4476-45ff-852a-fd1acafa3f8c`
  (v3.1-20260211, texture detailed, face-limit 18000, ~30 credits).
- Pipeline: `normalize-glb --height 0.5 --yaw -87` (find-eyes detected +X
  facing) → `find-eyes` → `bake-reachability` → validate → manifest.
- Validator: PASS (17,282 tris, 62% coverage, 0.00% overlap).
- Eyes: find-eyes returned 22 dark clusters (eyes + nose + ears + paws). The
  auto-pick grabbed the NOSE (#0, largest, central). Correct eyes are the
  #2/#3 pair (79% height, forward-facing, well-separated); symmetrized and
  scaled up by hand, verified in-game. LESSON: on feature-dense faces, always
  use find-eyes' full candidate list + in-game check, never the auto-pick.
- 6,030/17,282 tris unreachable (dense sitting body: paw gaps, under-chin,
  belly/underside) — reachability bake keeps the level completable.
- Release: slideSplash (rolls off the table into the water).
