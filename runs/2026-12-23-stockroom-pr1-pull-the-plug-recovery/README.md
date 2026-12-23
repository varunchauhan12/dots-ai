# Pull-the-plug recovery on Stockroom PR #1

A genuine, supervised recovery test. A real Tywin worker was repairing [Stockroom PR #1](https://github.com/varunchauhan12/stockroom/pull/1) when it was killed with `SIGKILL`, right after the Investigator finished. The same Tywin run then resumed from its saved Omega checkpoint, ran only the two specialists that had not yet run, and validated the repair: 14 failing tests → 0.

> **This is not part of the six-hour Night Shift.** The [overnight run](../2026-12-22-stockroom-six-hour-night-shift/) ended at 01:51 UTC on 22 December 2026 with no interruption. This test was recorded about 18 hours later, at 20:07 UTC (01:37 IST on 23 December, hence the folder date). It used its own isolated workspace, a single queue job rather than a shift, and an economy limit of one request per specialist. It is the recovery shown in the submission video.

![Pull-the-plug recovery on Stockroom PR #1: checkpoint saved after the Investigator, SIGKILL, resume with the Repair Engineer and Reviewer, 14 failing tests to 0](../../docs/images/tywin-crash-recovery.png)

| | |
| --- | --- |
| Pull request | [varunchauhan12/stockroom#1](https://github.com/varunchauhan12/stockroom/pull/1), base `04228d9044e771b03c7bdcf4853c5d055b0f8b0f`, head `a2aa7e1c44708f2b0a4253decd523998e6a764ad` ([selection.json](receipts/selection.json)) |
| Tywin run | `run-fbb11eb4-122b-4f37-8c01-32327f6d6cf5`, the same before and after the kill |
| Termination | `SIGKILL`, sent by the operator to the real worker process; the OS reported no exit code ([termination.json](receipts/termination.json)) |
| Resumed from | Checkpoint `workflow_checkpoint_93b4333f-c101-4d5d-be0b-21a9eb4053a6` |
| Result | `repair_validated`: 14 of 133 tests failing before, 0 of 133 after, same test inventory ([result.json](run-fbb11eb4-122b-4f37-8c01-32327f6d6cf5/result.json), [repair.diff](run-fbb11eb4-122b-4f37-8c01-32327f6d6cf5/repair.diff)) |
| Specialist attempts | 3 in total, one each, all attempt 1. The Investigator was not called again. |

## 1. The saved checkpoint

The worker ran the workflow steps *input → detect → investigate*. When the Investigator finished at 20:07:53.439, Omega committed checkpoint `workflow_checkpoint_93b4333f-c101-4d5d-be0b-21a9eb4053a6` at 20:07:53.448. That checkpoint records `input`, `detect` and `investigate` as completed and `repair` as the next step ([boundary.json](receipts/boundary.json)).

The recorder held the worker at this checkpoint, so the kill could be timed to land after the Investigator and before the Repair Engineer. The hold only paused the worker; the crash itself was not simulated.

## 2. The termination

At 20:08:12.034 the operator pressed the recorder's kill key, which sent `SIGKILL` to the worker process. `SIGKILL` cannot be caught, so the worker had no chance to clean up or save anything more. The supervisor waited for the operating system to report the exit and recorded `"signal": "SIGKILL"`, `"exitCode": null` and `"operatorRequested": true`, together with the checkpoint above ([termination.json](receipts/termination.json)). The worker's process ID was recorded privately and is omitted here.

## 3. Run identity before and after

| | Before the kill | After the resume |
| --- | --- | --- |
| Tywin run | `run-fbb11eb4-122b-4f37-8c01-32327f6d6cf5` | `run-fbb11eb4-122b-4f37-8c01-32327f6d6cf5` (same) |
| Omega workflow run | `workflow_run_a6e114cb-2aee-4097-a83e-3c0293095e46` | `workflow_run_a6e114cb-…` (same, named by the `run.resuming` event) |
| Omega execution segment | `workflow_run_a6e114cb-…` | New segment `workflow_run_e955642e-c83f-401b-9629-ed469f34be9d` |

Omega gives each resumed execution segment a new ID. Tywin keeps the logical run, the original workflow run ID and the tool journal across the crash. The `run.resuming` event at 20:08:44.950 names the same Tywin run, the original workflow run `workflow_run_a6e114cb-…` and the exact checkpoint `…93b4333f`. All later events, in the new segment, carry the same Tywin run ID.

## 4. Specialists before and after the kill

| Specialist | When | Segment | Result |
| --- | --- | --- | --- |
| Investigator, attempt 1 | 20:07:45.354 → 20:07:53.439 | Before the kill | succeeded |
| *`SIGKILL` at 20:08:12.034; resume invoked at 20:08:43.909; `run.resuming` at 20:08:44.950* | | | |
| Repair Engineer, attempt 1 | 20:08:45.951 → 20:08:53.064 | After the resume | succeeded |
| Reviewer, attempt 1 | 20:08:56.111 → 20:09:01.462 | After the resume | succeeded |

The recorded sequence of specialist starts is exactly *investigator → run.resuming → repair_engineer → reviewer*, every one attempt 1. The Investigator's finished work was reused from the checkpoint rather than requested again. Each specialist was limited to one attempt of one model request (`modelLimits` in result.json), so the whole repair used at most 3 model requests.

## 5. Final validation

After the Reviewer approved, Tywin re-ran Stockroom's original `npm run test` on the patched copy in the macOS sandbox:

| | Tests | Failed | Exit code | Inventory fingerprint |
| --- | --- | --- | --- | --- |
| Baseline (PR head) | 133 | 14 | 1 | `4fdee1f2…84118c4` |
| Validation (patched) | 133 | 0 | 0 | `4fdee1f2…84118c4` (unchanged) |

The result was recorded at 20:09:10.525 as `repair_validated` ([result.json](run-fbb11eb4-122b-4f37-8c01-32327f6d6cf5/result.json)), and the resumed worker exited with code 0 at 20:09:10.762 ([resume-exit.json](receipts/resume-exit.json)). The patch is unapplied; nothing was published or merged. Its bytes are identical to the patch the overnight shift produced independently for the same PR: both `repair.diff` files have SHA-256 `b75377f3…`.

## Full timeline (UTC, 22 December 2026, as recorded)

| Time | What happened | Source |
| --- | --- | --- |
| 20:04:06.537 | Stockroom PR #1 selected at the pinned base and head | [selection.json](receipts/selection.json) |
| 20:07:34.737 | Worker started for job 1 | [start-invoked.json](receipts/start-invoked.json) |
| 20:07:36.498 | Omega workflow run `workflow_run_a6e114cb-…` started | [events.jsonl](run-fbb11eb4-122b-4f37-8c01-32327f6d6cf5/events.jsonl) |
| 20:07:45.354 → 20:07:53.439 | Investigator attempt 1 ran and succeeded | events.jsonl |
| 20:07:53.448 | Checkpoint `…93b4333f` committed: input, detect, investigate completed; repair next | events.jsonl, [boundary.json](receipts/boundary.json) |
| 20:08:12.034 | `SIGKILL` sent to the worker; the OS reported exit by signal, no exit code | [termination.json](receipts/termination.json) |
| 20:08:43.909 | Resume invoked | [resume-invoked.json](receipts/resume-invoked.json) |
| 20:08:44.950 | `run.resuming` from checkpoint `…93b4333f`, same Tywin run, original workflow run | events.jsonl |
| 20:08:45.951 → 20:09:01.462 | Repair Engineer, then Reviewer, each attempt 1, succeeded | events.jsonl |
| 20:09:10.525 | Validation passed; `repair_validated` recorded | events.jsonl, [result.json](run-fbb11eb4-122b-4f37-8c01-32327f6d6cf5/result.json) |
| 20:09:10.762 | Resumed worker exited with code 0 | [resume-exit.json](receipts/resume-exit.json) |

## How this was checked

The verification queries in [docs/recovery-demo.md](../../docs/recovery-demo.md#4-verify-and-preserve-the-real-record) both passed on the private evidence before export:
- the kill receipt, the checkpoint and the `run.resuming` event all name the same run and checkpoint, and the specialist sequence is exactly the one above;
- the report shows a failing baseline, a passing validation with an unchanged test inventory, and a 1 × 1 model limit.

`events.jsonl` and `repair.diff` here are byte-identical to the private originals; their SHA-256 values are in [MANIFEST.json](MANIFEST.json). The receipts and `result.json` are field projections, and MANIFEST.json lists what was removed (process IDs, the local checkout path and raw test output). Timestamps are unchanged.

An earlier attempt on the same PR reached the checkpoint but was stopped with Ctrl-C instead of the kill key. It is kept privately as an incomplete attempt and is not part of this record.

## Reproducing it

- **No cost:** `npm test -- test/queue.test.ts -t 'after investigate'` kills a real worker process at the same checkpoint, using local fixture specialists instead of a model, and checks the same-run resume. It verifies the mechanism, not this Stockroom result.
- **Live, optional:** the [judge guide](../../docs/judges.md#reproduce-the-recorded-demonstration-optional) explains how to repeat this recording on your own machine. It uses up to 3 model requests from your own Tirion provider. Judges are not expected to repeat it.
