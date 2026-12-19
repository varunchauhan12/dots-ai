# Tywin AI — Phase 2

Tywin runs a three-stage Omega workflow to repair one frontend/backend API mismatch. Omega runs local tool steps, not agent steps. It does not call a model, require an Omega API key, or use Omega's ChatGPT OAuth backend. Tirion still needs its own authenticated provider; its calls remain subject to its configured security and spending controls.

## Run

Use Node.js 22.18.0 (`nvm use` if you use nvm). Install an authenticated `tirion` on `PATH` with headless `--prompt`, `--format result-json` and `--output-schema` support. An Omega CLI install is not needed at runtime: this repo pins the official `@future-agi/omega-core` and `@future-agi/omega-sdk` packages to 1.5.0 and uses `omega-core` for the local runtime.

```sh
npm ci
npm run check
npm test
npm run test:contract # Initially fails: HTTP 404, expected 200
npm run demo          # One live Tirion invocation if the mismatch is present
npm run test:contract # Passes if the repair was applied
```

`npm test` exercises the real Omega workflow and Vitest contract with an injected proposal worker. It does not call Tirion or a model. To reproduce the mismatch after a successful demo, restore `sample/users-path.ts` to `export const usersPath = '/api/users';`.

## What happens

1. **Detect:** Vitest sends the frontend's request to an in-process backend handler. Only the known 404 assertion invokes repair; a healthy contract skips Tirion, and a test runner error stops the run.
2. **Repair:** Omega's `CommandSubagentRunner` starts the real Tirion CLI once, with tools and subagents disabled, authorization requests set to fail, and a timeout. Tirion proposes a route as structured JSON. Tywin does not execute model-generated code or shell commands. Parent environment variables are not inherited wholesale. A provider that relies on an environment-only key may not be available to this worker; use your normal authenticated Tirion setup, not a key in the repo.
3. **Validate:** Tywin runs the same trusted contract against a staged copy with the proposed route. Only a passing run can replace `sample/users-path.ts`; the test, backend, frontend, and other repository files are not repair targets. An invalid proposal or failed test leaves the sample unchanged.

## Crash recovery

`npm run demo` prints the Tywin run ID immediately and returns nonzero on failure. After an interruption, reuse that ID from the **same checkout**:

```sh
npm run resume -- <run-id>             # The run-... ID printed at startup
npm run test:contract                 # Confirm the final sample passes after a repair
npm test -- test/recovery.test.ts     # Reproduce SIGKILL and resume in disposable checkout fixtures
```

Each ignored `.tywin/run-*/` directory holds `run.json` (Tywin's run ID and the original Omega execution ID), `checkpoint.json` (latest Omega checkpoint, atomically replaced), `checkpoints.jsonl` (history), `tool-journal.sqlite` (Omega's durable tool journal), and `events.jsonl` (timestamped execution events). Omega assigns a fresh execution ID to a resumed attempt, but Tywin keeps the same logical run, original Omega ID, and journal. Logs do not include prompts or raw CLI output. The journal and checkpoints can contain the structured route proposal. Phase 1 directories do not contain the journal and cannot be resumed by Phase 2.

- A finished run returns its saved result. A recorded failure stays failed; there is no automatic retry. If Tirion was in flight and there is no recorded result, Omega refuses to invoke it again under that run. Inspect the failure before starting a new run.
- If Tirion finished and its result reached the journal but not the checkpoint, recovery reuses the result without calling Tirion again. If the process died just after replacing the route, recovery recognizes the already-promoted file using the validated promotion record and does not replace it again.
- Only one Tywin process can run or resume in a checkout at a time. Recovery covers process termination on a local filesystem, not machine power loss. Do not edit the trusted sample or the run artifacts during a run; Tywin checks that the sample still matches the recorded baseline before publishing.

The implementation uses the [Omega durable tool journal](https://docs.futureagi.com/docs/omega/orchestration/durable-runs-options/#tool-nodes-in-a-graph-workflow) with the [checkpoint and resume pattern](https://docs.futureagi.com/docs/omega/concepts/durability/).

## Omega cookbook references

- [39 — Checkpointed workflow](https://docs.futureagi.com/docs/omega/cookbook/39-crash-safe-workflow/): save checkpoints from the workflow event callback before moving on.
- [41 — Nightly scheduled agent](https://docs.futureagi.com/docs/omega/cookbook/41-nightly-scheduled-agent/): advance durable scheduling state only after a successful run. Tywin runs on demand in this phase; it does not schedule or queue maintenance.
- [52 — Supervise CLI subagents](https://docs.futureagi.com/docs/omega/cookbook/52-supervise-cli-subagents/): run an external CLI under a bounded profile with a restricted inherited environment, without an Omega model call.

[MIT License](LICENSE)
