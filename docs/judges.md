# Tywin judge guide

Tywin is a local Night Shift agent for pull requests. You connect GitHub repositories, authorize exact PR revisions, and start a shift. For each authorized revision Tywin runs the repository's own tests in a macOS sandbox. When they fail, three Tirion specialists (Investigator, Repair Engineer, Reviewer) propose a patch, and Tywin re-runs the original tests to validate it. In the morning you review validated, unapplied patches. You can then approve one GitHub commit from your own terminal and merge the PR yourself on GitHub.

| Repository | What it is |
| --- | --- |
| [varunchauhan12/tywin-ai](https://github.com/varunchauhan12/tywin-ai) | Tywin: API, scheduler, Omega workflow, Tirion specialists and console |
| [varunchauhan12/stockroom](https://github.com/varunchauhan12/stockroom) | Demo: inventory app (Node.js backend, React frontend), 133 Vitest tests, 6 open PRs: 5 regressions, 1 clean feature |
| [varunchauhan12/dispatch](https://github.com/varunchauhan12/dispatch) | Demo: in-memory task tracker with a REST API, 70 Vitest tests, 5 open PRs: 3 regressions, 2 healthy features |

**You need no write access to any of these repositories** to discover PRs, analyse them or generate local repair patches. Tywin only reads them. Publishing a commit needs write access to a repository you control (section 8).

**The path:** prerequisites → install → launch → connect Stockroom and Dispatch → select PRs and authorize a shift → review repairs → optionally approve a commit → merge manually on GitHub.

## 1. Prerequisites

| Need | Check |
| --- | --- |
| macOS. Runs are confined with the built-in Seatbelt sandbox. Linux and Windows are not supported. | `/usr/bin/sandbox-exec -p '(version 1) (allow default)' /usr/bin/true && echo ok` |
| Node.js 22.18 or later (tested with 22.18.0) and npm (tested with 10.9) | `node -v && npm -v` |
| git | `git --version` |
| Tirion CLI, signed in. Only shifts that repair something need it; installing, connecting and discovering do not. | `tirion auth login`, then `tirion doctor --only provider --no-update-check` |

Run the sandbox check from a normal Terminal window, not inside another sandboxed tool. If confinement is unavailable, a shift fails safely without running tests.

## 2. Install and launch

```sh
git clone https://github.com/varunchauhan12/tywin-ai.git
cd tywin-ai
npm ci
npm ci --prefix web
npm run build --prefix web
```

Launch from the same folder. Each state root is an independent Tywin installation: its repositories, queue, shifts and evidence.

```sh
export TYWIN_API_TOKEN="$(openssl rand -hex 32)"     # local console-to-API secret, new per launch is fine
mkdir -p ~/tywin-state && export TYWIN_STATE_ROOT=~/tywin-state
npm run stack --prefix web
```

Open **http://127.0.0.1:4318**. Ctrl-C stops Tywin. Running the same commands again restores everything from `~/tywin-state`. Both the API (port 4317) and the console (port 4318) listen on loopback only.

If something else already listens on port 4317, the stack reuses it instead of starting a new API. Stop any older Tywin first: `lsof -nP -iTCP:4317 -sTCP:LISTEN`.

### Let Tirion do it

Paste this prompt into Tirion from an empty folder to install Tywin, launch it, and connect both demo repositories. It never starts a shift, never calls a model on your behalf and never writes to GitHub.

```text
Install and launch Tywin AI locally, then connect its two public demo repositories. Work in the current folder.

Rules: do not start a shift, do not run repairs, do not call any model through Tywin, do not write to GitHub,
do not print or echo secrets. Stop and report if any check fails.

1. Check macOS, Node.js >= 22.18, npm and git. Run:
   /usr/bin/sandbox-exec -p '(version 1) (allow default)' /usr/bin/true && echo sandbox-ok
2. git clone https://github.com/varunchauhan12/tywin-ai.git && cd tywin-ai
   npm ci && npm ci --prefix web && npm run build --prefix web
3. Confirm nothing listens on 127.0.0.1:4317 or :4318 (lsof -nP -iTCP:4317 -iTCP:4318 -sTCP:LISTEN).
4. Create a private token file and state root, then start the stack in the background:
   umask 077; openssl rand -hex 32 > ~/.tywin-token; mkdir -p ~/tywin-state
   TYWIN_API_TOKEN="$(cat ~/.tywin-token)" TYWIN_STATE_ROOT=~/tywin-state nohup npm run stack --prefix web > ~/tywin-stack.log 2>&1 &
   Wait until ~/tywin-stack.log contains "Tywin console on http://127.0.0.1:4318".
5. Connect each repository through Tywin's onboarding API, exactly as the console does. For each URL below,
   POST {"repository":"<url>"} to http://127.0.0.1:4317/api/onboarding/inspect with header
   "Authorization: Bearer $(cat ~/.tywin-token)". Show me the returned revision, editableCandidates,
   testScripts, dependencies, problems and warnings. If dependencies.missing > 0, run
   TYWIN_STATE_ROOT=~/tywin-state npm run prepare-dependencies -- <owner/repo> and inspect again.
   Then POST to /api/onboarding/approve with exactly these keys:
   repository, revision (from the inspection), editable, tests, install, loopback, testTimeoutSeconds, model.
   - https://github.com/varunchauhan12/stockroom: editable ["backend/src/","frontend/src/","shared/src/"],
     tests ["test"], install true, loopback true, testTimeoutSeconds 90,
     model {"attemptsPerRole":1,"requestsPerAttempt":1,"timeoutSeconds":45}
   - https://github.com/varunchauhan12/dispatch: editable ["src/"], tests ["test"], install true,
     loopback false, testTimeoutSeconds 90, model {"attemptsPerRole":1,"requestsPerAttempt":1,"timeoutSeconds":45}
6. GET /api/jobs and report the number of current PR revisions per repository (expected 6 and 5, all queued).
7. Tell me to open http://127.0.0.1:4318 and that I choose which PRs a shift may repair.
```

### Credentials

- **No GitHub token is needed for the demo repositories.** They are public. Without a token GitHub allows 60 API requests per hour per IP address. Connecting a repository uses a few; each discovery poll of one repository uses two, so a shift polling every 5 minutes uses about 24 per hour per repository.
- **For private repositories or faster polling, use a read-only token.** Create a fine-grained token with *Metadata: read*, *Contents: read* and *Pull requests: read*, limited to the repositories you'll connect. Export it in the launch terminal without echoing it: `read -rs 'GH_TOKEN?Read-only GitHub token: '; export GH_TOKEN`. Tywin keeps it in the API process only. The console process never receives it, the browser never sees it, and it is not written to disk or logs. Never put a token inside a repository URL; Tywin rejects such URLs.
- **`TYWIN_API_TOKEN` is local only.** The console server injects it into proxied requests. It is not in the browser bundle. Do not reuse a GitHub, Sonar or model provider token for it; the API refuses a value equal to `GH_TOKEN`.
- **Model calls use your own Tirion account** and its configured provider and spending controls. Tywin also enforces a per-shift model-request ceiling.
- **Publication is a separate, opt-in credential** (section 8). Without it, the API cannot write to GitHub at all.

## 3. Connect Stockroom and Dispatch

1. **Repositories → Try Stockroom.** Tywin checks GitHub access and downloads the repository into `~/tywin-state/tywin-repositories/`. It then reads the committed configuration. Nothing from the repository runs during onboarding: no install, no scripts, no hooks. The connection is a read-only inspection, not a GitHub OAuth grant.
2. **Check readiness.** The review shows the revision (`main @ 04228d90`), npm with lockfile v3, how many locked dependencies are in your npm cache, the editable folders (`backend/src/`, `frontend/src/`, `shared/src/`) and the supported test scripts, with `npm run test` selected.
3. **Prepare dependencies if asked** (see below).
4. **Approve.** Stockroom's tests start a local server, so tick **Allow loopback network during tests**. Leave the model limits at 1 attempt × 1 request per specialist. Click **Review and approve**, then **Approve and register**. Tywin saves the policy privately, registers Stockroom and discovers its 6 PRs.
5. **Dispatch.** Paste `https://github.com/varunchauhan12/dispatch` into **Connect a GitHub repository**, then click **Inspect**. The review shows `main @ 40ac1c45`, the editable folder `src/` and `npm run test`. Leave loopback off; Dispatch's tests call the API in-process. Approve. Tywin discovers its 5 PRs.

You now have 2 repositories and 11 current PR revisions, all queued. Nothing has run.

| Dispatch PR | Kind | Expected baseline |
| --- | --- | --- |
| #1 `demo/status-transition-regression` | Regression: tasks can skip review | 7 of 70 tests fail |
| #2 `demo/priority-sort-regression` | Regression: `low` sorts before `medium` | 4 of 70 fail |
| #3 `demo/membership-permission-regression` | Regression: a pending invite acts as membership | 7 of 70 fail |
| #4 `feature/task-label-management` | Healthy feature, 8 new tests | 78 of 78 pass, no model call |
| #5 `feature/improved-task-search` | Healthy improvement, 7 new tests | 77 of 77 pass, no model call |

The regressions are intentional and documented in each PR. They are never merged. **Dispatch is an in-memory demonstration application, not a production authentication system**: its accounts are fictional and selected with an `X-Dispatch-User` header.

### Prepare dependencies

Runs install dependencies offline inside the sandbox, from your local npm cache. If the review reports missing dependencies, run this once from the `tywin-ai` folder, then inspect again:

```sh
TYWIN_STATE_ROOT=~/tywin-state npm run prepare-dependencies -- varunchauhan12/stockroom
TYWIN_STATE_ROOT=~/tywin-state npm run prepare-dependencies -- varunchauhan12/dispatch
```

It copies only the package manifests into a temporary folder and runs `npm ci --ignore-scripts` there. No repository code or install script runs. It reads the default branch's lockfile only; a PR that adds dependencies may stop at installation (`dependency_install_failed`).

## 4. Connect another repository

Paste `https://github.com/owner/repo` or `owner/repo` into **Repositories → Connect a GitHub repository → Inspect**. Private repositories need the read-only `GH_TOKEN` above. Then review readiness, prepare dependencies if asked, choose editable folders and test scripts, and approve.

The review only pre-ticks conventional source folders (`src/`, `lib/`, `app/`, `backend/src/`, `packages/x/src/` and similar). Other code folders are listed unticked; tick them only if specialists may edit them. Tests, configuration, scripts and build output are always protected.

### Supported projects

| Area | Supported |
| --- | --- |
| Platform | macOS with the Seatbelt sandbox |
| Runtime | JavaScript or TypeScript on Node.js 22.18+ |
| Package manager | npm, with `package.json` and `package-lock.json` (lockfile v2 or v3) committed at the repository root |
| Test runner | Vitest, locked in `package-lock.json`, run once by a root `test` or `test:<name>` script such as `vitest run` or `vitest run --project api`, with no shell operators |
| Dependencies | From `registry.npmjs.org` (or `registry.yarnpkg.com`) with integrity hashes |
| Size | At most 2,000 tracked files and 24 MB; no symlinks, submodules, or tracked `.env`, `.npmrc` or `node_modules` |
| Layouts | Root projects, `frontend/` and `backend/` folders under a root package, npm workspaces with a root lockfile |
| Pull requests | Same-repository branches only; heads from forks are never run |

Not supported: Yarn, pnpm or Bun; Jest, Mocha, Playwright or Cypress; projects with `package.json` only in a subfolder; non-JavaScript ecosystems; Linux and Windows; fork PRs.

## 5. Select PRs and authorize a shift

1. **Mission Control → Start shift** opens a four-step dialog.
2. **Repositories:** choose which registered repositories the shift covers.
3. **Revisions:** tick the PR revisions the shift may repair, or use **Select all eligible** per repository. The header shows how many revisions are selected. Each one is authorized by its full base and head SHA. If either moves on GitHub, the scheduler records `pr_revision_changed` and does not run it. **Refresh from GitHub** re-reads revisions first.
4. **Window and limits:** duration, model-request budget, max jobs, discovery interval, job timeout, retries. For a first run, one regression PR with a 15-minute window and a budget of 3 (3 specialists × 1 request) is enough.
5. **Review and authorize**, then **Start shift**.

With **no** revision selected, the button becomes **Start monitoring-only shift** and stays disabled until you tick the monitoring-only confirmation. Such a shift discovers and records revisions but repairs nothing. **Any current revision** mode authorizes every current and future same-repository revision and needs its own explicit confirmation. An empty selection never starts a repair shift.

Healthy revisions (Stockroom #6, Dispatch #4 and #5) end `already_passing` with no model call. Watch progress in **Activity**: events recorded before you opened the page are labelled as recorded history, and only new events animate in.

## 6. Review repairs

**Repairs → a job** shows:
- a verification strip that separates local test validation and the Reviewer's verdict from candidate SonarQube, publication and merge;
- before/after test results with exact test names, the unchanged test-inventory check, and each recorded failure's stack trace;
- the verified, unapplied diff per file, with copy and download;
- each specialist's handoff;
- baseline SonarQube evidence for the PR head, when configured. Tywin does not analyse the repaired candidate with SonarQube.

**Time Machine** shows each committed Omega checkpoint, run boundaries, and recorded interruption and resume events. **Morning Brief** is the shift report: duration, repositories, verified repairs, healthy revisions, failures eliminated, remaining work, model usage and time accounting. It has Print, Markdown and JSON exports and shows Discord delivery status.

## 7. Pull the plug

This proves recovery is real. It costs at most the model requests of the PRs you authorize.

1. Start a shift that authorizes two or three regression PRs (for example Stockroom #1–#3) with a budget of 3 per PR.
2. Watch **Activity**. At any moment, kill the API, which owns the scheduler and the running job, without letting it clean up:
   ```sh
   kill -9 "$(lsof -nP -t -iTCP:4317 -sTCP:LISTEN)"
   ```
   The console shows **API offline**. Stop the stack with Ctrl-C.
3. Relaunch with the same `TYWIN_STATE_ROOT` (section 2). **Mission Control** shows the unfinished shift; click **Resume**. It keeps the original deadline, budget and authorization, and the downtime is recorded separately.
4. **Time Machine → the interrupted job** shows its committed checkpoints and the recorded interruption and resume.

What you should see depends on where the kill landed, and Tywin reports it truthfully:

| Kill landed | After Resume |
| --- | --- |
| Between jobs, or during deterministic work (baseline tests, policy check, validation) | The job continues under the same run from its last committed Omega checkpoint. Specialists that already finished are not called again. |
| During a specialist's model call | That call is never replayed, because it may already have been charged. The job is marked **Needs review** and the shift moves on. |

Specialist calls take most of a job's wall time, so a hand-timed kill often lands in one. To see the second case turn into a successful same-run resume, the repository includes a no-cost test that kills a real worker process right after the investigate checkpoint, using local fixture specialists:

```sh
npm test -- test/queue.test.ts -t 'after investigate'
```

It checks that the resumed run records `run.resuming` at that checkpoint, runs only the Repair Engineer and Reviewer, and validates. A supervised, operator-only recording of the same boundary on Stockroom #1, which holds the real worker at the checkpoint so the kill can be timed, is described in [recovery-demo.md](recovery-demo.md).

## 8. Approve & Commit (optional, your own repository)

Shifts never publish, merge or apply patches. To publish one verified repair as a commit on its PR branch:

1. You need **write access** to the repository and a separate publication configuration: a read credential, a separate *Contents: write* credential scoped to that repository, an operator secret, and an allowlisted PR branch prefix. Create it outside every repository with mode `0600`, then start the API with `TYWIN_PUBLICATION_CONFIG` set. See [operator-publication.md](operator-publication.md).
2. In **Repairs**, open a current, verified repair and click **Approve & Commit**. Check the repository, PR, target branch, changed files, exact diff and full SHAs. **Download approval file**. The file contains no credentials and sends nothing.
3. In your own terminal, with `TYWIN_API_TOKEN` and `TYWIN_PUBLICATION_CONFIG` set to match the running API:
   ```sh
   npm run approve-commit -- "$HOME/Downloads/tywin-job-<id>-approval.json"
   ```
   It rechecks the job, live eligibility and exact patch digest, then asks you to type `COMMIT owner/repo#<pr>`. Anything else cancels.
4. Click **Refresh publication status** in Repair Review. The commit SHA links to **View on GitHub**.

The browser can never trigger a GitHub write: the console proxy never forwards the approval header, and the API refuses publication requests that carry browser origin headers. If the result is uncertain, do not run the command again; check GitHub first.

**Merging is manual.** Review the PR on GitHub, wait for its required checks, and merge it there. Tywin does not merge.

## 9. Integrations

- **SonarQube Cloud (optional):** add `"sonar": { "projectKey": "...", "branch": "..." }` to a policy, or run `npm run queue -- sonar owner/repo <projectKey> [branch]`. Public projects need no credential; for private ones set `TYWIN_SONAR_TOKEN` (Browse permission) in the API environment only. Sonar data is baseline evidence for the PR head; it never certifies a repaired candidate. Tywin's own CI runs the SonarQube Cloud scan with the unchanged Sonar way quality gate.
- **Discord (optional):** set `TYWIN_DISCORD_WEBHOOK_URL` in the launch terminal to post a short summary when a shift's brief is saved. The URL is a credential: the console process never receives it, and the UI shows only `Discord webhook ••••<last 4>`. Summaries contain counts and outcome codes only, never titles, code, diffs or test output. **Settings** shows the configuration status read-only.

## 10. Recorded evidence and new runs

The genuine six-hour economy Night Shift `shift-4fe6f915-2985-487c-ae16-dcadb0d9415d` ran from 01:06 to 07:21 on 22 December 2026 against Stockroom: 75 discovery polls, 15 of 18 model requests used, PRs #1–#5 `repair_validated` (55 failing tests eliminated) and PR #6 `already_passing`. Its evidence is on the developer's machine, not in Git, because it contains private test diagnostics and machine paths. Each state root is independent: a shift you start writes only to the state root you launched with, and nothing in the console is sample data. Empty pages mean that state root has no runs yet.

## 11. Troubleshooting

| Message | What to do |
| --- | --- |
| *Repository address not accepted* | Use `https://github.com/owner/repo` or `owner/repo`. SSH URLs, other hosts and URLs containing tokens are refused. |
| *GitHub access problem* (404, 401, 403, 429) | Check the spelling. For private repositories, or after hitting the hourly limit, relaunch with a read-only `GH_TOKEN`. |
| *API offline* | Relaunch `npm run stack --prefix web`. |
| *Unsupported project structure* | Each problem shows its fix. If the fix means changing the project, use a compatible repository. |
| *Missing dependency prerequisite* | Run `npm run prepare-dependencies -- owner/repo`, then inspect again. |
| A job ends `dependency_install_failed` or `test_results_unavailable` | Prepare dependencies. If the tests start a server, connect the repository with loopback allowed. |
| *Another shift holds the scheduler lock* | Only one shift runs at a time per state root. Stop it or wait. |

## Attribution and AI disclosure

- **UI components:** the console vendors MIT-licensed components from [Kokonut UI](https://kokonutui.com) (AI Loading, AI Tool Calls, AI Stack Trace) and [Cult UI](https://www.cult-ui.com) (Halo Tabs, Code Block, Terminal Animation, Timer, Agent Suggest Card Stack), adapted to Tywin's theme. Licenses and adaptations: [web/THIRD_PARTY_NOTICES.md](../web/THIRD_PARTY_NOTICES.md).
- **AI at runtime:** repairs are proposed by AI models through the Tirion CLI, orchestrated by Future AGI's Omega runtime (`@future-agi/omega-core`). Model output is untrusted: it can only return exact-text replacements in approved folders, a separate Reviewer must approve, and only a deterministic re-run of the original tests marks a repair validated. Tywin does not claim a repair is correct beyond those tests.
- **AI in development:** Tywin was built with AI coding agents (including Tirion and Kiro) working under the author's direction and review.
