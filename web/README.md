# Tywin console

React operator console for the local Tywin API, plus a loopback proxy that holds the API token. The browser only talks to the console server. The console server forwards `/api/*` to the Tywin API and adds `Authorization: Bearer <TYWIN_API_TOKEN>` itself, so the token never reaches the browser, the bundle or any log.

```
browser ──same-origin──▶ console server 127.0.0.1:4318 ──bearer──▶ Tywin API 127.0.0.1:4317
                         (static app + /api proxy)                 (npm run api, unchanged)
```

## Requirements

- Node.js 22.18 or later (`.nvmrc` in the repository root).
- `npm install` in the repository root and in `web/`.
- The same prerequisites as the CLI for real shifts: GitHub credentials (`GH_TOKEN`), the sibling checkout named in the policy, and Tirion. Browsing the console needs none of these.

## Start the complete application

From the repository root, once:

```sh
npm install
cd web && npm install && npm run build
```

Create a policy alias registry so the console can register repositories. The repository already has `stockroom.policy.json`, so a registry can be one line:

```sh
echo '{"stockroom":"./stockroom.policy.json"}' > ../tywin.policies.json
```

The registry is local operator configuration. Keep it out of commits.

Then start the API and the console together from `web/`:

```sh
export TYWIN_API_TOKEN="$(openssl rand -hex 32)"
export TYWIN_API_POLICIES="$PWD/../tywin.policies.json"
npm run stack          # API + console serving web/dist
# or
npm run stack:dev      # API + console with Vite hot reload
```

Open <http://127.0.0.1:4318>. `npm run stack` starts `node src/api-server.ts` from the repository root with your environment, waits for it to listen, then starts the console server. If something already listens on the API port, it reuses that API, which must use the same token. Ctrl-C stops both.

To run the two processes separately, start `npm run api` in the repository root and `npm start` (or `npm run dev`) in `web/`, each with the same `TYWIN_API_TOKEN`.

| Variable | Used by | Default | Purpose |
| --- | --- | --- | --- |
| `TYWIN_API_TOKEN` | API and console | required | Shared bearer token, 32–256 characters. Do not reuse a GitHub or provider token. |
| `TYWIN_API_POLICIES` | API | none | JSON file mapping policy aliases to policy files. Without it, registration returns `policy_not_found`. |
| `TYWIN_API_PORT` | API, `stack` | `4317` | Loopback port of the API. |
| `TYWIN_MANAGED_REPOSITORIES` | API, `stack` | `<state root>/tywin-repositories` | Operator-authorized directory for checkouts created by frontend onboarding. Must be outside `.tywin/`. `off` disables onboarding. |
| `TYWIN_STATE_ROOT` | `stack` | repository root | Directory whose `.tywin/` holds the queue, runs and shifts. The stack starts the API with this as its working directory and makes `TYWIN_API_POLICIES` and `TYWIN_PUBLICATION_CONFIG` absolute first. |
| `TYWIN_API_URL` | console | `http://127.0.0.1:4317` | API origin. Must be loopback `http`. |
| `TYWIN_WEB_PORT` | console | `4318` | Loopback port of the console. |
| `TYWIN_DISCORD_WEBHOOK_URL` | API only | none | Morning brief webhook. `npm run stack` removes it from the console process. See the root README. |
| `TYWIN_DISCORD_INCLUDE_REPOSITORIES` | API only | off | `true` authorizes sending repository names to that webhook. |

## Pages

| Page | Backend endpoints |
| --- | --- |
| Mission Control | `GET /shifts`, `/repositories`, `/jobs`, shift SSE, `POST /shifts`, `/stop`, `/resume` |
| Repositories | `GET /repositories`, `GET /policies` (approved policies and readiness), `POST /repositories` (alias registration), `/enable`, `/pause`, `/discover` (read-only GitHub PR discovery), latest SonarQube evidence via `GET /jobs/:id` |
| Pull Requests | `GET /jobs` with repository and status filters, current or historical |
| Repair Review | `GET /jobs/:id`, `/jobs/:id/diff`, findings, before/after tests, SonarQube evidence, `GET /jobs/:id/publication` (read-only, when the API serves it) |
| Agent Activity | shift or job SSE, formatted into timestamped lines |
| Time Machine | `GET /jobs/:id/checkpoints`, `/jobs/:id/recovery`, `/shifts/:id/recovery` |
| Morning Brief | `GET /shifts/:id/brief` (JSON view, JSON and Markdown downloads), `GET /shifts/:id/notifications` |
| Settings | Connection status, `GET /notifications` (read-only), repository enable/pause; everything else is server configuration |

The console does not apply patches, merge, push or run commands. Repair Review shows publication and merge state from `GET /api/jobs/:id/publication`: eligibility, the exact revision and patch SHA-256 an approval would bind (the digest is recomputed in the browser from the diff on screen and compared), required CI and SonarQube checks, and the recorded publish and merge outcomes. It offers no publish or merge button. The [human-approved publication API](../docs/local-api.md#human-approved-publication) accepts write approvals only from a direct operator client with the separate `X-Tywin-Approval` secret, which this proxy never forwards; the API also refuses any write that carries an `Origin` or `Sec-Fetch-Site` header. Operator commands: [docs/operator-publication.md](../docs/operator-publication.md). When publication is not configured on the API (`503 publication_disabled`), Repair Review says so; an API without the routes (`404 not_found`) is shown as not available.

## Operating shifts from the console

1. **Repositories → Connect a GitHub repository:** paste `https://github.com/owner/repo` (or `owner/repo`). The API checks access with its own GitHub token, clones into its managed directory without a working tree and reads committed npm configuration only. Review the suggested policy (source folders, Vitest scripts, offline install, loopback, model limits 1 × 1 by default), confirm, and the repository is registered and its PRs discovered. See [docs/judges.md](../docs/judges.md).
   **Advanced:** pick one of the operator-approved policies listed from `TYWIN_API_POLICIES`. Each shows its readiness (policy file valid, local checkout, GitHub origin, test scripts and lockfile committed at the policy revision) and whether it is already registered. Only ready, unregistered policies can be added. Adding registers the repository under the origin name and immediately discovers its open pull requests. **Discover PRs** re-reads them later. Discovery is read-only and runs no job. Pause or enable each repository independently; paused repositories are skipped by discovery and shifts.
2. **Mission Control → Start shift:** choose repositories, pin exact revisions (**Refresh from GitHub** re-reads them), set the window, discovery interval, job timeout, job and retry limits and the model-request budget. Only `queued` revisions can be pinned; already processed revisions are listed but cannot be selected, because the scheduler never runs them again.
3. The API runs the real scheduler (`createShift`) and the external Omega workflow in its own process. Closing or refreshing the browser does not affect it. Stopping the stack (Ctrl-C) or the API does stop it; resume it later from Mission Control under its original deadline and budget.
4. **Stop** records a cooperative stop and **Resume** asks for confirmation. A second shift is refused with `shift_scheduler_busy` while one holds the scheduler lock, including a shift started by the CLI.

## Shift authorization

Start shift defaults to **exact revisions**: pick current, same-repository pull requests and the console sends `authorizedPullRequests` with their full base and head SHAs. Nothing selected is a monitoring-only shift. If a pinned PR moves, the scheduler records `pr.revision_rejected` (`pr_revision_changed`) and does not run it. **Any current revision** omits the field and is labelled as unpinned. Resume asks for confirmation, because it continues paid work under the original budget.

## How the console presents evidence

- **Activity terminal.** Lines are formatted from persisted `ExecutionEvent` records (scheduler, workflow, checkpoint, specialist, model budget, recovery). The terminal header says this is not raw shell output. Every untrusted value has control characters removed before it is written to xterm.js.
- **`not_observed_here`.** This means the API process serving the console did not start or resume the shift. The console labels it "Not running in this server" and does not call it interrupted. An interruption is shown only when the recovery endpoints return a recorded `job.interrupted`, `*_indeterminate` settlement, `shift.recovered`, `job.recovered` or `run.resuming` event.
- **SonarQube.** Baseline analysis (`current`, `stale`, `unavailable`, `unknown`) is shown separately from repaired-candidate verification. Candidates are never analyzed, so a repair is shown as test-verified and not quality-gate verified. Stale or unknown analyses show no findings and label their gate as belonging to another revision.
- **Notifications.** Settings shows only whether a destination is configured. Morning Brief shows the recorded delivery and each attempt; `ambiguous` means the message may or may not have been posted. There is no resend button.
- **Empty states.** When the API has no shift, run, diff or brief yet, the console shows the empty or `404` state. It never substitutes sample data.

## Proxy security

The console server (`server/proxy.ts`):

- binds `127.0.0.1` only and forwards only to a loopback `http` API origin;
- rejects any request whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>` (DNS rebinding);
- rejects a foreign `Origin` and any `Sec-Fetch-Site` other than `same-origin` or `none`;
- requires a same-origin `Origin` and an `X-Tywin-Console: 1` header on every `POST`, which a cross-site page cannot send without a CORS preflight the server never approves;
- forwards only `Accept`, `Content-Type` and `Last-Event-ID`, strips browser cookies and credentials, caps request bodies at 32 KiB, and passes SSE through without buffering;
- removes `TYWIN_API_TOKEN` from its own environment after reading it, so Vite and plugins do not inherit it;
- sends a strict CSP (`script-src 'self'` in production), `X-Frame-Options: DENY`, `no-referrer` and `nosniff`.

## Checks

```sh
npm run typecheck   # tsc over src, server and tests
npm test            # unit, proxy/server integration (real Tywin API over loopback), UI
npm run build       # typecheck + production build to web/dist
npm run check       # all three
```

The server tests start the real `createApi` from `../src/api.ts` with a stubbed queue and scheduler, so they need no GitHub access or model calls.
