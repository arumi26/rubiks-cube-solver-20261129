// Rubik's Cube solver: Herbert Kociemba's two-phase algorithm, implemented from
// scratch for the make.fun rubiks-cube-solver-01 competition.
//
// Design:
//  * Cubie model (cp/co/ep/eo) with the standard 18 face turns (half-turn metric).
//  * Phase 1 coordinates: corner twist (3^7), edge flip (2^11), UD-slice edge
//    positions (C(12,4)); pruning tables are the three pair tables, built by BFS
//    at startup. Phase 1 search is IDA* collecting phase-1 solutions of exact
//    depth, round-robin over the first move for diversity, deduplicated by the
//    phase-2 coordinates they land in.
//  * Phase 2 coordinates: corner permutation (8!), U/D edge permutation (8!),
//    UD-slice permutation (4!); pruning tables are the two pair tables with the
//    slice, built by BFS. Phase 2 search is iterative-deepening IDA* over the
//    10 phase-2 moves, and candidates are tried in order of increasing
//    (phase-1 length + phase-2 lower bound), keeping the shortest total found.
//  * Determinism: every cutoff is a node count, never the wall clock. The same
//    input always produces the same output bytes. No network, no clock reads.
//
// Run: node main.ts, reading $MAKEFUN_INPUT_DIR/<id>/cube.txt and writing
// $MAKEFUN_OUTPUT_DIR/<id>/solution.txt for every instance id found.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cube model
// ---------------------------------------------------------------------------

export const FACES = 'URFDLB';
// Corner positions: 0 URF, 1 UFL, 2 ULB, 3 UBR, 4 DFR, 5 DLF, 6 DBL, 7 DRB.
// Edge positions:   0 UR, 1 UF, 2 UL, 3 UB, 4 DR, 5 DF, 6 DL, 7 DB,
//                   8 FR, 9 FL, 10 BL, 11 BR.
// A quarter turn of face f sends the cubie at QCP[f][to] to position `to` and
// adds QCO[f][to] (mod 3, corners) / QEO[f][to] (mod 2, edges) to its twist.
const QCP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const QCO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const QEP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const QEO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face: U<->D, R<->L, F<->B

// The 18 moves, m = face*3 + power (0 = quarter, 1 = half, 2 = counter-quarter),
// as composed permutation tables: applying move m to a state (cp,co,ep,eo) gives
// cp'[i] = cp[MCP[m][i]], co'[i] = (co[MCP[m][i]] + MCO[m][i]) % 3, and so on.
const MCP: number[][] = [];
const MCO: number[][] = [];
const MEP: number[][] = [];
const MEO: number[][] = [];
for (let f = 0; f < 6; f++) {
  let cp = QCP[f].slice();
  let co = QCO[f].slice();
  let ep = QEP[f].slice();
  let eo = QEO[f].slice();
  for (let p = 0; p < 3; p++) {
    MCP[f * 3 + p] = cp.slice();
    MCO[f * 3 + p] = co.slice();
    MEP[f * 3 + p] = ep.slice();
    MEO[f * 3 + p] = eo.slice();
    const ncp = new Array<number>(8);
    const nco = new Array<number>(8);
    const nep = new Array<number>(12);
    const neo = new Array<number>(12);
    for (let i = 0; i < 8; i++) {
      ncp[i] = cp[QCP[f][i]];
      nco[i] = (co[QCP[f][i]] + QCO[f][i]) % 3;
    }
    for (let i = 0; i < 12; i++) {
      nep[i] = ep[QEP[f][i]];
      neo[i] = (eo[QEP[f][i]] + QEO[f][i]) % 2;
    }
    cp = ncp;
    co = nco;
    ep = nep;
    eo = neo;
  }
}

const TMP = new Array<number>(40);
export function applyMove(
  cp: number[], co: number[], ep: number[], eo: number[], m: number,
): void {
  for (let i = 0; i < 8; i++) {
    TMP[i] = cp[i];
    TMP[8 + i] = co[i];
  }
  for (let i = 0; i < 12; i++) {
    TMP[16 + i] = ep[i];
    TMP[28 + i] = eo[i];
  }
  const a = MCP[m];
  const b = MCO[m];
  const c = MEP[m];
  const d = MEO[m];
  for (let i = 0; i < 8; i++) {
    cp[i] = TMP[a[i]];
    co[i] = (TMP[8 + a[i]] + b[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = TMP[16 + c[i]];
    eo[i] = (TMP[28 + c[i]] + d[i]) % 2;
  }
}

export function moveName(m: number): string {
  return FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
}

// Facelet indices of each corner / edge position in Kociemba's 54-letter order
// (faces U,R,F,D,L,B, nine facelets each, row by row).
const CORNER_FACELET: number[][] = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET: number[][] = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

export type CubeState = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

export function solvedState(): CubeState {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

export function cloneState(s: CubeState): CubeState {
  return { cp: s.cp.slice(), co: s.co.slice(), ep: s.ep.slice(), eo: s.eo.slice() };
}

export function isSolved(s: CubeState): boolean {
  for (let i = 0; i < 8; i++) if (s.cp[i] !== i || s.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (s.ep[i] !== i || s.eo[i] !== 0) return false;
  return true;
}

/** Parse a 54-letter facelet string into cubie form, or null if invalid. */
export function fromFacelets(s: string): CubeState | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedState();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

/** The facelet string of a cubie state (inverse of fromFacelets). */
export function toFacelets(s: CubeState): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[CORNER_FACELET[i][(n + s.co[i]) % 3]] = CORNER_COLOR[s.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[EDGE_FACELET[i][(n + s.eo[i]) % 2]] = EDGE_COLOR[s.ep[i]][n];
    }
  }
  return out.join('');
}

// ---------------------------------------------------------------------------
// Coordinates
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CNK[n] = new Array<number>(5);
  for (let k = 0; k <= 4; k++) {
    if (k === 0) CNK[n][k] = 1;
    else if (k > n) CNK[n][k] = 0;
    else CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
  }
}

export function twistOf(co: number[]): number {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
export function decodeTwist(t: number, co: number[]): void {
  let s = 0;
  for (let i = 0; i < 7; i++) {
    co[i] = t % 3;
    s += co[i];
    t = (t / 3) | 0;
  }
  co[7] = (3 - (s % 3)) % 3;
}
export function flipOf(eo: number[]): number {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}
export function decodeFlip(f: number, eo: number[]): void {
  let s = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = f & 1;
    s += eo[i];
    f >>= 1;
  }
  eo[11] = s % 2;
}
/** Rank of the positions of the four UD-slice edges (cubies 8..11) among the 12
 * slots, counted so the solved cube (slice edges in slots 8..11) is 0. */
export function sliceOf(ep: number[]): number {
  let idx = 0;
  let k = 0;
  for (let pos = 0; pos < 12; pos++) {
    if (ep[pos] >= 8) {
      idx += CNK[pos][k + 1];
      k++;
    }
  }
  return 494 - idx;
}
export function decodeSlice(sl: number, pos: number[]): void {
  let rem = 494 - sl;
  for (let k = 3; k >= 0; k--) {
    let p = k;
    while (CNK[p + 1][k + 1] <= rem) p++;
    pos[k] = p;
    rem -= CNK[p][k + 1];
  }
}
/** Lehmer code of a permutation of 0..n-1. */
export function permOf(a: number[], n: number): number {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) c++;
    idx = idx * (n - i) + c;
  }
  return idx;
}
export function decodePerm(idx: number, n: number, a: number[]): void {
  const avail = new Array<number>(n);
  for (let i = 0; i < n; i++) avail[i] = i;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const c = (idx / f) | 0;
    idx -= c * f;
    a[i] = avail[c];
    for (let j = c; j < n - 1 - i; j++) avail[j] = avail[j + 1];
  }
}
export function cornerPermOf(cp: number[]): number {
  return permOf(cp, 8);
}
export function edgePermOf(ep: number[]): number {
  return permOf(ep.slice(0, 8), 8);
}
export function slicePermOf(ep: number[]): number {
  return permOf([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8], 4);
}

// ---------------------------------------------------------------------------
// Move tables and pruning tables (built once at startup)
// ---------------------------------------------------------------------------

const TW = new Int16Array(2187 * 18);
const FL = new Int16Array(2048 * 18);
const SL = new Int16Array(495 * 18);
const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U U2 U' D D2 D' R2 L2 F2 B2
const CM2 = new Int32Array(40320 * 10);
const EM2 = new Int32Array(40320 * 10);
const SM2 = new Int16Array(24 * 10);

let TF: Int8Array; // twist+flip pruning, [tw*2048+fl]
let TS: Int8Array; // twist+slice pruning, [tw*495+sl]
let FS: Int8Array; // flip+slice pruning,  [fl*495+sl]
let CS: Int8Array; // cornerPerm+slicePerm pruning, [cp*24+sp]
let ES: Int8Array; // edgePerm+slicePerm pruning,   [ep*24+sp]

function buildMoveTables(): void {
  const cp = [0, 1, 2, 3, 4, 5, 6, 7];
  const co = [0, 0, 0, 0, 0, 0, 0, 0];
  const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const baseCo = [0, 0, 0, 0, 0, 0, 0, 0];
  const baseEo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const baseEp = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const baseCp = [0, 1, 2, 3, 4, 5, 6, 7];
  const pos = [0, 0, 0, 0];
  const tmp = [0, 0, 0, 0, 0, 0, 0, 0];

  for (let t = 0; t < 2187; t++) {
    decodeTwist(t, baseCo);
    for (let m = 0; m < 18; m++) {
      for (let i = 0; i < 8; i++) {
        cp[i] = i;
        co[i] = baseCo[i];
      }
      for (let i = 0; i < 12; i++) {
        ep[i] = i;
        eo[i] = 0;
      }
      applyMove(cp, co, ep, eo, m);
      TW[t * 18 + m] = twistOf(co);
    }
  }
  for (let f = 0; f < 2048; f++) {
    decodeFlip(f, baseEo);
    for (let m = 0; m < 18; m++) {
      for (let i = 0; i < 8; i++) {
        cp[i] = i;
        co[i] = 0;
      }
      for (let i = 0; i < 12; i++) {
        ep[i] = i;
        eo[i] = baseEo[i];
      }
      applyMove(cp, co, ep, eo, m);
      FL[f * 18 + m] = flipOf(eo);
    }
  }
  for (let s = 0; s < 495; s++) {
    decodeSlice(s, pos);
    // slice cubies 8..11 at `pos` (in order), the rest 0..7 in the free slots.
    let next = 0;
    let k = 0;
    for (let p = 0; p < 12; p++) {
      if (k < 4 && pos[k] === p) {
        baseEp[p] = 8 + k;
        k++;
      } else {
        baseEp[p] = next++;
      }
    }
    for (let m = 0; m < 18; m++) {
      for (let i = 0; i < 8; i++) {
        cp[i] = i;
        co[i] = 0;
      }
      for (let i = 0; i < 12; i++) {
        ep[i] = baseEp[i];
        eo[i] = 0;
      }
      applyMove(cp, co, ep, eo, m);
      SL[s * 18 + m] = sliceOf(ep);
    }
  }
  // Phase-2 move tables (10 moves only).
  for (let c = 0; c < 40320; c++) {
    decodePerm(c, 8, baseCp);
    for (let i = 0; i < 10; i++) {
      const m = P2MOVES[i];
      for (let j = 0; j < 8; j++) {
        cp[j] = baseCp[j];
        co[j] = 0;
      }
      for (let j = 0; j < 12; j++) {
        ep[j] = j;
        eo[j] = 0;
      }
      applyMove(cp, co, ep, eo, m);
      CM2[c * 10 + i] = cornerPermOf(cp);
    }
  }
  for (let e = 0; e < 40320; e++) {
    decodePerm(e, 8, tmp);
    for (let j = 0; j < 8; j++) baseEp[j] = tmp[j];
    for (let j = 8; j < 12; j++) baseEp[j] = j;
    for (let i = 0; i < 10; i++) {
      const m = P2MOVES[i];
      for (let j = 0; j < 8; j++) {
        cp[j] = j;
        co[j] = 0;
      }
      for (let j = 0; j < 12; j++) {
        ep[j] = baseEp[j];
        eo[j] = 0;
      }
      applyMove(cp, co, ep, eo, m);
      EM2[e * 10 + i] = edgePermOf(ep);
    }
  }
  for (let s = 0; s < 24; s++) {
    decodePerm(s, 4, tmp);
    for (let j = 0; j < 4; j++) baseEp[8 + j] = tmp[j] + 8;
    for (let j = 0; j < 8; j++) baseEp[j] = j;
    for (let i = 0; i < 10; i++) {
      const m = P2MOVES[i];
      for (let j = 0; j < 8; j++) {
        cp[j] = j;
        co[j] = 0;
      }
      for (let j = 0; j < 12; j++) {
        ep[j] = baseEp[j];
        eo[j] = 0;
      }
      applyMove(cp, co, ep, eo, m);
      SM2[s * 10 + i] = slicePermOf(ep);
    }
  }
}

/** BFS depths over a pair of coordinates under the given move tables. */
function bfsPair(
  sizeA: number, sizeB: number,
  moveA: Int16Array | Int32Array, moveB: Int16Array | Int32Array, nMoves: number,
): Int8Array {
  const n = sizeA * sizeB;
  const depth = new Int8Array(n).fill(-1);
  const queue = new Int32Array(n);
  depth[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const s = queue[head++];
    const a = (s / sizeB) | 0;
    const b = s - a * sizeB;
    const d = depth[s] + 1;
    const ba = a * nMoves;
    const bb = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = moveA[ba + m] * sizeB + moveB[bb + m];
      if (depth[ns] < 0) {
        depth[ns] = d;
        queue[tail++] = ns;
      }
    }
  }
  return depth;
}

function buildPruningTables(): void {
  TF = bfsPair(2187, 2048, TW, FL, 18);
  TS = bfsPair(2187, 495, TW, SL, 18);
  FS = bfsPair(2048, 495, FL, SL, 18);
  CS = bfsPair(40320, 24, CM2, SM2, 10);
  ES = bfsPair(40320, 24, EM2, SM2, 10);
}

export function buildTables(): void {
  buildMoveTables();
  buildPruningTables();
}

// ---------------------------------------------------------------------------
// Search budgets (node counts only: deterministic by construction)
// ---------------------------------------------------------------------------

type RunBudget = {
  /** Nodes left for the whole run across all cubes. */
  total: number;
};

const TOTAL_NODE_BUDGET = 800_000_000; // whole run, all 10 cubes
const P1_FRACTION = 0.7; // share of a cube's allocation spent collecting phase 1
const P1_PER_RUN_NODES = 2_000_000; // node cap per (depth, first-move) collection run
const P1_PER_RUN_SOLUTIONS = 1600; // solution cap per (depth, first-move) run
const P2_PER_LEVEL_NODES = 1_000_000; // node cap per phase-2 depth level, per candidate
const P2_EMERGENCY_PER_LEVEL_NODES = 400_000;

type Cand = {
  d1: number;
  moves: number[];
  cp: number;
  ep: number;
  sp: number;
  lb2: number;
};

function phase1Heuristic(tw: number, fl: number, sl: number): number {
  const a = TF[tw * 2048 + fl];
  const b = TS[tw * 495 + sl];
  const c = FS[fl * 495 + sl];
  return a > b ? (a > c ? a : c) : b > c ? b : c;
}
function phase2Heuristic(cp: number, ep: number, sp: number): number {
  const a = CS[cp * 24 + sp];
  const b = ES[ep * 24 + sp];
  return a > b ? a : b;
}

/**
 * Collect phase-1 solutions: IDA* over (twist, flip, slice) to exact depth,
 * round-robin over the first move for diversity, deduplicated by the phase-2
 * coordinates the solution lands in. Returns candidates sorted by
 * (d1 + phase-2 lower bound), then d1, then discovery order.
 */
export function collectPhase1(
  tw0: number, fl0: number, sl0: number, cube: CubeState, budget: RunBudget, cubeShare: number,
): Cand[] {
  const cands: Cand[] = [];
  const seen = new Set<string>();
  const lb1 = phase1Heuristic(tw0, fl0, sl0);
  if (lb1 === 0 && tw0 === 0 && fl0 === 0 && sl0 === 0) {
    cands.push({
      d1: 0,
      moves: [],
      cp: cornerPermOf(cube.cp),
      ep: edgePermOf(cube.ep),
      sp: slicePermOf(cube.ep),
      lb2: phase2Heuristic(cornerPermOf(cube.cp), edgePermOf(cube.ep), slicePermOf(cube.ep)),
    });
    return cands;
  }
  const path = new Int8Array(13);
  const nodeLimit = Math.min(budget.total, Math.floor(cubeShare * P1_FRACTION));
  let nodes = 0;
  let stopped = false;

  const record = (depth: number): void => {
    const moves = new Array<number>(depth);
    for (let i = 0; i < depth; i++) moves[i] = path[i];
    const st = cloneState(cube);
    for (const m of moves) applyMove(st.cp, st.co, st.ep, st.eo, m);
    const cp = cornerPermOf(st.cp);
    const ep = edgePermOf(st.ep);
    const sp = slicePermOf(st.ep);
    const key = cp + ',' + ep + ',' + sp;
    if (seen.has(key)) return;
    seen.add(key);
    cands.push({ d1: depth, moves, cp, ep, sp, lb2: phase2Heuristic(cp, ep, sp) });
  };

  // Depth-first search to an exact depth; `found` counts solutions this run.
  const dfs = (
    tw: number, fl: number, sl: number, depth: number, maxDepth: number,
    prevFace: number, prevPrevFace: number, run: { found: number; nodes: number },
  ): void => {
    if (stopped || run.found >= P1_PER_RUN_SOLUTIONS) return;
    if (++nodes > nodeLimit || ++run.nodes > P1_PER_RUN_NODES) {
      stopped = nodes > nodeLimit;
      return;
    }
    const h = phase1Heuristic(tw, fl, sl);
    if (h > maxDepth - depth) return;
    if (depth === maxDepth) {
      if (tw === 0 && fl === 0 && sl === 0) {
        record(depth);
        run.found++;
      }
      return;
    }
    if (tw === 0 && fl === 0 && sl === 0) return; // solved early: a shallower level owns it
    for (let m = 0; m < 18; m++) {
      const f = (m / 3) | 0;
      if (f === prevFace) continue;
      if (f === prevPrevFace && OPP[f] === prevFace) continue;
      path[depth] = m;
      dfs(TW[tw * 18 + m], FL[fl * 18 + m], SL[sl * 18 + m], depth + 1, maxDepth, f, prevFace, run);
      if (stopped || run.found >= P1_PER_RUN_SOLUTIONS) return;
    }
  };

  for (let d1 = lb1; d1 <= 12; d1++) {
    for (let fm = 0; fm < 18; fm++) {
      if (stopped) break;
      const run = { found: 0, nodes: 0 };
      path[0] = fm;
      dfs(TW[tw0 * 18 + fm], FL[fl0 * 18 + fm], SL[sl0 * 18 + fm], 1, d1, (fm / 3) | 0, -1, run);
    }
    if (stopped) break;
  }
  budget.total -= nodes;
  cands.sort((a, b) => a.d1 + a.lb2 - (b.d1 + b.lb2) || a.d1 - b.d1);
  return cands;
}

/**
 * Phase-2 search: iterative-deepening IDA* over the 10 phase-2 moves from the
 * given phase-2 coordinates, depths minDepth..maxDepth. Returns the shortest
 * phase-2 move list found, or null. `exhausted` is true when a depth level ran
 * out of its node budget before its tree was fully explored.
 */
export function searchPhase2(
  cp0: number, ep0: number, sp0: number, minDepth: number, maxDepth: number,
  budget: RunBudget, perLevelNodes: number,
): { moves: number[] | null; exhausted: boolean } {
  const path = new Int8Array(28);
  let exhausted = false;
  const dfs = (
    cp: number, ep: number, sp: number, depth: number, target: number,
    prevFace: number, prevPrevFace: number, nodes: { n: number },
  ): boolean => {
    if (exhausted) return false;
    if (++nodes.n > perLevelNodes || budget.total <= 0) {
      exhausted = true;
      return false;
    }
    const h = phase2Heuristic(cp, ep, sp);
    if (h > target - depth) return false;
    if (depth === target) return cp === 0 && ep === 0 && sp === 0;
    if (cp === 0 && ep === 0 && sp === 0) return false;
    for (let i = 0; i < 10; i++) {
      const m = P2MOVES[i];
      const f = (m / 3) | 0;
      if (f === prevFace) continue;
      if (f === prevPrevFace && OPP[f] === prevFace) continue;
      path[depth] = m;
      if (dfs(CM2[cp * 10 + i], EM2[ep * 10 + i], SM2[sp * 10 + i], depth + 1, target, f, prevFace, nodes)) return true;
      if (exhausted) return false;
    }
    return false;
  };
  for (let target = Math.max(0, minDepth); target <= maxDepth; target++) {
    const nodes = { n: 0 };
    exhausted = false;
    if (dfs(cp0, ep0, sp0, 0, target, -1, -1, nodes)) {
      budget.total -= nodes.n;
      const moves = new Array<number>(target);
      for (let i = 0; i < target; i++) moves[i] = path[i];
      return { moves, exhausted: false };
    }
    budget.total -= nodes.n;
    if (budget.total <= 0) break;
  }
  return { moves: null, exhausted };
}

/** Merge adjacent same-face moves (only possible across the phase-1/phase-2
 * boundary, since each phase's search already avoids them). Shortens the
 * answer without changing the cube it produces. */
export function simplifyMoves(moves: number[]): number[] {
  const out: number[] = [];
  for (const m of moves) {
    const f = (m / 3) | 0;
    const p = m % 3;
    const top = out.length > 0 ? out[out.length - 1] : -1;
    if (top >= 0 && ((top / 3) | 0) === f) {
      const sum = ((top % 3) + 1 + p + 1) % 4; // quarter turns, mod 4
      out.pop();
      if (sum !== 0) out.push(f * 3 + (sum - 1));
    } else {
      out.push(m);
    }
  }
  return out;
}

/** Solve one cube. Returns the move list (empty when already solved). */
export function solveCube(facelets: string, budget: RunBudget, cubesLeft: number): number[] {
  const cube = fromFacelets(facelets.trim());
  if (cube === null) return [];
  if (isSolved(cube)) return [];
  const cubeShare = Math.max(1, Math.floor(budget.total / cubesLeft));
  const tw0 = twistOf(cube.co);
  const fl0 = flipOf(cube.eo);
  const sl0 = sliceOf(cube.ep);
  const cands = collectPhase1(tw0, fl0, sl0, cube, budget, cubeShare);

  // Try candidates in order of increasing (d1 + phase-2 lower bound), keeping
  // the shortest total found; stop once no later candidate can improve it.
  let best: number[] | null = null;
  let bestTotal = 27;
  for (const c of cands) {
    if (c.d1 + c.lb2 >= bestTotal) break;
    const maxD2 = Math.min(22 - c.d1, bestTotal - 1 - c.d1);
    if (maxD2 < c.lb2) continue;
    const res = searchPhase2(c.cp, c.ep, c.sp, c.lb2, maxD2, budget, P2_PER_LEVEL_NODES);
    if (res.moves !== null) {
      best = c.moves.concat(res.moves);
      bestTotal = best.length;
      if (bestTotal <= 17) break; // near-optimal; save the budget for later cubes
    }
    if (budget.total <= 0) break;
  }
  if (best !== null) return simplifyMoves(best);

  // Emergency fallback: generous budgets, allow up to 26 moves total.
  for (const c of cands) {
    if (budget.total <= 0) break;
    const res = searchPhase2(c.cp, c.ep, c.sp, c.lb2, 26 - c.d1, budget, P2_EMERGENCY_PER_LEVEL_NODES);
    if (res.moves !== null) return simplifyMoves(c.moves.concat(res.moves));
  }
  // Last resort (should not happen for a valid cube): a plain first-solution
  // search with a large budget, phase 1 up to depth 13, phase 2 up to 26.
  const extra = collectPhase1(tw0, fl0, sl0, cube, budget, Math.max(cubeShare, 500_000));
  for (const c of extra) {
    if (budget.total <= 0) break;
    const res = searchPhase2(c.cp, c.ep, c.sp, c.lb2, 26 - c.d1, budget, P2_EMERGENCY_PER_LEVEL_NODES);
    if (res.moves !== null) return simplifyMoves(c.moves.concat(res.moves));
  }
  return [];
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------

function main(): void {
  buildTables();
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(inputDir).sort().filter((id) => {
    try {
      return readFileSync(join(inputDir, id, 'cube.txt'), 'utf8') !== undefined;
    } catch {
      return false;
    }
  });
  const budget: RunBudget = { total: TOTAL_NODE_BUDGET };
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const facelets = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8');
    const moves = solveCube(facelets, budget, ids.length - i);
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}

const isMain = process.argv[1] !== undefined && /main\.ts$/.test(process.argv[1]);
if (isMain) main();
