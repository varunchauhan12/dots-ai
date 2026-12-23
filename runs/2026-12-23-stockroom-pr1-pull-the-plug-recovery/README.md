# Pull-the-plug recovery on Stockroom PR #1

A genuine, supervised recovery test. A real Tywin worker was killed with `SIGKILL` right after the Investigator finished. The same Omega run then resumed from its saved checkpoint, ran only the remaining specialists, and validated the repair. **This is separate from the six-hour overnight run.** It used its own isolated workspace and an economy limit of one request per specialist.

| | |
| --- | --- |
| Pull request | [varunchauhan12/stockroom](https://github.com/varunchauhan12/stockroom) #1, base `04228d90`, head `a2aa7e1c` ([selection](receipts/selection.json)) |
| Tywin run | `run-fbb11eb4-122b-4f37-8c01-32327f6d6cf5`, kept across the crash |
| Result | 14 of 133 tests failing → 0, same test inventory, `repair_validated` ([diff](run-fbb11eb4-122b-4f37-8c01-32327f6d6cf5/repair.diff)) |
| Model requests | 3: one each for Investigator, Repair Engineer and Reviewer. None was repeated. |

## Timeline (UTC, 22 December 2026, as recorded)

| Time | What happened | Source |
| --- | --- | --- |
| 20:07:34.737 | Worker started for job 1 | [start-invoked.json](receipts/start-invoked.json) |
| 20:07:45.354 → 20:07:53.439 | Investigator attempt 1 ran and succeeded | [events.jsonl](run-fbb11eb4-122b-4f37-8c01-32327f6d6cf5/events.jsonl) |
| 20:07:53.448 | Omega committed checkpoint `…93b4333f`: input, detect and investigate completed, repair next. The worker was held there. | [boundary.json](receipts/boundary.json) |
| 20:08:12.034 | The operator sent `SIGKILL` to worker PID 8467. The OS reported exit by `SIGKILL` (no exit code). | [termination.json](receipts/termination.json) |
| 20:08:43.909 | Resume invoked | [resume-invoked.json](receipts/resume-invoked.json) |
| 20:08:44.950 | `run.resuming` from that same checkpoint, in the same Tywin run and original Omega workflow run | events.jsonl |
| 20:08:45.951 → 20:09:01.462 | Repair Engineer, then Reviewer, each attempt 1, succeeded. The Investigator was not called again. | events.jsonl |
| 20:09:10.525 | Validation passed; result recorded | events.jsonl, [result.json](run-fbb11eb4-122b-4f37-8c01-32327f6d6cf5/result.json) |
| 20:09:10.762 | Resumed worker exited with code 0 | [resume-exit.json](receipts/resume-exit.json) |

Omega gives the resumed segment a new execution ID (`workflow_run_e955642e…`). Tywin keeps the same logical run, the original Omega workflow run ID and the tool journal. The recorded sequence of specialist starts is exactly *investigator → run.resuming → repair_engineer → reviewer*, all attempt 1.

## How this was checked

The verification queries in [docs/recovery-demo.md](../../docs/recovery-demo.md#4-verify-and-preserve-the-real-record) both passed on the private evidence before export:
- the kill receipt, checkpoint and `run.resuming` event all name the same run and checkpoint;
- the report shows a failing baseline, passing validation with an unchanged test inventory, and a 1 × 1 model limit.

The two verbatim files here are byte-identical to the private originals; their SHA-256 values are in [MANIFEST.json](MANIFEST.json). Receipts and the result are field projections, listed there too.

An earlier attempt on the same PR reached the checkpoint but was stopped with Ctrl-C instead of the kill key. It is kept privately as an incomplete attempt and is not part of this record.

A no-cost reproduction of the same mechanics, using a real worker process with local fixture specialists, is `npm test -- test/queue.test.ts -t 'after investigate'`.
