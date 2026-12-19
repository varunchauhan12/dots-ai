# Tywin AI

Tywin coordinates three AI specialists and deterministic verification with Omega for explicitly authorized local Git repositories. The built-in frontend/backend mismatch demo remains available. Omega runs the graph and delegates each specialist to a separate headless Tirion session; Omega does not need its own model provider. Tirion still needs an authenticated provider and retains its configured security and spending controls.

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

`npm test` exercises real Omega and Vitest workflows with injected workers. It does not call Tirion or a model. To reproduce the mismatch after a successful demo, restore `sample/users-path.ts` to `export const usersPath = '/api/users';`.

## CI and SonarQube Cloud

Use Node.js 22.18.0 locally to run the same checks as GitHub Actions:

```sh
npm ci
npm run check
npm run test:coverage
```

Vitest's V8 provider writes `coverage/lcov.info` for production TypeScript under `src/` and `sample/`, including files the suite does not exercise. The standalone sample contract is test code, not a coverage target. Coverage measures the Vitest process, not every CLI subprocess used by crash/recovery tests. CI uploads the LCOV file as `vitest-lcov` and runs on `macos-15` to match the platform required by the production Seatbelt launcher. Tests use injected specialists and test launchers where needed: no live Tirion calls, no Stockroom checkout, and no verification of production Seatbelt enforcement in CI.

The workflow checks pull requests without Sonar credentials. The official SonarQube scanner runs only on `main` pushes or manual `main` runs in `varunchauhan12/tywin-ai`, using the existing `SONAR_TOKEN` secret. `sonar-project.properties` targets organization `varunchauhan12` and [project `varunchauhan12_tywin-ai`](https://sonarcloud.io/dashboard?id=varunchauhan12_tywin-ai). The scan waits for the project's quality gate and fails if it does not pass; it does not change the gate's settings.

Before the first CI scan, open the imported SonarQube Cloud project's **Administration → Analysis Method** and turn **Automatic Analysis** off if enabled. [CI-based analysis is required for LCOV import](https://docs.sonarsource.com/sonarqube-cloud/analyzing-source-code/test-coverage/javascript-typescript-test-coverage). After pushing the reviewed changes to `main`, verify that GitHub Actions generated a nonempty LCOV artifact and uploaded analysis for the expected revision. In SonarQube Cloud, verify that coverage is populated, the three existing findings are resolved, and the unchanged Sonar way gate is computed. If the scan fails, check the analysis logs and gate conditions; do not relax the gate to get a passing run.

## External repositories

Review an operator-owned policy before running it. `stockroom.policy.json` authorizes the sibling `tywin-demo-app` Git root, the `demo/api-contract-drift` revision, the three `src/` trees, and Stockroom's `test` script. To authorize another checkout, copy that file and change the fields:

- `repository`: path to a local Git root; a relative path is relative to the policy file. `revision`: branch, tag or commit, pinned to a commit when the run starts. Uncommitted files are not copied.
- `editable`: exact tracked paths or directory prefixes ending in `/`. Tywin accepts replacements in existing JS, TS and CSS files only. Tests, fixtures, conventional config files, and package manifests are not writable proposals.
- `tests`: approved `test` or `test:<name>` npm scripts using Vitest. Tywin adds fixed JSON reporter arguments. `install`: whether to run offline `npm ci --ignore-scripts` from the pinned lockfile. `loopback`: permit local sockets for suites that need them.
- Optional `model`: `attemptsPerRole` (default 2, maximum 3), `requestsPerAttempt` (default 2, maximum 5), and `timeoutSeconds` (default 90, maximum 120). Tywin retries only malformed structured output, not rejections, policy failures, or failed provider calls. The configured request ceiling is three roles × attempts per role × requests per attempt (12 by default); it is not a dollar budget. The policy and limits are pinned for the run.

```sh
npm run repair -- stockroom.policy.json
npm run resume -- <run-id>
```

External execution requires macOS Seatbelt (`sandbox-exec`) and fails closed where that confinement is unavailable. Use a normal terminal if your current shell is already sandboxed and cannot create a child sandbox. Offline preparation requires the lockfile's packages in the local npm cache. Tests run in fresh snapshots, not in the authorized Git checkout. Tirion receives bounded failure and source context and can only return structured exact-text replacements. Tywin checks that tracked files and the test inventory remain intact during validation. This is a guard against test tampering, not a substitute for reviewing a patch or for explicit trust in the approved test scripts and dependencies. Enabling loopback allows loopback TCP only, including access to localhost services.

The external run directory contains `report.json`, private test diagnostics (`baseline-tests.json` and, if reached, `validation-tests.json`), and `repair.diff` when validation passes. The diff is for human review; Tywin never applies it to the original checkout, commits, merges, or pushes. A resumed run uses the same commit and policy even if its branch has moved. If the commit is no longer available locally, recovery cannot reconstruct the snapshot. Submodules, symlinked tracked entries, non-Vitest suites, and file creation/deletion proposals are not supported. Test artifacts can contain repository-controlled diagnostics; keep them private.

## Specialist handoffs

1. **Detect (deterministic):** Run the approved baseline tests. A passing baseline skips all specialists; unavailable results stop the run.
2. **Investigator:** Read the test failures and selected source files. Return a root cause, evidence, and repair guidance.
3. **Repair Engineer:** Read the diagnosis, failure evidence, source context and edit scope. Return exact-text implementation replacements.
4. **Policy check (deterministic):** Verify scope and exact matches against a fresh snapshot; build the candidate diff. Rejected edits never reach the Reviewer.
5. **Reviewer:** In a fresh Tirion session, independently read the diagnosis, diff, failures, source context, and policy. Return `approve` or `reject` with concrete findings. Rejection stops the run without candidate tests or a published diff.
6. **Validate (deterministic):** Rebuild the approved candidate in isolation and run the original suite. Publish a diff only if it passes and the original test inventory is unchanged.

Omega passes node outputs across the graph and journals each non-repeatable AI node. Successful handoffs also appear as private `handoff-*.json` artifacts referenced by `report.json`. `events.jsonl` includes Omega step transitions and versioned `agent.attempt.started` / `agent.attempt.finished` records with the run ID, role, attempt number, outcome, and an artifact path on success. These events omit prompts and raw model responses. An unmatched start can indicate an interruption; resume reuses committed handoffs but refuses to repeat an in-flight AI node whose result was not committed. Older external runs resume using their original graph; start a new run to use all three specialists.

## Built-in sample workflow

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
