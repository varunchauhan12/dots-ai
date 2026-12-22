# Tywin local HTTP API

Base URL: `http://127.0.0.1:4317/api`. Every request needs `Authorization: Bearer <TYWIN_API_TOKEN>`. There are no query-string tokens, cookies, cross-origin access, remote workdir arguments, shell execution endpoints, or credentials in responses. JSON bodies use `Content-Type: application/json` and are capped at 32 KiB. The server assumes that the local operator controls `.tywin/` and the policy registry. Treat authorized repository output, diffs and Markdown as sensitive **untrusted content**: render as text or use a sanitized renderer, and don't forward it to an untrusted service.

## Repositories and jobs

| Method and route | Request and response |
| --- | --- |
| `GET /repositories` | `Repository[]` |
| `GET /onboarding` | `OnboardingStatus`: whether frontend onboarding is enabled, the managed directory, whether the API has GitHub credentials, conservative defaults and limits. |
| `POST /onboarding/inspect` | `{ "repository": "owner/repo" or "https://github.com/owner/repo" }` → `OnboardingProposal`. Verifies access with the API's GitHub credentials, clones (`--no-checkout`, hooks and non-https transports disabled) or refreshes `<managed>/<owner>--<repo>`, and reads committed `package.json`/`package-lock.json`/tree entries only. Reports the default-branch revision, supported Vitest scripts, editable source candidates, offline npm cache coverage and blocking problems (`422` codes such as `unsupported_package_manager`, `unsupported_test_runner`, `lockfile_missing`, `no_editable_sources`). |
| `POST /onboarding/approve` | The reviewed `OnboardingApproval` (`repository`, `revision`, `editable`, `tests`, `install`, `loopback`, `testTimeoutSeconds`, `model`) → `201 { repository, policyId, revision, discovery }`. The server re-inspects; the revision must still match (`409 onboarding_revision_changed`), editable folders and tests must be detected candidates, and model limits are capped at 2 attempts × 2 requests. Writes a `0600` policy under `.tywin/onboarding/`, registers through the normal validation path and discovers PRs. No restart. |
| `GET /policies` | `PolicyReadiness[]`: each alias in the operator's `TYWIN_API_POLICIES` registry with readiness checks (`policy`, `checkout`, `origin`, `tests`, `lockfile`) as machine-readable codes, the checkout's GitHub origin, the policy summary and whether that repository is registered. Read-only; checks use the same validators as registration and read committed files only. No route accepts a policy path. |
| `POST /repositories` | `{ "repository": "owner/repo", "policyId": "approved-alias" }` → `201 Repository`. Alias must be configured on the server. |
| `GET /repositories/:id` | `Repository`, including its registered policy. `id` is the numeric GitHub repository ID. |
| `POST /repositories/:id/enable` or `/pause` | Updated `Repository`. No request body. |
| `POST /repositories/:id/discover` | `{ repository, open, jobs: Job[] }` after a read-only GitHub reconciliation of the repository's open PRs. No request body. Runs no job and makes no model call. `409 repository_paused` for a paused repository, `409 queue_busy` while a shift holds the queue worker lock, `502` for a GitHub failure. |
| `GET /repositories/:id/prs` | `Job[]` for current discovered PR revisions. No GitHub fetch is triggered by this read. |
| `GET /jobs?repository=owner%2Frepo&status=repaired` | `Job[]`; both filters are optional. Includes historical rows (`current: false`). |
| `GET /jobs/:id` | `JobDetail`: persisted job, structured report if available, specialist handoffs, before/after test results, and patch availability. Raw test command diagnostics and provider output are not served. |
| `GET /jobs/:id/diff` | Downloadable `repair.diff` for a current job with a verified matching report; otherwise `404`. |
| `GET /jobs/:id/checkpoints` | `CheckpointView[]`: committed checkpoints and latest atomic snapshot, with workflow run IDs, phases and node progress. Internal workflow state is not served. |
| `GET /jobs/:id/recovery` | `ExecutionEvent[]` for persisted recovery events in this run. |
| `GET /jobs/:id/events` | SSE for the job's persisted run events. Returns `404` before a run ID exists. |

`current` reflects the last queue reconciliation, not a fresh GitHub query. Review the PR revision before using any patch.

## Human-approved publication

This interface is off unless the API starts with `TYWIN_PUBLICATION_CONFIG` pointing to an operator-owned JSON file readable only by its owner (`0600`). Keep the file outside the application and repaired checkouts. Do not use a normal shift, the console process, or an agent session to hold these credentials. The API does not give the worker or the browser access to the file or its secrets. No publication or merge is triggered by a shift, a test result, or a check update.

```json
{
  "operatorSecret": "<64 lowercase hex digits generated privately>",
  "credentials": { "read": "<read token>", "publish": "<publication token>", "merge": "<merge token>" },
  "repositories": [{
    "name": "owner/repo", "repositoryId": 123, "baseRef": "main", "headPrefix": "repairable/", "mergeMethod": "squash",
    "checks": [
      { "kind": "ci", "name": "build", "appId": 1234 },
      { "kind": "sonar", "name": "SonarCloud Code Analysis", "appId": 5678 }
    ]
  }]
}
```

Use the actual numeric repository and GitHub App IDs and exact check-run names; the values above are examples. The authorization is additive to the enabled queue registration, local Git origin, and editable-path policy. Only open, non-draft, same-repository PRs to the configured base can be written. Authorize a dedicated topic-branch prefix; the default branch is never a publication target. Use fine-grained credentials scoped to only the named repositories: Metadata/Pull requests/Checks read for evidence, and Contents write for the separate publish and merge identities. Do not grant branch-protection or ruleset bypass to either identity. Never use `GITHUB_TOKEN` from a workflow to publish; GitHub can suppress follow-up workflow runs for changes made by that token. Use short-lived credentials where possible. Configure the repository to run the required checks, including SonarQube, on the resulting PR head; otherwise merge remains blocked.

| Method and route | Request and response |
| --- | --- |
| `GET /jobs/:id/publication` | `PublicationView`: exact approval payloads when eligible; persisted publish/merge outcomes and commit SHAs; app-pinned CI and Sonar check status. A status read does not reconcile or change the queue. It may query GitHub. |
| `POST /jobs/:id/publication/publish` | Separate `X-Tywin-Approval` operator secret **plus** the normal API bearer; reviewed `PublishApproval` as JSON → `201 PublicationOperation`. |
| `POST /jobs/:id/publication/merge` | Same two credentials; a new, explicit `MergeApproval` for the **published** SHA and exact base → `201 PublicationOperation`. No previous approval implies merge approval. |

The browser can read status in Repair Review but cannot approve. Step-by-step operator commands: [operator-publication.md](operator-publication.md). Send write requests directly to the loopback API with an operator client that does not expose credentials in logs, shell history or process arguments. Inspect the diff and the exact `publish.approval` fields before submitting that object. Inspect GitHub and the new `merge.approval` before submitting a separate request. Do not pipe eligibility automatically into a POST. An unavailable feature returns `503`; a missing operator credential returns `403`. Failures include a safe `message`, a machine-readable `error`, and the persisted operation when a GitHub write was attempted.

Tywin reproduces the canonical patch from the finished Omega checkpoint using the original commit and both the pinned and registered edit scope, in a temporary workspace. It compares the regenerated diff to the reviewed and saved diff and checks the recorded validation results. It rejects creations, deletions, executable files and out-of-scope edits. GitHub's [createCommitOnBranch](https://docs.github.com/en/graphql/reference/commits#createcommitonbranch) creates and publishes a single commit only if the old branch head is still the approved SHA. There is no force push or fallback ref update. Merge requires strict, active GitHub rulesets for the base (including a PR rule) and successful, unambiguous check runs from the configured apps on the exact published head. The [GitHub merge request](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request) also pins the head SHA. GitHub does not offer an atomic expected-base parameter on either write: Tywin checks the exact base just before submission and relies on strict GitHub branch rules at merge time. Repositories with only classic branch protection, bypass privileges, or merge queues are not suitable for this direct merge flow.

The separate database `.tywin/publication/operations.sqlite` stores the approval, outcome, commit SHA, and audit entries. No credentials or raw GitHub responses are logged there. A persisted `submitted` record after an interruption, or `uncertain` after a lost response, blocks automatic replay. Reconcile the PR and branch on GitHub using the operation ID and persist the database as evidence; do not delete it to retry. A preflight rejection (such as pending checks) did not send a write and can be reviewed again when conditions change.

## Shifts and morning briefs

| Method and route | Request and response |
| --- | --- |
| `GET /shifts` | `ShiftView[]`, newest first. |
| `POST /shifts` | `ShiftConfig` → `202 ShiftView` after the existing scheduler lock is acquired and state is saved. Optional `authorizedPullRequests: [{repository, number, baseSha, headSha}]` pins PR revisions; `[]` is monitoring-only. Work limits do not stop periodic discovery. |
| `GET /shifts/:id` | `ShiftView`: persisted state, model/job budget, stop flag and observation by this API process. |
| `POST /shifts/:id/stop` | `202 ShiftView`; records a cooperative stop. No request body. |
| `POST /shifts/:id/resume` | `202 ShiftView`; resumes the same unfinished shift under its original deadline and budgets. No request body. |
| `GET /shifts/:id/events` | SSE for persisted shift events, including scheduler, specialist and checkpoint events. |
| `GET /shifts/:id/recovery` | `ExecutionEvent[]` for recorded interruptions and recovery attempts. |
| `GET /shifts/:id/brief` | Saved `MorningBrief`. Optional `repository=owner%2Frepo` filters results; overall shift budget and timing remain shift-wide. `format=json` (default) or `format=md`; `download=1` adds attachment headers for JSON. Markdown is always an attachment. |
| `GET /shifts/:id/notifications` | `ShiftNotificationView`: `eligible`, per-channel `DeliveryRecord`s (status, attempts with outcome and HTTP status, masked destination, message ID, brief digest) and `skipped` when no destination was configured. `eligible: false` for shifts started before notifications existed. |
| `GET /notifications` | `NotificationChannelStatus[]`: whether each channel is configured and valid, its masked destination, whether repository names are authorized, and the attempt limit. Read-only; no route accepts or changes a destination. |

`ShiftView.process` is `running_here` only for shifts this server started or resumed and has not observed exiting. `not_observed_here` is **not** proof of an interruption: another local CLI process could own the scheduler lock. A saved phase is not a live process check. Use `endedAt`/`reason`, the durable recovery evidence and the lock result together. Shifts stop cooperatively; stopping does not kill an in-flight command. Closing this server does not create a separate scheduler daemon. An interrupted shift can be resumed at the same ID. Briefs return `404` until published, and patch links in downloaded Markdown are relative to the on-disk brief location; HTTP clients can use `GET /jobs/:id/diff`.

Errors use `{ "error": "machine_readable_code" }`: `400` invalid input, `401` missing/invalid bearer, `403` disallowed origin, `404` missing resource or artifact, `409` conflicting state or lock, `413` size limit, `422` unapproved/invalid policy or shift repository, `429` stream limit, or `502` GitHub lookup error. Internal errors do not include paths or upstream diagnostics.

## SSE and reconnecting

Use streaming `fetch` with the authorization header, or a compatible SSE client. Native browser `EventSource` cannot set that header. Read frames named `execution` and decode their `data` as `ExecutionEvent`. Frames carry the repository identity, PR number, shift, job and run IDs where available, plus the persisted timestamp and a small structured payload. The server also emits comment heartbeats, which are transport keepalives, not execution evidence.

Persist the last fully handled SSE `id` for each stream URL. Reconnect with `Last-Event-ID: <id>` or `?after=<id>`; the header takes precedence. An omitted cursor replays from the start. IDs are byte positions in the selected append-only JSONL stream, not global counters; do not reuse them on a different URL. A cursor past a truncated file returns `409`; clear it and replay if needed. The server waits for complete records and does not treat partial records as events. It limits simultaneous streams to 16 and reads the logs incrementally. Clients should close a stream when they no longer need updates (the stream does not auto-close on a terminal event).

Configured repositories may include `policy.sonar`. Job `report.sonar` and morning brief processed entries may include `SonarVerification`; specialist handoffs may include their revision-matched `SonarEvidence`. These fields are optional for unconfigured repositories and older artifacts. `sonar.baseline.recorded` and `sonar.candidate.not_analyzed` use the existing `execution` SSE envelope. A baseline gate never certifies a repaired candidate.

Frontend types: [`src/api-contract.ts`](../src/api-contract.ts), with the existing [`queue-contract.ts`](../src/queue-contract.ts) and [`shift-contract.ts`](../src/shift-contract.ts). Import types only; the server modules use Node APIs. No frontend code is required to use the API.
