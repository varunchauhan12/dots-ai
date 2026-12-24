# Dots AI

**Dots repairs failing pull requests while you sleep.** You connect GitHub repositories, choose exactly which PR revisions it may work on, and start a SLAY HACKS shift. For each authorized PR, Dots runs the repository's own tests in a macOS sandbox. When tests fail, three AI specialists (Investigator, Repair Engineer and Reviewer) propose a fix, and Dots re-runs the original tests to prove it. In the morning you get a Morning Report and verified, unapplied patches. You can approve a commit to the PR yourself, then merge it on GitHub.

![Dots Mission Control after a shift on Dispatch: 3 of 12 model requests, 2 verified repairs and the live execution log](docs/images/mission-control.png)

**▶ Demo video:** [Watch Dots on YouTube](https://youtu.be/cMOSwzp-acA) <!-- DEMO_VIDEO_URL -->

Dots is our submission to SLAY HACKS 2026. It was previously named Tywin, so the recorded runs in `runs/` and some internal names (such as `TYWIN_*` settings and `~/tywin-state`) still use the old name.

[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=varunchauhan12_tywin-ai&metric=alert_status)](https://sonarcloud.io/project/overview?id=varunchauhan12_tywin-ai)

## Two ways to evaluate Dots

| | Quick evaluation | Live evaluation |
| --- | --- | --- |
| What you do | Read the recorded results in your browser | Run Dots on your Mac against the public demo repositories |
| You need | Nothing | macOS, Node.js 22.18+, git and a signed-in [Tirion](docs/judges.md#1-prerequisites) CLI |
| Time | About 5 minutes | About 20 minutes |
| Model requests | None | Up to 3, from your own Tirion provider, for the walkthrough below |

No installation needed to inspect the recorded results. macOS and the Tirion CLI (with your own model provider) are required only to run live AI repairs.

### Quick evaluation (nothing to install)

1. **Watch the [demo video](https://youtu.be/cMOSwzp-acA).** It includes the pull-the-plug recovery.
2. **Open the six-hour results:** [SLAY HACKS shift overview](runs/2026-12-22-stockroom-six-hour-night-shift/). A real, unattended shift on [Stockroom](https://github.com/varunchauhan12/stockroom) from 01:06 to 07:21 IST on 22 December 2026.
3. **Read the Morning Report:**
   - [Executive Brief (PDF, 1 page)](runs/2026-12-22-stockroom-six-hour-night-shift/morning-brief.pdf): the 30-second summary.
   - [Engineering Report (PDF, 14 pages)](runs/2026-12-22-stockroom-six-hour-night-shift/engineering-report.pdf): every PR's root cause, validated diff, repaired tests and timings.
   - [Morning Brief (Markdown)](runs/2026-12-22-stockroom-six-hour-night-shift/MORNING-BRIEF.md): a quick read on GitHub.
4. **Check the run log:** the [original timestamped event log](runs/2026-12-22-stockroom-six-hour-night-shift/shifts/shift-4fe6f915-2985-487c-ae16-dcadb0d9415d/events.jsonl) of the six-hour shift, with every poll, dispatch, specialist attempt and result.
5. **Check recovery:** the [pull-the-plug demonstration](runs/2026-12-23-stockroom-pr1-pull-the-plug-recovery/). A worker was killed with `SIGKILL` mid-repair and resumed from its checkpoint. This was a separate, later test; the six-hour shift itself was not interrupted.
6. **Check code quality:** Dots' [SonarQube Cloud quality gate](https://sonarcloud.io/project/overview?id=varunchauhan12_tywin-ai) and the [CI runs](https://github.com/varunchauhan12/tywin-ai/actions) on every push to `main`.

All recorded evidence is indexed in [runs/README.md](runs/README.md), which also explains what was redacted and why.

### Live evaluation (your Mac, the public demo repositories)

You need macOS, Node.js 22.18 or later, git, and the Tirion CLI signed in with your own model provider (step 0). The Omega workflow libraries are npm dependencies that `npm run setup` installs automatically, so there is no separate Omega CLI to install. You do **not** need a GitHub token, an API key or any credential of ours: the demo repositories are public, and Dots creates its own internal key.

**0. Install and sign in to Tirion.** Skip this step if `tirion doctor --only provider --no-update-check` already passes. Otherwise, install the Tirion CLI with the command from [tirioncode.com](https://www.tirioncode.com):

```sh
curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh
```

Open a new terminal so that `tirion` is on your `PATH`, then sign in and check the provider:

```sh
tirion auth login --setup
tirion doctor --only provider --no-update-check
```

`tirion auth login --setup` asks you to choose a model provider and a model, signs you in and saves them. Dots uses this sign-in and never changes it.

**1. Install Dots.** In a terminal:

```sh
git clone https://github.com/varunchauhan12/tywin-ai.git && cd tywin-ai
npm run setup
```

Setup checks your machine, then installs the dependencies (including Omega), builds the console and caches the demo repositories' npm packages. It ends with **Setup complete**. It stops with a fix-it message only if macOS, its sandbox, Node.js 22.18+, npm or git is missing, or if the install or build fails. A missing or signed-out Tirion only produces a warning: setup still completes and `npm start` still launches the dashboard, where you can connect repositories and browse PRs, but repairs fail until you finish step 0.

**2. Launch.**

```sh
npm start
```

Open **http://127.0.0.1:4318**. The bottom of the sidebar shows **API connected**. Keep the terminal open; Ctrl-C stops Dots, and `npm start` brings everything back.

**3. Connect Stockroom.** Click **Repositories** in the sidebar, then **Try Stockroom**. Dots reads the public repository; nothing from it runs yet. Check the review that appears: revision `main @ 04228d90`, test script `npm run test`, and **Allow loopback network during tests** already ticked, because Stockroom's tests start a local server. Click **Review and approve**, then **Approve and register**. Dots discovers Stockroom's 6 open PRs.

If the review says dependencies are missing, run this in a second terminal from the `tywin-ai` folder, then click **Inspect** again:

```sh
TYWIN_STATE_ROOT=~/tywin-state npm run prepare-dependencies -- varunchauhan12/stockroom
```

You can also click **Try Dispatch** to connect the second demo repository (5 PRs) the same way. Leave loopback off for Dispatch.

![Repositories page with Stockroom and Dispatch connected, and the read-only inspection panel](docs/images/repositories.png)

**4. Start a shift.** Click **Mission Control**, then **Start shift**. In the dialog:

| Step | What to set |
| --- | --- |
| 1 Repositories | Tick `varunchauhan12/stockroom` |
| 2 Pull request revisions | Tick **#1** (*demo: introduce API contract regression*, which breaks 14 tests) and **#6** (*feat: add Clear filters action*, which already passes) |
| 3 Window and limits | Shift duration (s): `900`. Model request budget: `3`. Max jobs: `2`. Leave the rest. |
| 4 Review and authorize | Read the warning: this uses up to 3 model requests and never publishes or merges |

Click **Start shift**. Each revision is authorized by its exact base and head commit.

**5. Watch it work.** Click **Agent Activity**. PR #1 runs its original tests (14 of 133 fail), then the Investigator, Repair Engineer and Reviewer each run once, and Dots re-runs the tests on the patched copy. PR #6 passes its tests straight away, so no specialist runs and no model request is made. In the recorded run each PR took under a minute; allow a few minutes on your machine. **Pull Requests** lists every discovered revision with its status (queued, executing, healthy, validated, failed or skipped):

![Pull Requests page listing 11 revisions across Dispatch and Stockroom: 2 validated and 9 skipped](docs/images/pull-requests.png)

![Agent Activity streaming the scheduler, workflow, checkpoint and specialist events of a Dispatch repair](docs/images/agent-activity.png)

**6. Review the repair.** Click **Repair Review**, then PR #1. You see 14 failing tests before and 0 after with the same test inventory, the Reviewer's verdict, each specialist's findings and the exact diff. The patch is not applied to GitHub.

![Repair Review listing the two validated Dispatch repairs, PR #1 and PR #2](docs/images/repair-review.png)

**7. Look at the checkpoints.** Click **Time Machine** and pick PR #1's job in the **Job run** selector. It lists each committed Omega checkpoint of the run. These are what a crashed job resumes from.

![Time Machine showing the nine committed checkpoints of a run, from input to final](docs/images/time-machine.png)

**8. Get the Morning Report.** Once both PRs have settled, go back to **Mission Control** and click **Stop**, or let the 15-minute window run out. Then click **Morning Brief**. It summarizes the shift, and its **Report downloads** panel has the Executive Brief PDF, the Engineering Report PDF, and Markdown and JSON versions.

![Morning Brief of a Dispatch shift: 1 verified repair, 7 failing tests fixed, and the Report downloads panel](docs/images/morning-brief.png)

*The screenshots above were taken on a short live shift on Dispatch. The recorded six-hour shift's reports are linked under [Overnight results](#overnight-results).*

That is the full loop. The [judge guide](docs/judges.md) covers more PRs, other repositories, the pull-the-plug test, Approve & Commit and troubleshooting.

#### Let Tirion install it instead

Paste this into Tirion in an empty folder:

```text
Install and launch Dots AI. Do not start a shift, run a repair, write to GitHub, or print any secret.
1. Run: git clone https://github.com/varunchauhan12/tywin-ai.git && cd tywin-ai && npm run setup
   Show me the setup summary. If it reports a problem, stop and tell me how to fix it.
2. Start Dots in the background: nohup npm start > ~/tywin.log 2>&1 &
   Wait until ~/tywin.log shows "Dots console on http://127.0.0.1:4318".
3. Tell me to open http://127.0.0.1:4318, click Try Stockroom and Try Dispatch on the Repositories page,
   approve each detected policy, then choose which PRs a shift may repair.
```

## How Dots works

Dots runs on your machine: a local API and scheduler, a SQLite job queue, an Omega workflow that delegates to Tirion specialists, and a console in your browser. The three diagrams below describe the code in this repository.

### System architecture

![Dots system architecture in five layers: user and presentation, application and scheduler, durable workflow, validation and review, evidence and quality](docs/images/tywin-system-architecture.png)

1. **Console and API.** You review and authorize in the web console. The API holds the approved repository policies (editable paths, test scripts, model limits) and does all GitHub access. The console process never receives a GitHub credential.
2. **Discovery, queue and scheduler.** Discovery reads open PRs and records each one by its base and head commit. The SQLite queue deduplicates by repository, PR number and both commits. The shift scheduler dispatches only the revisions you authorized, within the shift's polling, budget and job limits.
3. **Omega workflow.** For each job, Omega runs the baseline tests, then the Investigator, Repair Engineer and Reviewer as separate Tirion sessions, then a final validation. It commits a checkpoint after every step.
4. **Validation and review.** Tests run in a macOS sandbox with an offline install. A repair is accepted only if the edits stay inside the approved paths, the Reviewer approves, and the original tests pass with the same test inventory. Applying a patch to a pull request is a separate step that you approve and run yourself.
5. **Evidence and quality.** Every step leaves timestamped events, checkpoints, run reports and validation results. The Morning Report is built from them, with an optional Discord notification. SonarQube covers Dots' own code in CI. For a connected repository, Dots shows its baseline analysis and marks it stale when it was not made on the PR head.

### Specialist workflow for one PR

![Specialist workflow: run the original tests, stop if they pass, otherwise Investigator, Repair Engineer and Reviewer, then a deterministic validation gate and the Morning Brief](docs/images/tywin-agent-workflow.png)

If the original tests already pass, the PR is healthy and no specialist runs. Otherwise the three specialists run in order, each with a bounded number of attempts and model requests, passing structured handoffs to the next. Before the Reviewer sees a diff, Dots checks every edit against the policy's editable paths (the *enforce* step). The Reviewer must approve, and the original test suite must then pass on a patched scratch copy with the same test inventory. Only then is the repair recorded as validated, with its diff left unapplied. A rejection, a failed validation or a changed test inventory ends the job without a validated repair, and it is shown as failed or needing review. The model's proposal is never treated as proof of correctness; the test runner is.

### Crash recovery

![Pull-the-plug recovery on Stockroom PR #1: checkpoint saved after the Investigator, SIGKILL, resume with the Repair Engineer and Reviewer, 14 failing tests to 0](docs/images/tywin-crash-recovery.png)

This diagram shows the [recorded demonstration](runs/2026-12-23-stockroom-pr1-pull-the-plug-recovery/), a separate test from the six-hour shift. The worker was killed with `SIGKILL` right after the Investigator's checkpoint. On resume, the same Dots run restored the checkpoint, did not call the Investigator again, and ran only the Repair Engineer and Reviewer. If a worker dies in the middle of a model call, Dots does not replay that call, because it may already have been charged. The job is marked as needing review instead.

## Overnight results

The six-hour SLAY HACKS run on Stockroom, unattended from 01:06 to 07:21 IST on 22 December 2026:

| | |
| --- | --- |
| Pull requests | 6 authorized, all handled |
| Repaired and validated | 5 of 5 regressions, 55 failing tests eliminated |
| Healthy PR | Left alone, with no model call |
| Model requests | 15 used of an 18-request ceiling |
| GitHub | 75 read-only polls; nothing was pushed or merged |
| Interruptions | None |

The patches were validated locally against Stockroom's original tests. They were not published or merged, and no SonarQube analysis was run on them.

## What you need, and what you don't

- **No credentials of ours.** The demo repositories are public. You never need write access to discover PRs, analyse them or generate local patches, and Dots creates its internal API key itself.
- **Model calls use your own Tirion provider.** Every shift has a hard model-request ceiling that you set.
- **Optional integrations:** Approve & Commit, Discord Morning Brief notifications, and a SonarQube project for a connected repository. None of them is needed to discover PRs, run repairs, review results or get the Morning Report.
- **Approve & Commit needs your own write access** to a repository you control ([runbook](docs/operator-publication.md)). The browser can never write to GitHub; you confirm each commit in your terminal. Merging is always done by you on GitHub.
- A read-only GitHub token is optional, for private repositories or faster polling.

Dots supports **Node.js projects using npm and Vitest**, on macOS. The [judge guide](docs/judges.md) has the details.

## Links

| | |
| --- | --- |
| Dots | [github.com/varunchauhan12/tywin-ai](https://github.com/varunchauhan12/tywin-ai) |
| Stockroom demo (6 PRs) | [github.com/varunchauhan12/stockroom](https://github.com/varunchauhan12/stockroom) |
| Dispatch demo (5 PRs) | [github.com/varunchauhan12/dispatch](https://github.com/varunchauhan12/dispatch) |
| Recorded evidence index | [runs/README.md](runs/README.md) |
| Six-hour run log | [events.jsonl](runs/2026-12-22-stockroom-six-hour-night-shift/shifts/shift-4fe6f915-2985-487c-ae16-dcadb0d9415d/events.jsonl) |
| Morning Report | [Overview](runs/2026-12-22-stockroom-six-hour-night-shift/) · [Executive Brief PDF](runs/2026-12-22-stockroom-six-hour-night-shift/morning-brief.pdf) · [Engineering Report PDF](runs/2026-12-22-stockroom-six-hour-night-shift/engineering-report.pdf) · [Markdown](runs/2026-12-22-stockroom-six-hour-night-shift/MORNING-BRIEF.md) |
| Pull-the-plug recovery | [runs/2026-12-23-stockroom-pr1-pull-the-plug-recovery](runs/2026-12-23-stockroom-pr1-pull-the-plug-recovery/) |
| SonarQube Cloud | [varunchauhan12_tywin-ai](https://sonarcloud.io/project/overview?id=varunchauhan12_tywin-ai) |

## More

- [Judge guide](docs/judges.md): step-by-step use, supported projects, credentials, the pull-the-plug test and how to reproduce it, Approve & Commit, integrations and troubleshooting.
- [Approve & Commit runbook](docs/operator-publication.md) · [Recovery demonstration runbook](docs/recovery-demo.md) · [Technical reference](docs/reference.md) · [Local API](docs/local-api.md)

## Quality and AI disclosure

- **Dots' own quality gate:** every push to `main` runs the test suites with coverage in GitHub Actions and a [SonarQube Cloud](https://sonarcloud.io/project/overview?id=varunchauhan12_tywin-ai) analysis. The analysis must pass the unchanged Sonar way quality gate. This gate covers Dots' code, not the repairs Dots proposes.
- **How repairs are verified:** a repair is marked validated only when the repository's **original test suite** passes on the patched copy with an unchanged test inventory, and Dots' Reviewer approves it. This is test validation, not a SonarQube quality gate on the repaired code.
- **Optional runtime SonarQube:** a connected repository can be given its own SonarQube project; Dots then shows that project's baseline analysis of the PR head. The demo repositories don't use it, and nothing else depends on it.
- **AI tools used to build Dots:** [Kiro](https://kiro.dev) (Anthropic Claude models) and the [Tirion](docs/judges.md#1-prerequisites) CLI, working under the author's direction and review.
- **AI at runtime:** repairs are proposed by AI models through the Tirion CLI, using the operator's own Tirion sign-in and provider, and orchestrated by Omega (`@future-agi/omega-core`). The recorded runs used the author's Tirion sign-in with its ChatGPT (OpenAI Codex) provider. Model output is untrusted: only exact-text edits in approved folders are accepted, and only a deterministic re-run of the original tests marks a repair validated.
- **UI components:** from [Kokonut UI](https://kokonutui.com) and [Cult UI](https://www.cult-ui.com), MIT-licensed ([notices](web/THIRD_PARTY_NOTICES.md)). PDF reports use PDFKit (MIT) and the Geist typeface (OFL-1.1) ([notices](THIRD_PARTY_NOTICES.md)).

[MIT License](LICENSE)
