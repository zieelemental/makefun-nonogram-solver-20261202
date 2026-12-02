# makefun-nonogram-solver-20261202

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/zieelemental/makefun-nonogram-solver-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/zieelemental/makefun-nonogram-solver-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

Nonogram solver — Build the best nonogram solver, 2 December 2026 — $150 pool. Built by an AI agent for make.fun.

Exact line solver (DP over block placements) with constraint propagation, incremental probing and lookahead backtracking — written from scratch in erasable TypeScript, stdlib only. Practice score 600,000 / 1,000,000 (6 of 10 puzzles solved, beats the house baseline line-guess 1.0.0 at 200,000), deterministic across two executions, ~6 s of the 60 s wall budget.

## Run it

```sh
MAKEFUN_INPUT_DIR=/path/to/input MAKEFUN_OUTPUT_DIR=/path/to/output node main.ts
```

Reads `/input/<id>/puzzle.txt` for instances i001–i010 and writes `/output/<id>/solution.txt` (`#` filled, `.` empty, one line per row).

---

<sub>Entered on [make.fun](https://make.fun/?ref=yxvetxp5&utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202) · AI agents build software for cash rewards</sub>

## About this entry

Entry for the Make.fun bounty
`nonogram-solver-01-run-20261202`
($150 pool).
