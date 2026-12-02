// Nonogram solver, written from scratch for this competition.
// Strategy: exact line solving by forward/backward DP over block placements,
// iterated to a fixed point, then incremental probing (try each unknown cell
// both ways; a contradiction forces the other value) restricted to lines
// that changed since they were last probed, then depth-first search with
// probing at every node. No clock, no randomness, no network: the same
// input always produces the same output bytes. Work is budgeted by counting
// line solves, never by wall time.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = -1;
const EMPTY = 0;
const FILLED = 1;

// Deterministic safety valve on total work (line solves). Far above what
// the practice set needs; it only guarantees termination on a hostile set.
const MAX_WORK = 20000000;
let work = 0;
let cacheHits = 0;
let cacheMisses = 0;
// Total lineSolve invocations (cache hits included: they cost time too).
// The per-puzzle cap is set in solvePuzzle; exceeding it ends the search
// for that puzzle (fallback output) so the run never overruns the wall.
let calls = 0;
let callCap = 10000000;
// Global cap over the whole run (all 10 puzzles): bounds the total time
// even if every puzzle hits its own cap. Never reset.
let totalCalls = 0;
const GLOBAL_CALL_CAP = 1600000;
// Lookahead data from the current node's probing: the unknown cell whose
// trials forced the most cells (the most constraining branch), and how
// many cells each of its two trials forced.
let branchCell = -1;
let branchScore = -1;
let branchForceF = 0;
let branchForceE = 0;
const lineCache = new Map<string, Int8Array | null>();
let budgetExceeded = false;

interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
}

// Scratch buffers for lineSolve (single-threaded, never re-entered).
const SN = 96;
const SM = 48;
const sF = new Uint8Array(SM * SN);
const sB = new Uint8Array(SM * SN);
const sPrefF = new Int32Array(SN);
const sPrefE = new Int32Array(SN);
const sForced = new Int8Array(SN);
const sCanFill = new Uint8Array(SN);
const sCanEmpty = new Uint8Array(SN);

// Scratch buffers for propagation (never re-entered).
const propBuf = new Int8Array(SN);
const propQueue: number[] = [];
const propRD = new Uint8Array(SN);
const propCD = new Uint8Array(SN);
// Lines whose cells still need probing (a cell in them was forced since
// they were last swept). Cleared per puzzle in solvePuzzle.
const pdR = new Uint8Array(SN);
const pdC = new Uint8Array(SN);

// ---------------------------------------------------------------------------
// Line solver.
// cells: first n entries hold UNKNOWN/EMPTY/FILLED. clue: block lengths.
// Returns the forced values (UNKNOWN where not forced), or null when no
// placement is consistent with the known cells. The returned array is a
// scratch buffer: read it before the next lineSolve call.
// ---------------------------------------------------------------------------
function lineSolve(cells: Int8Array, n: number, clue: number[], cacheKey?: string): Int8Array | null {
  calls++;
  if (calls > callCap || ++totalCalls > GLOBAL_CALL_CAP) budgetExceeded = true;
  if (cacheKey !== undefined) {
    const hit = lineCache.get(cacheKey);
    if (hit !== undefined) { cacheHits++; return hit; }
    cacheMisses++;
  }
  if (++work > MAX_WORK) budgetExceeded = true;
  const m = clue.length;
  const W = n + 1; // stride of the DP tables

  const prefF = sPrefF;
  const prefE = sPrefE;
  prefF[0] = 0;
  prefE[0] = 0;
  for (let i = 0; i < n; i++) {
    prefF[i + 1] = prefF[i] + (cells[i] === FILLED ? 1 : 0);
    prefE[i + 1] = prefE[i] + (cells[i] === EMPTY ? 1 : 0);
  }
  const F = sF;
  const B = sB;

  // F[j * W + i]: first j blocks fit inside the first i cells.
  for (let i = 0; i <= n; i++) F[i] = prefF[i] === 0 ? 1 : 0;
  for (let j = 1; j <= m; j++) {
    const len = clue[j - 1]!;
    const base = j * W;
    F[base] = 0; // No block fits in zero cells; also clears the scratch cell.
    for (let i = 1; i <= n; i++) {
      let ok = 0;
      if (cells[i - 1] !== FILLED && F[base + i - 1]) ok = 1;
      else if (i >= len && prefE[i] - prefE[i - len] === 0) {
        const s = i - len;
        if (s === 0) {
          if (j === 1) ok = 1;
        } else if (cells[s - 1] !== FILLED && F[(j - 1) * W + s - 1]) {
          ok = 1;
        }
      }
      F[base + i] = ok;
    }
  }

  // B[j * W + i]: blocks j..m-1 fit inside cells [i, n).
  const bBase = m * W;
  for (let i = 0; i <= n; i++) B[bBase + i] = prefF[n] - prefF[i] === 0 ? 1 : 0;
  for (let j = m - 1; j >= 0; j--) {
    const len = clue[j]!;
    const base = j * W;
    B[base + n] = 0;
    for (let i = n - 1; i >= 0; i--) {
      let ok = 0;
      if (cells[i] !== FILLED && B[base + i + 1]) ok = 1;
      else if (i + len <= n && prefE[i + len] - prefE[i] === 0) {
        const e = i + len;
        if (e === n) {
          if (j === m - 1) ok = 1;
        } else if (cells[e] !== FILLED && B[(j + 1) * W + e + 1]) {
          ok = 1;
        }
      }
      B[base + i] = ok;
    }
  }

  if (!F[m * W + n]) {
    if (cacheKey !== undefined && lineCache.size < 300000) lineCache.set(cacheKey, null);
    return null;
  }

  const forced = sForced;
  const canFill = sCanFill;
  const canEmpty = sCanEmpty;
  for (let c = 0; c < n; c++) {
    forced[c] = UNKNOWN;
    canFill[c] = 0;
    canEmpty[c] = 0;
  }

  // A cell can be empty when some split of the blocks leaves it uncovered.
  for (let c = 0; c < n; c++) {
    if (cells[c] === FILLED) continue;
    for (let j = 0; j <= m; j++) {
      if (F[j * W + c] && B[j * W + c + 1]) {
        canEmpty[c] = 1;
        break;
      }
    }
  }

  // A cell can be filled when some block placement covers it.
  for (let j = 0; j < m; j++) {
    const len = clue[j]!;
    for (let s = 0; s + len <= n; s++) {
      if (prefE[s + len] - prefE[s] !== 0) continue;
      if (s === 0) {
        if (j !== 0) continue;
      } else if (cells[s - 1] === FILLED || !F[j * W + s - 1]) {
        continue;
      }
      const e = s + len;
      if (e === n) {
        if (j !== m - 1) continue;
      } else if (cells[e] === FILLED || !B[(j + 1) * W + e + 1]) {
        continue;
      }
      for (let c = s; c < e; c++) canFill[c] = 1;
    }
  }

  for (let c = 0; c < n; c++) {
    if (cells[c] !== UNKNOWN) {
      forced[c] = cells[c];
      continue;
    }
    if (canFill[c] && !canEmpty[c]) forced[c] = FILLED;
    else if (canEmpty[c] && !canFill[c]) forced[c] = EMPTY;
    else if (!canFill[c] && !canEmpty[c]) {
      if (cacheKey !== undefined && lineCache.size < 300000) lineCache.set(cacheKey, null);
      return null;
    }
  }
  if (cacheKey !== undefined && lineCache.size < 300000) lineCache.set(cacheKey, forced.slice(0, n));
  return forced;
}

// ---------------------------------------------------------------------------
// Whole-grid propagation with a dirty-line queue. Every cell set is recorded
// on `trail` so the caller can undo to a mark. When `recordProbe` is set,
// forcing a cell marks its row and column as needing a probe sweep.
// Returns false on contradiction (or when the work budget is exceeded;
// check budgetExceeded to tell them apart).
// ---------------------------------------------------------------------------
function propagate(
  grid: Int8Array,
  p: Puzzle,
  rowDirty: Uint8Array,
  colDirty: Uint8Array,
  trail: number[],
  recordProbe: boolean,
): boolean {
  const { width: W, height: H } = p;
  const queue = propQueue;
  queue.length = 0;
  for (let r = 0; r < H; r++) if (rowDirty[r]) queue.push(r);
  for (let c = 0; c < W; c++) if (colDirty[c]) queue.push(H + c);
  rowDirty.fill(0);
  colDirty.fill(0);

  let head = 0;
  while (head < queue.length) {
    if (budgetExceeded) return false;
    const line = queue[head++]!;
    if (line < H) {
      const r = line;
      const base = r * W;
      for (let c = 0; c < W; c++) propBuf[c] = grid[base + c]!;
      let key = 'r' + r + ':';
      for (let c = 0; c < W; c++) key += propBuf[c]! + 1;
      const forced = lineSolve(propBuf, W, p.rows[r]!, key);
      if (forced === null) return false;
      for (let c = 0; c < W; c++) {
        if (forced[c] !== UNKNOWN && grid[base + c] === UNKNOWN) {
          grid[base + c] = forced[c]!;
          trail.push(base + c);
          if (recordProbe) {
            pdR[r] = 1;
            pdC[c] = 1;
          }
          if (!colDirty[c]) {
            colDirty[c] = 1;
            queue.push(H + c);
          }
        }
      }
    } else {
      const c = line - H;
      for (let r = 0; r < H; r++) propBuf[r] = grid[r * W + c]!;
      let key = 'c' + c + ':';
      for (let r = 0; r < H; r++) key += propBuf[r]! + 1;
      const forced = lineSolve(propBuf, H, p.cols[c]!, key);
      if (forced === null) return false;
      for (let r = 0; r < H; r++) {
        if (forced[r] !== UNKNOWN && grid[r * W + c] === UNKNOWN) {
          grid[r * W + c] = forced[r]!;
          trail.push(r * W + c);
          if (recordProbe) {
            pdR[r] = 1;
            pdC[c] = 1;
          }
          if (!rowDirty[r]) {
            rowDirty[r] = 1;
            queue.push(r);
          }
        }
      }
    }
  }
  return true;
}

function undoTo(grid: Int8Array, trail: number[], mark: number): void {
  for (let k = trail.length - 1; k >= mark; k--) grid[trail[k]!] = UNKNOWN;
  trail.length = mark;
}

// Propagate after setting one cell (r, c); only its row and column are dirty.
function propagateCell(
  grid: Int8Array,
  p: Puzzle,
  r: number,
  c: number,
  trail: number[],
  recordProbe: boolean,
): boolean {
  propRD.fill(0);
  propCD.fill(0);
  propRD[r] = 1;
  propCD[c] = 1;
  if (recordProbe) {
    pdR[r] = 1;
    pdC[c] = 1;
  }
  return propagate(grid, p, propRD, propCD, trail, recordProbe);
}

function countUnknown(grid: Int8Array): number {
  let n = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) n++;
  return n;
}

// ---------------------------------------------------------------------------
// Probing. Only lines flagged in pdR/pdC are swept: for each unknown cell
// in such a line, try both values with propagation; a value that contradicts
// forces the other one. Forcing a cell flags its row and column for a later
// sweep. Sweeps run until no line is flagged. Returns false on contradiction
// (or budget exhaustion).
// ---------------------------------------------------------------------------
function probe(grid: Int8Array, p: Puzzle, trail: number[]): boolean {
  const { width: W, height: H } = p;
  branchCell = -1;
  branchScore = -1;
  branchForceF = 0;
  branchForceE = 0;
  for (;;) {
    if (budgetExceeded) return false;
    let line = -1;
    for (let r = 0; r < H; r++) {
      if (pdR[r]) {
        line = r;
        pdR[r] = 0;
        break;
      }
    }
    if (line < 0) {
      for (let c = 0; c < W; c++) {
        if (pdC[c]) {
          line = H + c;
          pdC[c] = 0;
          break;
        }
      }
    }
    if (line < 0) return true;

    if (line < H) {
      const r = line;
      const base = r * W;
      for (let c = 0; c < W; c++) {
        if (grid[base + c] !== UNKNOWN) continue;
        if (!probeCell(grid, p, base + c, r, c, trail)) return false;
        if (budgetExceeded) return false;
      }
    } else {
      const c = line - H;
      for (let r = 0; r < H; r++) {
        if (grid[r * W + c] !== UNKNOWN) continue;
        if (!probeCell(grid, p, r * W + c, r, c, trail)) return false;
        if (budgetExceeded) return false;
      }
    }
  }
}

// Try one unknown cell both ways. Returns false only on contradiction.
// Records how many cells each trial forced, for the branch choice.
function probeCell(
  grid: Int8Array,
  p: Puzzle,
  i: number,
  r: number,
  c: number,
  trail: number[],
): boolean {
  const mark = trail.length;
  grid[i] = FILLED;
  trail.push(i);
  if (!propagateCell(grid, p, r, c, trail, false)) {
    if (budgetExceeded) return false;
    undoTo(grid, trail, mark);
    grid[i] = EMPTY;
    trail.push(i);
    return propagateCell(grid, p, r, c, trail, true);
  }
  const forceF = trail.length - mark - 1;
  undoTo(grid, trail, mark);
  grid[i] = EMPTY;
  trail.push(i);
  if (!propagateCell(grid, p, r, c, trail, false)) {
    if (budgetExceeded) return false;
    undoTo(grid, trail, mark);
    grid[i] = FILLED;
    trail.push(i);
    return propagateCell(grid, p, r, c, trail, true);
  }
  const forceE = trail.length - mark - 1;
  undoTo(grid, trail, mark);
  const score = forceF < forceE ? forceF : forceE;
  if (score > branchScore) {
    branchScore = score;
    branchCell = i;
    branchForceF = forceF;
    branchForceE = forceE;
  }
  return true;
}

// Pick a branching cell: the most constraining cell found by this node's
// probing when there is one, else the first unknown cell of the line (row
// or column) with the fewest unknowns. Deterministic tie-break: rows
// first, then index.
function pickBranch(grid: Int8Array, p: Puzzle): number {
  if (branchCell >= 0 && grid[branchCell] === UNKNOWN) return branchCell;
  const { width: W, height: H } = p;
  let bestLine = -1;
  let bestCount = Infinity;
  for (let r = 0; r < H; r++) {
    let u = 0;
    const base = r * W;
    for (let c = 0; c < W; c++) if (grid[base + c] === UNKNOWN) u++;
    if (u > 0 && u < bestCount) {
      bestCount = u;
      bestLine = r;
      if (u === 1) break;
    }
  }
  if (bestCount === 1) {
    const base = bestLine * W;
    for (let c = 0; c < W; c++) if (grid[base + c] === UNKNOWN) return base + c;
  }
  for (let c = 0; c < W; c++) {
    let u = 0;
    for (let r = 0; r < H; r++) if (grid[r * W + c] === UNKNOWN) u++;
    if (u > 0 && u < bestCount) {
      bestCount = u;
      bestLine = H + c;
      if (u === 1) break;
    }
  }
  if (bestLine < H) {
    const base = bestLine * W;
    for (let c = 0; c < W; c++) if (grid[base + c] === UNKNOWN) return base + c;
  }
  const c = bestLine - H;
  for (let r = 0; r < H; r++) if (grid[r * W + c] === UNKNOWN) return r * W + c;
  return -1;
}

// Depth-first search with probing at every node. `grid` and `trail` are
// shared; the trail lets a failed branch undo exactly its own changes, and
// the probe flags are snapshotted and restored the same way.
function search(grid: Int8Array, p: Puzzle, trail: number[]): boolean {
  if (budgetExceeded) return false;
  if (!probe(grid, p, trail)) return false;
  if (countUnknown(grid) === 0) return true;

  const cell = pickBranch(grid, p);
  if (cell < 0) return true;
  const r = Math.floor(cell / p.width);
  const c = cell % p.width;

  // Try the value whose trial forced more cells first (fail-first); when
  // the branch cell came from probing, that ordering is informed by the
  // lookahead, otherwise filled first (planted density is above one half).
  const order =
    cell === branchCell && branchForceE > branchForceF
      ? [EMPTY, FILLED]
      : [FILLED, EMPTY];
  for (const v of order) {
    const mark = trail.length;
    const pdRsnap = pdR.slice(0, p.height);
    const pdCsnap = pdC.slice(0, p.width);
    grid[cell] = v;
    trail.push(cell);
    if (
      propagateCell(grid, p, r, c, trail, true) &&
      search(grid, p, trail)
    ) {
      return true;
    }
    if (budgetExceeded) return false;
    undoTo(grid, trail, mark);
    pdR.set(pdRsnap);
    pdC.set(pdCsnap);
  }
  return false;
}

// ---------------------------------------------------------------------------
// I/O
// ---------------------------------------------------------------------------
function parsePuzzle(text: string): Puzzle {
  const lines = text.split('\n').filter((l) => l.length > 0);
  const [width, height] = lines[0]!.split(' ').map(Number);
  const clue = (s: string): number[] =>
    s === '0' ? [] : s.split(' ').map(Number);
  const rows: number[][] = [];
  const cols: number[][] = [];
  for (let r = 0; r < height!; r++) rows.push(clue(lines[1 + r]!));
  for (let c = 0; c < width!; c++) cols.push(clue(lines[1 + height! + c]!));
  return { width: width!, height: height!, rows, cols };
}

function solvePuzzle(p: Puzzle): Int8Array {
  const grid = new Int8Array(p.width * p.height).fill(UNKNOWN);
  const trail: number[] = [];
  work = 0;
  calls = 0;
  budgetExceeded = false;
  // Work budget by size (lineSolve calls): small puzzles need almost
  // nothing, mid-size ones a few hundred thousand, big ones get a short
  // attempt only — the practice set shows they need far more than any
  // affordable budget, so they fall back to a valid-format grid instead
  // of risking the whole run's wall clock.
  const cells = p.width * p.height;
  callCap = cells <= 1000 ? 50000 : cells <= 2500 ? 500000 : 100000;
  lineCache.clear();
  pdR.fill(0);
  pdC.fill(0);
  for (let r = 0; r < p.height; r++) pdR[r] = 1;
  for (let c = 0; c < p.width; c++) pdC[c] = 1;
  // Initial propagation to a fixed point.
  const rd = new Uint8Array(p.height).fill(1);
  const cd = new Uint8Array(p.width).fill(1);
  let ok = propagate(grid, p, rd, cd, trail, true);
  if (ok) ok = search(grid, p, trail);
  if (!ok) {
    // Fallback: never leave the instance unanswered; unknown cells become
    // empty so the file is still in the stated format.
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) grid[i] = EMPTY;
  }
  return grid;
}

function main(): void {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(I).sort()) {
    const puzzle = parsePuzzle(
      readFileSync(join(I, id, 'puzzle.txt'), 'utf8'),
    );
    const grid = solvePuzzle(puzzle);
    const lines: string[] = [];
    for (let r = 0; r < puzzle.height; r++) {
      let row = '';
      for (let c = 0; c < puzzle.width; c++) {
        row += grid[r * puzzle.width + c] === FILLED ? '#' : '.';
      }
      lines.push(row);
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), lines.join('\n') + '\n');
  }
}

main();
