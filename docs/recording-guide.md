# Recording guide: a three-minute Tywin demo

Everything runs from `~/projects/tywin-ai`. Each recording session uses one terminal for `npm start` or `npm run history`. Only one Tywin runs at a time; stop it with Ctrl-C before starting another.

**Total cost of the live parts:** 6 model requests through your Tirion provider (3 for the shift, 3 for the recovery demo). Nothing below writes to GitHub except the Approve & Commit step, and you do that yourself.

**Before you record:** GitHub must be reachable (check with `curl -sI https://api.github.com | head -1`). Close any terminal or window that shows `~/.config/tywin/`, tokens or the publication file. Never put `cat ~/.config/tywin/api-token` on screen.

## Footage priority

| | Clip | Why |
| --- | --- | --- |
| **Essential** | 1. Six-hour overnight run and Morning Brief | Proves autonomous overnight operation with real results |
| **Essential** | 2. Pull-the-plug recovery | The mandatory live Omega checkpoint and resume test |
| **Essential** | 3. Live shift: authorize PRs, watch specialists, verified diff | Shows the product working end to end |
| **Essential** | 4. Approve & Commit to GitHub, then the updated PR | Shows the human-approved last step |
| **Essential** | 5. SonarQube Cloud quality gate | Required quality evidence |
| Optional | 6. Connecting a repository | Nice, but the result is already visible in clip 3 |
| Optional | 7. Multi-repository filters, PR detail drawer, Time Machine on the overnight run, Print brief | Good B-roll for cutaways |
| Unnecessary | Offline/error states, Settings, advanced policies, installing, running tests, onboarding internals | Low value in three minutes |

Suggested edit order for the final video (about 3:00): 1 (0:25) → 3 (0:50) → 2 (0:45) → 4 (0:30) → 5 (0:10), with 6 and 7 as short cutaways if time allows.

---

## Clip 1: the six-hour overnight run (free)

```sh
cd ~/projects/tywin-ai
npm run history
```

Open http://127.0.0.1:4318. The console shows a fresh read-only copy of the genuine overnight run, and nothing else.

1. **Mission Control**: the ended six-hour shift, 6 PRs, 5 verified repairs. Then **Morning Brief**. Hold on the headline: 6 h 15 min, 5 verified repairs, 55 failing tests eliminated, 15 of 18 model requests.
2. Scroll to the Stockroom PR list. Expand one PR to show before → after tests and the specialist summaries.
3. **Repairs** → PR #1. Show the verification strip (Local validation: Passed, Reviewer: Approved), 14 failing → 0 failing, then the diff.
4. **Activity**. Scroll the terminal: discovery polls every 5 minutes through the night. The panel is labelled *recorded history*, which is correct; this is not live.

Don't click Start shift in this mode. Ctrl-C when done.

## Clip 3: a live shift across both repositories

This uses your fresh demo workspace: Stockroom and Dispatch connected, 11 PRs queued, no repairs.

**Prepare once (for clip 4):** Approve & Commit changes a PR branch on GitHub. To keep the original demo PRs untouched for judges, give the commit its own PR. In Terminal:

```sh
cd ~/projects/dispatch
git fetch origin
git push origin origin/demo/priority-sort-regression:refs/heads/showcase/priority-sort
```

On GitHub, open a PR in `varunchauhan12/dispatch` from `showcase/priority-sort` into `main`, titled "Simplify the task comparator (Approve & Commit showcase)". It has the same regression as PR #2 (4 of 70 tests fail). Note its PR number; this guide calls it **#6**.

Now record:

```sh
cd ~/projects/tywin-ai
npm start
```

1. **Repositories**: both repositories are connected. Click **Discover PRs** on Dispatch; it now reports 6 PRs.
2. **Pull Requests**: show 12 revisions across both repositories. Filter **Repository → varunchauhan12/dispatch**, then back to all. Click a row to show the exact base and head SHAs in the drawer.
3. **Mission Control → Start shift**:
   - Repositories: keep both.
   - Revisions: tick **Dispatch #6** (the showcase PR) and **Stockroom #6** (healthy, costs no model call). The header shows *2 revisions selected*.
   - Point at **Select all eligible**, but don't use it; that would authorize every PR.
   - Limits: duration `900`, model request budget `3`, max jobs `2`.
   - Review the summary ("This starts real work…"), then **Start shift**.
4. Mission Control shows the live timer, the AI Loading steps and the live terminal. Switch to **Activity** and record:
   - Investigator, then Repair Engineer, then Reviewer, each starting and finishing in the Specialists panel;
   - new terminal lines animating in below the *recorded history* divider.
5. When Dispatch #6 settles (about a minute), open **Repairs → Dispatch #6**: 4 failing → 0 failing, *All 4 failures eliminated*, then expand one failing test to show its recorded stack trace, then scroll to the verified diff.
6. Stockroom #6 settles as **Healthy** without any specialist.

Leave Tywin running for clip 4, or stop it with Ctrl-C and restart it with the publication config there.

## Clip 2: pull the plug (mandatory)

This uses the prepared recovery demonstration: a separate workspace holding Stockroom PR #1, queued, with a 1 × 1 model budget. It holds the worker right after the Investigator's checkpoint so you can kill it on camera, then resumes the same Omega run.

**Terminal A (observer):**

```sh
cd ~/projects/tywin-ai
unset TYWIN_PUBLICATION_CONFIG TYWIN_DISCORD_WEBHOOK_URL GH_TOKEN GITHUB_TOKEN
TYWIN_STATE_ROOT=~/projects/tywin-ai/.tywin/recovery-demo-f55a582 npm start
```

Open these in the browser; they fill in once the job starts:
- http://127.0.0.1:4318/activity?job=1
- http://127.0.0.1:4318/time-machine?job=1

**Terminal B (recorder).** Use a normal interactive Terminal window, not a redirected shell:

```sh
cd ~/projects/tywin-ai
unset TYWIN_PUBLICATION_CONFIG TYWIN_DISCORD_WEBHOOK_URL GH_TOKEN GITHUB_TOKEN
node src/recovery-demo.ts start
```

Record in this order:

1. **Before the kill.** Activity shows baseline tests, then the Investigator starting and finishing. Terminal B prints the real worker PID and then holds: *Worker held after Investigator…*
2. **The boundary.** In Time Machine, select the latest checkpoint: `investigate` completed and `repair` next.
3. **Pull the plug.** Press **Enter** in Terminal B. It sends `SIGKILL` to that worker and prints `termination.json` with `"signal": "SIGKILL"`. Activity stops mid-workflow.
4. **Resume:**
   ```sh
   node src/recovery-demo.ts resume
   ```
   Activity shows `run.resuming`, then only the Repair Engineer and Reviewer. The Investigator is not called again. Time Machine shows the resume marker in the same run.
5. **Result.** Open http://127.0.0.1:4318/repairs/1. Expected: 14 failing → 0 and a verified diff, the same as the overnight result for this PR.

If the job fails for any reason (provider error, reviewer rejection), show the real outcome and stop. Each step can run only once; don't retry.

Afterwards, verify and export the evidence. This is safe to record but isn't needed in the video:

```sh
DEMO=~/projects/tywin-ai/.tywin/recovery-demo-f55a582
RUN=$(jq -er .checkpoint.runId "$DEMO/termination.json")
python3 scripts/export-evidence.py "$DEMO" runs/2026-12-23-stockroom-pr1-recovery --run "$RUN" --receipts
```

The complete verification queries are in [recovery-demo.md](recovery-demo.md#4-verify-and-preserve-the-real-record).

## Clip 4: Approve & Commit to GitHub

**One-time setup (don't record).** Create two fine-grained GitHub tokens, limited to `varunchauhan12/dispatch` only:
- **read**: Metadata: read, Contents: read, Pull requests: read;
- **publish**: Contents: read and write.

Then create the private config. The operator secret is generated without being printed; you paste the two tokens in the editor:

```sh
umask 077; mkdir -p ~/.config/tywin
python3 - <<'EOF'
import json, os, secrets
path = os.path.expanduser('~/.config/tywin/publication.json')
config = {"operatorSecret": secrets.token_hex(32),
          "credentials": {"read": "PASTE_READ_TOKEN", "publish": "PASTE_PUBLISH_TOKEN"},
          "repositories": [{"name": "varunchauhan12/dispatch", "repositoryId": 1507222285,
                            "baseRef": "main", "headPrefix": "showcase/"}]}
fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
with os.fdopen(fd, 'w') as file: json.dump(config, file, indent=2)
EOF
nano ~/.config/tywin/publication.json
```

Only branches starting with `showcase/` can receive a commit, and the merge endpoint stays disabled.

**Record:**

1. Start Tywin with publication enabled, in Terminal A:
   ```sh
   cd ~/projects/tywin-ai
   TYWIN_PUBLICATION_CONFIG=~/.config/tywin/publication.json npm start
   ```
2. **Repairs → Dispatch #6 → Publication and merge.** Click **Approve & Commit**. Show the dialog: repository, PR, target branch `showcase/priority-sort`, full SHAs, patch digest and exact diff. Click **Download approval file**.
3. In Terminal B. Keep the export lines off screen, or type them before you start recording:
   ```sh
   cd ~/projects/tywin-ai
   export TYWIN_API_TOKEN="$(cat ~/.config/tywin/api-token)"
   export TYWIN_PUBLICATION_CONFIG=~/.config/tywin/publication.json
   npm run approve-commit -- ~/Downloads/tywin-job-<id>-approval.json     # the file you just downloaded
   ```
   Record the printed target and SHAs, then type the exact phrase it asks for, for example `COMMIT varunchauhan12/dispatch#6`. It prints the commit SHA and a GitHub link.
4. Back in Repair Review, click **Refresh publication status**, then **View on GitHub**.
5. On GitHub, show the PR's new commit by Tywin and its checks running or passed. Don't merge on camera unless you want to; merging is manual and optional.

If the terminal says the result is unknown, don't run it again; check the PR on GitHub first.

## Clip 5: SonarQube Cloud (free)

Open https://sonarcloud.io/project/overview?id=varunchauhan12_tywin-ai. Record the **Passed** quality gate on `main`, then the Issues and Coverage tabs. This is the project's own analysis with the unchanged Sonar way gate.

## Clip 6: connecting a repository (optional, free)

Use a scratch workspace so your demo workspace stays as it is:

```sh
cd ~/projects/tywin-ai
TYWIN_STATE_ROOT=~/tywin-recording-scratch npm start
```

**Repositories → Try Stockroom.** Record the read-only inspection (revision, editable folders, test scripts, dependencies), tick **Allow loopback network during tests**, then **Review and approve → Approve and register**. *GitHub reports 6 open pull requests.* Then paste `https://github.com/varunchauhan12/dispatch` and **Inspect** to show a second repository. Delete `~/tywin-recording-scratch` afterwards if you like.

## Clip 7: B-roll (optional, free)

From `npm run history` or `npm start`:
- **Pull Requests**: status summary, repository and status filters, *Include historical*, the detail drawer.
- **Time Machine**: the overnight PR #1 checkpoint timeline; drag the scrubber.
- **Morning Brief → Print**.
- **Mission Control** at a narrow window width.
