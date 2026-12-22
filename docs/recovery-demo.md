# Record a genuine Omega checkpoint recovery

This is one supervised **queue job**, not a second Night Shift. Use the integration worktree based on `f55a582` and the existing reviewed Stockroom PR #1. The six-hour run, its database and its dashboard snapshot are not involved. The recorder is an operator-only entrypoint; the scheduler, API and autonomous repair path do not load it. The worker uses the production repair engine, confinement and validation, not test doubles. GitHub is read-only. **Preparation is safe before approval; do not run `start` or `resume` without explicit approval.**

## 1. Use the isolated state

In each terminal, set the paths (adjust only the checkout locations for another machine):

```sh
APP=/Users/varunchauhan/projects/tywin-ai-integration
DEMO="$APP/.tywin/recovery-demo-f55a582"
cd "$APP"
```

If `$DEMO/selection.json` does not exist and the demo directory has never been created, prepare it once. This registers only in `$DEMO/.tywin/queue.sqlite`, discovers live GitHub PRs, and selects #1 only if the repository ID, base and head match. It does not install or run repository code. It refuses a pre-existing state directory instead of overwriting evidence.

```sh
umask 077
node src/recovery-demo.ts prepare ../tywin-demo-app
jq . "$DEMO/selection.json"
```

Expected base `04228d9044e771b03c7bdcf4853c5d055b0f8b0f`; head `a2aa7e1c44708f2b0a4253decd523998e6a764ad`. If either revision has moved, stop. Do not update the pins opportunistically or retry in the overnight state. Preserve any partial preparation for diagnosis; use a fresh worktree for a distinct future attempt.

From a normal macOS terminal, with Node ≥22.18, npm, Tirion and `jq` on PATH, verify that the normal runtime can create a Seatbelt sandbox and that the selected economy provider is signed in. The doctor command below does not request a live model probe. Confirm the pinned lockfile is cached for `npm ci --offline --ignore-scripts`; missing dependencies and denied loopback must be resolved before live execution. The policy permits only the registered `test` script, the original edit scope and required loopback. The economy ceiling is **one attempt × one request for each of three specialists**; it is not a dollar cap. No retry or replay should consume another request.

```sh
node --version
/usr/bin/sandbox-exec -p '(version 1) (allow default)' /usr/bin/true
tirion doctor --only provider --no-update-check --no-repo-profile
```

## 2. Start an independent observer (no model calls)

Use a second terminal. Confirm neither alternate port is already listening (the stack can otherwise reuse a different API). This uses Vite middleware in the integration worktree without rebuilding or overwriting any recorded dashboard bundle. Never click the console's Start Shift or publication actions for this demo.

```sh
netstat -an -p tcp | awk '$NF == "LISTEN" && $4 ~ /[.:](4417|4418)$/ {print}'
# Proceed only if the command above printed no listeners.
unset TYWIN_DISCORD_WEBHOOK_URL TYWIN_DISCORD_INCLUDE_REPOSITORIES
unset TYWIN_API_POLICIES TYWIN_PUBLICATION_CONFIG TYWIN_MANAGED_REPOSITORIES TYWIN_API_URL
unset GH_TOKEN GITHUB_TOKEN
export TYWIN_API_TOKEN="$(openssl rand -hex 32)"
TYWIN_STATE_ROOT="$DEMO" TYWIN_API_PORT=4417 TYWIN_WEB_PORT=4418 node web/server/stack.ts --dev
```

In the recording, keep the **stack's state-root line** visible briefly. It must point to the dedicated demo directory. Job IDs are local to each queue; use `JOB=$(jq -er .id "$DEMO/selection.json")` and substitute it in these URLs:

- Agent Activity: `http://127.0.0.1:4418/activity?job=<JOB>` (live job SSE, `/api/jobs/<JOB>/events` through the console proxy).
- Time Machine: `http://127.0.0.1:4418/time-machine?job=<JOB>` (checkpoint timeline and run recovery log; select the checkpoint with `investigate` completed and `repair` next).
- Repair Review: `http://127.0.0.1:4418/repairs/<JOB>` (baseline and validation tests, specialist roles and verified diff once available).

The job URL may initially report no run. Refresh after the queue claims the job. The API and console remain up when the separate worker dies. Time Machine may count execution segments differently from the stable Tywin run ID; use `run.resuming` and its exact saved checkpoint as the proof rather than counting UI labels. This queue demonstration has no shift ID. The genuine `SIGKILL` receipt comes from the process supervisor, not from a manufactured scheduler event.

## 3. Start, interrupt, then resume — after explicit approval

Use a normal, interactive terminal in `$APP`; do not redirect stdin. If recording tool output, do not show secrets or raw handoffs.

```sh
unset TYWIN_DISCORD_WEBHOOK_URL TYWIN_DISCORD_INCLUDE_REPOSITORIES TYWIN_PUBLICATION_CONFIG
unset GH_TOKEN GITHUB_TOKEN
node src/recovery-demo.ts start
```

1. **Before interruption:** Record Agent Activity showing the baseline and Investigator starting, then Investigator finishing. The parent prints the actual child PID, job ID and Tywin run ID. The hook holds the worker only after the investigator handoff, the Omega checkpoint and its workflow event have been saved. No Repair Engineer model has started at this point.
2. **At the boundary:** Record the `boundary.json` values printed by the supervisor and select that checkpoint in Time Machine. Confirm `investigate` is completed and `repair` is next. The hold is intentional so recording does not depend on winning a race. The crash is not simulated: **press Enter in the recorder terminal** to send `SIGKILL` to that actual worker process. Do not use Ctrl-C, stop the stack, or kill Tirion. The parent waits for the OS-reported exit and prints and saves `termination.json`.
3. **Before resume:** Show the worker exited by `SIGKILL`, the persisted checkpoint is still present, and the queue job retains the same run ID. The dashboard may surface `interrupted` when the API next reconciles the dead worker claim. No queue, manifest or journal is copied back into the demo.

```sh
JOB=$(jq -er .id "$DEMO/selection.json")
RUN=$(jq -er .checkpoint.runId "$DEMO/termination.json")
EVIDENCE="$DEMO/.tywin/$RUN"
jq -e 'select(.operatorRequested and .signal == "SIGKILL" and .exitCode == null)' "$DEMO/termination.json"
jq '{runId,workflowRunId,id:.checkpoint.id,at:.checkpoint.createdAt,completed:.checkpoint.completedNodeIds,next:.checkpoint.nextNodeIds}' "$EVIDENCE/checkpoint.json"
node src/recovery-demo.ts resume
```

4. **After resume:** Show `run.resuming`, the Repair Engineer and Reviewer starting, and deterministic validation. In Repair Review show failing baseline → passing validation with unchanged test inventory, and the unapplied diff. The recorder permits one resume and refuses a different or advanced checkpoint. If the job fails (including provider/setup errors, reviewer rejection, or validation failure), show the actual outcome and stop. Do not replay an indeterminate model call or label a failure a success.

## 4. Verify and preserve the real record

Run this after the resume exits. A successful signal receipt is not by itself proof of successful repair. The checks below compare the stable run ID, original Omega workflow run ID, interrupted checkpoint, resume event, specialist starts before and after resume, and final result:

```sh
jq -e --slurpfile killed "$DEMO/termination.json" --slurpfile manifest "$EVIDENCE/run.json" -s '
  $killed[0].checkpoint as $saved | $manifest[0] as $identity |
  map(select(.kind == "run.resuming")) as $resumes |
  map(select(.kind == "agent.attempt.started" or .kind == "run.resuming")) as $sequence |
  $identity.runId == $saved.runId and $identity.originalWorkflowRunId == $saved.workflowRunId and
  ($resumes | length) == 1 and $resumes[0].runId == $saved.runId and
  $resumes[0].workflowRunId == $saved.workflowRunId and $resumes[0].checkpointId == $saved.checkpointId and
  ($sequence | map(.role // .kind)) == ["investigator","run.resuming","repair_engineer","reviewer"] and
  all($sequence[]; .runId == $saved.runId and (if .kind == "agent.attempt.started" then .attempt == 1 else true end))
' "$EVIDENCE/events.jsonl"
jq -e --arg run "$RUN" --arg head "$(jq -er .headSha "$DEMO/selection.json")" '
  .runId == $run and .commit == $head and .outcome == "repair_validated" and .diff == "repair.diff" and
  .modelLimits.attemptsPerRole == 1 and .modelLimits.requestsPerAttempt == 1 and
  any(.baseline[]; .status == "failed") and (.validation | length > 0 and all(.[]; .status == "passed")) and
  ([.baseline[] | [.script,.inventory,.total]] == [.validation[] | [.script,.inventory,.total]])
' "$EVIDENCE/report.json" && test -s "$EVIDENCE/repair.diff"
```

Keep the private demo state intact until reviewed: retain the queue, `run.json`, `checkpoint.json`, `checkpoints.jsonl`, `tool-journal.sqlite` (and any sidecars), `events.jsonl`, baseline/validation results, `report.json`, diff, handoffs and supervisor receipts (`boundary.json`, `termination.json`, `resume-exit.json`). Do not copy an open SQLite DB by itself. Preserve your screen recording with the actual timestamps. **Retention is not publication:** do not put raw checkpoints, journals, credentials, diagnostics, handoffs, state DBs, paths or unreviewed diffs under `runs/`. For later public review, export a minimal projection of the real evidence (timestamps unchanged) into a private staging folder first:

```sh
mkdir "$DEMO/public-review"
jq '{timestamp,pid,checkpoint,operatorRequested,exitCode,signal}' "$DEMO/termination.json" > "$DEMO/public-review/termination.json"
jq -c 'select(.kind == "workflow.checkpointed" or .kind == "run.resuming" or .kind == "agent.attempt.started" or .kind == "agent.attempt.finished" or .kind == "external.result") |
  {timestamp,kind,runId,workflowRunId,nodeId,checkpointId,role,attempt,status,outcome}' "$EVIDENCE/events.jsonl" > "$DEMO/public-review/recovery-events.jsonl"
jq '{runId,originalWorkflowRunId,commit,outcome,modelLimits,baseline:[.baseline[] | {script,status,total,failed}],validation:[.validation[] | {script,status,total,failed}]}' \
  "$EVIDENCE/report.json" > "$DEMO/public-review/result.json"
```

Review exported files and footage before adding anything to `runs/`. Include the source revision, PR base and head, real interruption receipt, checkpoint ID and same-run resume sequence. Do not claim the candidate was analyzed by SonarQube or that provider billing was independently measured. The reproducible no-cost test (`npm test -- test/queue.test.ts -t 'after investigate'`) kills a real worker using local fixture specialists; it verifies recovery mechanics, **not** the live Stockroom result.
