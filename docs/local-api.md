# Tywin local HTTP API

Base URL: `http://127.0.0.1:4317/api`. Every request needs `Authorization: Bearer <TYWIN_API_TOKEN>`. There are no query-string tokens, cookies, cross-origin access, remote workdir arguments, shell execution endpoints, or credentials in responses. JSON bodies use `Content-Type: application/json` and are capped at 32 KiB. The server assumes that the local operator controls `.tywin/` and the policy registry. Treat authorized repository output, diffs and Markdown as sensitive **untrusted content**: render as text or use a sanitized renderer, and don't forward it to an untrusted service.

## Repositories and jobs

| Method and route | Request and response |
| --- | --- |
| `GET /repositories` | `Repository[]` |
| `POST /repositories` | `{ "repository": "owner/repo", "policyId": "approved-alias" }` → `201 Repository`. Alias must be configured on the server. |
| `GET /repositories/:id` | `Repository`, including its registered policy. `id` is the numeric GitHub repository ID. |
| `POST /repositories/:id/enable` or `/pause` | Updated `Repository`. No request body. |
| `GET /repositories/:id/prs` | `Job[]` for current discovered PR revisions. No GitHub fetch is triggered by this read. |
| `GET /jobs?repository=owner%2Frepo&status=repaired` | `Job[]`; both filters are optional. Includes historical rows (`current: false`). |
| `GET /jobs/:id` | `JobDetail`: persisted job, structured report if available, specialist handoffs, before/after test results, and patch availability. Raw test command diagnostics and provider output are not served. |
| `GET /jobs/:id/diff` | Downloadable `repair.diff` for a current job with a verified matching report; otherwise `404`. |
| `GET /jobs/:id/checkpoints` | `CheckpointView[]`: committed checkpoints and latest atomic snapshot, with workflow run IDs, phases and node progress. Internal workflow state is not served. |
| `GET /jobs/:id/recovery` | `ExecutionEvent[]` for persisted recovery events in this run. |
| `GET /jobs/:id/events` | SSE for the job's persisted run events. Returns `404` before a run ID exists. |

`current` reflects the last queue reconciliation, not a fresh GitHub query. Review the PR revision before using any patch. The API does not apply patches, merge, or push.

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
