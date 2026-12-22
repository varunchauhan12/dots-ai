# Tywin AI

Tywin is a local, macOS-only Night Shift agent for pull requests. You connect GitHub repositories, authorize exact PR revisions, and start a shift. Tywin runs each authorized revision's own tests in a Seatbelt sandbox. When they fail, three Tirion specialists (Investigator, Repair Engineer, Reviewer) propose a patch, and Tywin re-runs the original tests to validate it. In the morning you review the validated, unapplied patches in the console and Morning Brief. You can approve one GitHub commit per repair from your own terminal, then merge the PR yourself on GitHub. Tywin never merges.

**Judges: start with [docs/judges.md](docs/judges.md).** It covers installation, a copyable Tirion prompt, connecting repositories, authorizing a shift, reviewing repairs, Approve & Commit, and a reproducible pull-the-plug recovery test.

| Repository | What it is |
| --- | --- |
| [varunchauhan12/tywin-ai](https://github.com/varunchauhan12/tywin-ai) | This project |
| [varunchauhan12/stockroom](https://github.com/varunchauhan12/stockroom) | Demo: inventory app, Node.js backend and React frontend, 133 Vitest tests. 6 open PRs: five regressions, one clean feature. |
| [varunchauhan12/dispatch](https://github.com/varunchauhan12/dispatch) | Demo: in-memory task tracker with a REST API, 70 Vitest tests. 5 open PRs: three regressions, two healthy features. A demo, not a production authentication system. |

You need no write access to these repositories to discover, analyse or generate local repair patches. Publishing a commit needs write access to a repository you control.

## Quick start

Requires macOS, Node.js 22.18+ (tested 22.18.0), npm (tested 10.9), git, and for repairs a signed-in Tirion CLI (`tirion auth login`).

```sh
git clone https://github.com/varunchauhan12/tywin-ai.git && cd tywin-ai
npm ci
npm ci --prefix web
npm run build --prefix web

export TYWIN_API_TOKEN="$(openssl rand -hex 32)"     # local console-to-API secret
mkdir -p ~/tywin-state && export TYWIN_STATE_ROOT=~/tywin-state
npm run stack --prefix web                          # open http://127.0.0.1:4318
```

1. **Repositories → Try Stockroom**, review the suggested policy, tick **Allow loopback network during tests**, then **Review and approve → Approve and register**.
2. Paste `https://github.com/varunchauhan12/dispatch` into **Connect a GitHub repository → Inspect**, then approve with loopback off. You now have 11 queued PR revisions. To add any other compatible repository, paste its GitHub URL the same way.
3. If a review reports missing dependencies: `TYWIN_STATE_ROOT=~/tywin-state npm run prepare-dependencies -- owner/repo`, then inspect again.
4. **Mission Control → Start shift**: pick repositories, tick revisions (or **Select all eligible**), set a small model-request budget, review and start. Each revision is authorized by its exact base and head SHA. With nothing selected, only an explicitly confirmed monitoring-only shift can start. Nothing runs and no model is called until you start a shift.
5. Review results in **Repairs**, **Activity**, **Time Machine** and **Morning Brief**. To publish a repair to a repository you can write to, use **Approve & Commit** ([docs/operator-publication.md](docs/operator-publication.md)), then merge on GitHub yourself.

**Supported projects:** Node.js with npm and Vitest, on macOS. `package.json`, `package-lock.json` (v2/v3) and a Vitest `test` script must be committed at the repository root, with dependencies from the public npm registry. Yarn, pnpm, Bun, Jest and non-JavaScript ecosystems are not supported. See [Supported projects](docs/judges.md#supported-projects).

**Credentials:** none are needed for public repositories. A read-only fine-grained `GH_TOKEN` is optional for private repositories or faster polling; it stays in the API process. Publication uses a separate operator configuration with its own secret and a *Contents: write* credential, and only your terminal can trigger a write. Discord webhooks and SonarQube tokens are backend-only. Details: [docs/judges.md#credentials](docs/judges.md#credentials).

**Attribution and AI disclosure:** the console vendors MIT-licensed components from [Kokonut UI](https://kokonutui.com) and [Cult UI](https://www.cult-ui.com) ([notices](web/THIRD_PARTY_NOTICES.md)). Repairs are proposed by AI models through the Tirion CLI and orchestrated by Omega; only a deterministic re-run of the original tests marks a repair validated. Tywin was built with AI coding agents (including Tirion and Kiro) under the author's direction and review.

## Architecture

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
npm ci --prefix web
npm run check
npm run test:coverage
npm run test:coverage --prefix web
npm run build --prefix web  # includes frontend typechecking
```

Vitest's V8 provider writes `coverage/lcov.info` for `src/` and `sample/` and `web/coverage/lcov.info` for `web/src/` and `web/server/`, including files the suites do not exercise. The standalone sample contract is test code, not a coverage target. Coverage measures the Vitest process, not every subprocess spawned by the tests. CI requires both LCOV reports, uploads them as `vitest-lcov`, and runs on `macos-15` to match the platform required by the production Seatbelt launcher. Tests use injected specialists and test launchers where needed: no live Tirion calls, no Stockroom checkout, and no verification of production Seatbelt enforcement in CI.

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

The external run directory contains `report.json`, private test diagnostics (`baseline-tests.json` and, if reached, `validation-tests.json`), and `repair.diff` when validation passes. The diff is for human review. The repair engine never changes the original checkout or publishes or merges a patch. A resumed run uses the same commit and policy even if its branch has moved. If the commit is no longer available locally, recovery cannot reconstruct the snapshot. Submodules, symlinked tracked entries, non-Vitest suites, and file creation/deletion proposals are not supported. Test artifacts can contain repository-controlled diagnostics; keep them private.

## GitHub PR queue

Register each authorized GitHub.com repository with an operator-owned local repair policy. The Git root's `origin` must match `owner/repo`; Tywin also pins the numeric GitHub repository ID. The policy's `revision` validates the checkout at registration; queue jobs instead use the exact PR head SHA. Each registration stores its own test scripts, editable paths, install/loopback settings, model limits, and `testTimeoutSeconds` (default 90, range 1–600 per install or test command). Registrations are immutable in this phase except for enable/pause.

```sh
npm run queue -- register varunchauhan12/stockroom stockroom.policy.json
npm run queue -- discover                            # all enabled repositories
npm run queue -- discover varunchauhan12/stockroom     # one enabled repository
npm run queue -- status
npm run queue -- pause varunchauhan12/stockroom
npm run queue -- enable varunchauhan12/stockroom
npm run queue -- work <job-id> <full-head-sha>         # explicit approval for one trusted revision
```

Discovery uses GitHub's [list pull requests REST endpoint](https://docs.github.com/en/rest/pulls/pulls#list-pull-requests). Public repositories need no credentials. For private access, supply an existing `GH_TOKEN` or `GITHUB_TOKEN` in the process environment (prefer a fine-grained token scoped to the registered repositories, with **Pull requests: read** and standard repository metadata access). Discovery never writes to GitHub. Tokens are not stored in policies, SQLite, reports, or passed to the test or specialist subprocesses. Tywin does not use the GitHub CLI keychain or fetch commits; for missing heads, fetch into the authorized local clone separately with your normal read-only Git credentials. Do not check out or run PR code to prepare the job.

`discover` does not run any PRs. Before `work`, inspect the job and trust the exact revision and its test scripts yourself. Only same-repository heads can run; fork or deleted-source heads require human review. `work` rechecks the open PR and both SHAs before execution and refreshes again before finalizing. It runs the head commit, not a synthetic merge with base. A pause prevents new work; it does not cancel an active run. The existing macOS Seatbelt confinement, approved npm/Vitest commands, and offline cache prerequisites still apply.

`.tywin/queue.sqlite` persists registrations and jobs. A separate SQLite lock serializes worker and discovery operations and is released by the OS when the process exits. Re-run the same `queue work` command after interruption; the persisted job keeps its original Omega run ID. A job that lost an in-flight specialist response requires human review rather than another paid call. Changed base/head pairs and closed PRs mark older jobs historical (`current: false`), without deleting artifacts. Discover again before using a patch; only a current `repaired` job is a candidate for publication. The queue worker does not publish or merge patches. The separate, opt-in [human publication API](docs/local-api.md#human-approved-publication) requires exact revision approval and a second approval to merge.

### Dashboard data contract

Types live in [`src/queue-contract.ts`](src/queue-contract.ts). `queue status` emits JSON with `Repository[]` and `Job[]`; jobs include PR number/title, both SHAs, repository identity, `current`, run ID, outcome code, and timestamp. Status values are `queued`, `running`, `healthy`, `repaired`, `rejected`, `failed`, `interrupted`, and `needs_human_review`. A healthy job did not require a specialist; a repaired job has a verified, **unapplied** patch. `status` reconciles abandoned running claims when no worker holds the lock.

For a non-null `runId`, read `.tywin/<run-id>/report.json` (`RepairReport`), `checkpoint.json` / `checkpoints.jsonl` (`JobCheckpoint`), and `events.jsonl` (Omega and `SpecialistEvent` records). Queued events and checkpoints carry `jobId`, `repositoryId`, `githubRepository`, `prNumber`, `baseSha`, `headSha`, and `runId`; reports include the job context under `job`. An interrupted run may not have its final report yet. Artifacts are local and private; no dashboard, scheduler, or notification service is included.

## Autonomous Night Shift

Night Shift is a foreground scheduler. It discovers across enabled registrations and automatically runs **only** same-repository PRs from the explicit `repositories` allowlist in its shift config. Listing a repository opts into running its trusted same-repository PR revisions and sharing bounded test/source context with the configured Tirion provider. Do not include repositories whose contributors or test commands you do not trust. The PR is refreshed before execution; the queue resolves its immutable head from the authorized local clone and snapshots tracked files as before. There is no automatic Git fetch: prepare exact PR objects using your normal read-only Git access. Missing objects are reported as unresolved, and forked PRs are never executed.

Example operator-owned config (`night-shift.json`):

```json
{
  "repositories": ["varunchauhan12/stockroom"],
  "durationSeconds": 21600,
  "discoverySeconds": 300,
  "jobTimeoutSeconds": 900,
  "maxJobs": 6,
  "maxRetries": 1,
  "maxModelRequests": 18
}
```

```sh
npm run shift -- start night-shift.json
npm run shift -- inspect <shift-id>
npm run shift -- stop <shift-id>
npm run shift -- resume <shift-id>
```

The optional `authorizedPullRequests` array further restricts work to entries with a `repository` from the shift's `repositories` list, a positive PR `number`, and exact 40-character `baseSha` and `headSha` values. Each repository/PR pair may appear only once. Omit the array for repository-level authorization alone; use `[]` for monitoring without dispatch. Revisions are checked after live discovery, and the queue rechecks GitHub before running the pinned head. Changed, unlisted, and forked PRs are not dispatched and are reported in `pr.revision_rejected` events and the brief.

`stop` is a durable request: it prevents further jobs and model attempts, but does not kill an in-flight process. Reaching either work budget does not end the shift. Discovery continues until the original wall-clock deadline or an explicit stop, and unchanged revisions are not rerun. `resume` keeps the original deadline, budgets and allowlist and refreshes live discovery before considering more work. An ended shift does not restart. The scheduler lock is released by the OS on exit. A job claimed by a shift is not available to manual `queue work`, which would bypass its budget; inspect unfinished claims before intervening. Polls do not replay missed discovery intervals. Completed unchanged revisions are not rerun. `maxRetries` caps both recovery re-attempts per job and malformed-output retries per specialist (the lower repository limit still wins). `jobTimeoutSeconds` bounds each workflow attempt cooperatively: test process groups and specialist commands receive cancellation, but GitHub requests, synchronous Git operations and cleanup can take additional time. Duration is a wall-clock cutoff for launching work, not a promise of exact process exit time.

The model budget is charged **before** each Tirion launch using a bounded request cap, then reconciled to Tirion's `model_steps` when a reliable count is returned. Interrupted or unreported attempts keep their maximum charge and are counted separately from observed requests. A ceiling of zero is test-only: healthy jobs complete, while failing jobs stop at the first attempted model call. The existing provider security and spending controls still apply. No job automatically pushes, merges, or applies its patch.

Outputs live under `.tywin/shifts/<shift-id>/`: `state.json`, `events.jsonl`, `brief.json`, and `brief.md` (briefs are written when the shift ends). The JSON and Markdown briefs summarize each repository, test counts before/after, findings, verified patch links, unresolved jobs, recovery, timing, and model usage. Execution time includes discovery and queue work; idle time is measured separately. Downtime is the gap after the last persisted heartbeat, so after abrupt termination it can include the final unobserved execution interval. Compare GitHub/queue state again before approving a patch. `ShiftEvent` in `src/shift-contract.ts` defines the versioned JSONL envelope and stable event ID for a future SSE adapter. Job events carry repository, PR, job, and run identifiers when assigned. No SSE server, notifications, or OS timer is installed.

The scheduler follows Omega's [nightly scheduling recipe](https://docs.futureagi.com/docs/omega/cookbook/41-nightly-scheduled-agent/): the host advances durable schedule state, while the existing Omega queue/workflow owns execution and recovery. The [checkpoint recipe](https://docs.futureagi.com/docs/omega/cookbook/39-crash-safe-workflow/) remains the basis for replaying completed workflow steps rather than relaunching specialists.

## Local API

Run `npm run api` from the same Tywin checkout as the CLI. The server listens on **`127.0.0.1:4317`** only; set `TYWIN_API_PORT` to change the port. Set `TYWIN_API_TOKEN` in the server's environment to a dedicated random token (for example, `openssl rand -hex 32`). Do not reuse a GitHub, Sonar, or provider token. All endpoints, including downloads and streams, require `Authorization: Bearer <token>`. Use a same-origin client or local development proxy; the API does not enable CORS. Do not expose this single-operator API publicly or bundle its token in frontend assets.

For HTTP registration, set `TYWIN_API_POLICIES` to an operator-owned JSON file mapping aliases to existing queue policy files, for example `{"stockroom":"./stockroom.policy.json"}`. Paths resolve relative to that registry file. The API request selects an alias, not a filesystem path. The queue still verifies the registered checkout, GitHub origin and repository identity. Without a registry file, existing repositories remain usable but new HTTP registrations are unavailable.

See [the endpoint and streaming contract](docs/local-api.md) and [`src/api-contract.ts`](src/api-contract.ts). API tests use injected workers and do not call a model. Starting a real API shift has the same GitHub, Seatbelt, exact-commit, npm cache, and Tirion prerequisites as starting it from the CLI.

### Web console

`web/` contains the operator console (React, Vite, Tailwind) and a loopback proxy that keeps `TYWIN_API_TOKEN` on the server. With the token exported, `npm run build --prefix web && npm run stack --prefix web` starts the API and the console at <http://127.0.0.1:4318>. `TYWIN_API_POLICIES` is only needed for operator-approved local policies; browser onboarding works without it. See [web/README.md](web/README.md).

## Runtime SonarQube Cloud evidence

Add `"sonar": { "projectKey": "varunchauhan12_stockroom", "branch": "demo/api-contract-drift" }` to a trusted standalone repair or registration policy. To configure an existing registration:

```sh
npm run queue -- sonar varunchauhan12/stockroom varunchauhan12_stockroom demo/api-contract-drift
npm run queue -- sonar varunchauhan12/stockroom --off
```

Omitting the branch selects the project's default branch. Existing jobs are not rerun on configuration changes; initialized runs retain their original policy. Public projects need no credential. For private projects set `TYWIN_SONAR_TOKEN` only in the backend environment to a token with read/Browse access. Do not put it in policy files, browser configuration, or `VITE_*` variables. Runtime access is independent of CI's `SONAR_TOKEN`.

Tywin reads [analysis history](https://sonarcloud.io/web_api/api/project_analyses/search), pins [gate status](https://sonarcloud.io/web_api/api/qualitygates/project_status) to the analysis ID, and reads up to 30 [unresolved findings](https://sonarcloud.io/web_api/api/issues/search) for an exact SHA match. Because issues are branch-scoped, it checks the latest analysis ID again after reading them and withholds findings if the analysis changed. `current` means exact SHA match; `stale` means a different SHA; `unknown` means no usable SHA; `unavailable` means history couldn't be read or was empty. Missing gate or finding data is not a pass. This integration does not retrieve PR-specific or older analyses, or Security Hotspots. Transient reads get at most one retry and each lookup has a total eight-second timeout.

Only matching baseline evidence reaches specialists. Sonar data alone doesn't launch repairs or trigger model calls. A repaired candidate can be test-verified but not quality-gate-verified: the official [Cloud scanner](https://docs.sonarsource.com/sonarqube-cloud/analyzing-source-code/scanners) publishes analysis and requires Execute Analysis permission. Candidate scans would need a separately authorized destination, an immutable candidate revision, and trusted scanner configuration with isolated credentials. Tywin uploads nothing and does not change CI or gate settings.

### Reproduce the revision binding

Use a separately authorized demo repository and a fresh queue directory, not an overnight run directory. First query the demo project's analysis history, compare the latest entry's `revision` to the full reviewed PR head, and query the gate by the entry's `key`:

```sh
curl -fsSG https://sonarcloud.io/api/project_analyses/search \
  --data-urlencode "project=$SONAR_PROJECT" --data-urlencode "branch=$DEMO_BRANCH" --data-urlencode ps=1 |
  jq '.analyses[0] | {revision,key,date}'
curl -fsSG https://sonarcloud.io/api/qualitygates/project_status \
  --data-urlencode "analysisId=$ANALYSIS_ID" | jq '.projectStatus | {status,conditions}'
```

For a private demo project, use an authorized read-only client or provide `TYWIN_SONAR_TOKEN` to the Tywin backend only. If the history is unavailable or points to a different commit, do not substitute the main-branch scan or claim current findings.

For an approved live workflow demonstration, set the demo registration's `sonar` project/branch before creating a run. In the isolated queue directory, run `node "$TYWIN_CHECKOUT/src/queue-cli.ts" status`, verify the reviewed job and both full PR SHAs, then use `node "$TYWIN_CHECKOUT/src/queue-cli.ts" work "$JOB_ID" "$PR_HEAD"` **only after live authorization**. Inspect `.tywin/<run-id>/sonar-baseline.json`, the private Investigator and Repair Engineer handoffs, and the `sonar` section of `report.json`. A regression job can invoke specialists; a healthy baseline can demonstrate retrieval without calling them. The report's baseline must name the original PR head; a successfully tested but unscanned candidate is still `not_analyzed`.

For an already published candidate, use its recorded `commitSha`, not the repair's original head, to locate GitHub's SonarQube Cloud check. Match the check's `head_sha`, expected GitHub App and conclusion, and follow its analysis to verify that same revision and quality gate. The optional merge policy performs the exact-head, App-pinned check lookup; publish-only mode does not certify the candidate. If no trusted CI runs for that branch, there is no published gate result to show.

## Morning brief notifications

When a shift ends and its brief is saved, Tywin can post a short summary to one Discord channel through an [incoming webhook](https://docs.discord.com/developers/resources/webhook#execute-webhook). Create the webhook in Discord (channel settings → Integrations → Webhooks), then set it only in the backend environment:

```sh
export TYWIN_DISCORD_WEBHOOK_URL='https://discord.com/api/webhooks/<id>/<token>'   # backend only
export TYWIN_DISCORD_INCLUDE_REPOSITORIES=true                                    # optional
```

The URL is a credential. Don't commit it, put it in policy files or `VITE_*` variables, or paste it into logs. The API, CLI and console never print or return it; they show only `Discord webhook ••••<last 4 digits of the ID>`. The value must be an `https` `discord.com` or `discordapp.com` webhook URL with no query string; anything else is reported as invalid and never used. `web/` strips the variable from the console process.

**Content.** The embed contains shift duration and runtime, PR counts (processed, healthy, verified repairs, unresolved), up to 10 unresolved outcome codes, before and after test totals, recovery event counts, SonarQube baseline status and gate counts (repaired candidates are reported as not analyzed), and model request usage. It never contains PR titles, source code, diffs, raw test output, specialist text, or SonarQube finding paths and messages. Repository names are sent only with `TYWIN_DISCORD_INCLUDE_REPOSITORIES=true`; otherwise repositories appear as `repository-1`, `repository-2`. Mentions are disabled.

**Delivery and retries.** State is saved in `.tywin/shifts/<id>/notifications.json` before and after each request.

| Response | Recorded as | Retried |
| --- | --- | --- |
| 2xx (`?wait=true` returns the message ID) | `delivered` | — |
| 429 | `rate_limited`, waits `retry_after` (≤ 30 s) | Yes |
| Connection refused, DNS failure | `not_sent` | Yes |
| Other 4xx | `rejected` | No |
| 5xx, timeout, reset, process stopped mid-request | `ambiguous` | No |

A shift gets at most 3 attempts in total, counted across process restarts. Discord webhooks have no idempotency key, so a response that might mean the message was posted is never resent automatically; check the channel. There is no manual resend in this phase.

**Once per shift.** Only shifts started after this feature existed are enrolled (`notifications.json` is created at start). `npm run shift -- resume <id>` on an ended shift republishes the brief but does not resend a `delivered`, `ambiguous` or `rejected` brief; it retries only a delivery that was never attempted or failed retryably below the limit. Historical shifts are never notified. Delivery runs under the scheduler lock after the brief is written, and its failures never change the shift, its jobs or its brief.

**Limitations.** One Discord destination per backend. No Slack or email yet (the `BriefNotifier` interface in `src/notify-contract.ts` is the extension point). Forum channels, which need `thread_id`, are not supported. An undelivered brief stays undelivered after the attempt limit; there is no scheduled retry.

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
