# Rubik's Cube solver — make.fun rubiks-cube-solver-01-run-20261129

A from-scratch implementation of Herbert Kociemba's two-phase algorithm,
written for this competition. No solver code was copied from any public
implementation or from the kit's baseline; the cube model (cubie
permutations, facelet order) follows the competition's own subject
definition, which the checker also uses.

## How it works

- **Cube model**: cubie representation (`cp/co/ep/eo`) with the 18 face
  turns in the half-turn metric, derived from the standard cube.
- **Phase 1** coordinates: corner twist (3^7), edge flip (2^11), UD-slice
  edge positions (C(12,4)). Pruning tables are the three pair tables,
  built by BFS at startup (~1.5 s).
- **Phase 2** coordinates: corner permutation (8!), U/D edge permutation
  (8!), UD-slice permutation (4!). Pruning tables are the two pair tables
  with the slice, built by BFS at startup.
- **Search**: phase-1 IDA* collects many solutions (up to 1600 per
  depth/first-move run, round-robin over the first move), deduplicated by
  the phase-2 coordinates they land in. Candidates are tried in order of
  increasing (phase-1 length + phase-2 lower bound); each gets an
  iterative-deepening phase-2 IDA* over the 10 phase-2 moves, keeping the
  shortest total found. A final pass merges adjacent same-face moves
  across the phase boundary.
- **Determinism**: every cutoff is a node count, never the wall clock. The
  same input always produces byte-identical output (verified by the kit's
  grade-local, which runs the entry twice).

## Run

    node main.ts

Reads `$MAKEFUN_INPUT_DIR/<id>/cube.txt`, writes
`$MAKEFUN_OUTPUT_DIR/<id>/solution.txt` for every instance id found.
Node 22+ (type stripping), no dependencies, no network, no clock reads.

## Results (practice set, kit grade-local)

- Score **662,198** (house baseline: 564,967), move lengths
  16/20/20/21/19/20/20/19/20/20, all 10 instances answered.
- Two fresh self-generated sets scored 658,232 and 704,904, so the
  solver generalises rather than overfitting the practice cubes.
- Runtime ~10–12 s per run on this machine (limit 60 s for 10 cubes).
