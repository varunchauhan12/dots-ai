# Tywin AI

**Tywin repairs failing pull requests while you sleep.** You connect GitHub repositories, choose exactly which PR revisions it may work on, and start a Night Shift. For each authorized PR, Tywin runs the repository's own tests in a macOS sandbox. When tests fail, three AI specialists (Investigator, Repair Engineer and Reviewer) propose a fix, and Tywin re-runs the original tests to prove it. In the morning you get a Morning Report and verified, unapplied patches. You can approve a commit to the PR yourself, then merge it on GitHub.

<!-- SCREENSHOT hero: upload docs/images/hero.png, then replace this comment with:
![Tywin Mission Control during a Night Shift](docs/images/hero.png) -->

**▶ Demo video:** _link coming soon_ <!-- DEMO_VIDEO_URL -->

[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=varunchauhan12_tywin-ai&metric=alert_status)](https://sonarcloud.io/project/overview?id=varunchauhan12_tywin-ai)

## Two ways to evaluate Tywin

| | Quick evaluation | Live evaluation |
| --- | --- | --- |
| What you do | Read the recorded results in your browser | Run Tywin on your Mac against the public demo repositories |
| You need | Nothing | macOS, Node.js 22.18+, git and a signed-in [Tirion](docs/judges.md#1-prerequisites) CLI |
| Time | About 5 minutes | About 20 minutes |
| Model requests | None | Up to 3, from your own Tirion provider, for the walkthrough below |

### Quick evaluation (nothing to install)

1. **Watch the demo video** (link above). It includes the pull-the-plug recovery.
2. **Open the six-hour results:** [Night Shift overview](runs/2026-12-22-stockroom-six-hour-night-shift/). A real, unattended shift on [Stockroom](https://github.com/varunchauhan12/stockroom) from 01:06 to 07:21 IST on 22 December 2026.
3. **Read the Morning Report:**
   - [Executive Brief (PDF, 1 page)](runs/2026-12-22-stockroom-six-hour-night-shift/morning-brief.pdf): the 30-second summary.
   - [Engineering Report (PDF, 14 pages)](runs/2026-12-22-stockroom-six-hour-night-shift/engineering-report.pdf): every PR's root cause, validated diff, repaired tests and timings.
   - [Morning Brief (Markdown)](runs/2026-12-22-stockroom-six-hour-night-shift/MORNING-BRIEF.md): a quick read on GitHub.
4. **Check the run log:** the [original timestamped event log](runs/2026-12-22-stockroom-six-hour-night-shift/shifts/shift-4fe6f915-2985-487c-ae16-dcadb0d9415d/events.jsonl) of the six-hour shift, with every poll, dispatch, specialist attempt and result.
5. **Check recovery:** the [pull-the-plug demonstration](runs/2026-12-23-stockroom-pr1-pull-the-plug-recovery/). A worker was killed with `SIGKILL` mid-repair and resumed from its checkpoint. This was a separate, later test; the six-hour shift itself was not interrupted.
6. **Check code quality:** Tywin's [SonarQube Cloud quality gate](https://sonarcloud.io/project/overview?id=varunchauhan12_tywin-ai) and the [CI runs](https://github.com/varunchauhan12/tywin-ai/actions) on every push to `main`.

All recorded evidence is indexed in [runs/README.md](runs/README.md), which also explains what was redacted and why.

### Live evaluation (your Mac, the public demo repositories)

You need macOS, Node.js 22.18 or later, git, and the [Tirion](docs/judges.md#1-prerequisites) CLI signed in with your own model provider. Sign in once with `tirion auth login` and check it with `tirion doctor --only provider --no-update-check`. Tywin uses your sign-in and never changes it. You do **not** need a GitHub token, an API key or any credential of ours: the demo repositories are public, and Tywin creates its own internal key.

**1. Install.** In a terminal:

```sh
git clone https://github.com/varunchauhan12/tywin-ai.git && cd tywin-ai
npm run setup
```

Setup checks your machine, including the macOS sandbox and your Tirion sign-in, then installs and builds everything. It ends with **Setup complete**. If it reports a problem, it tells you how to fix it.

**2. Launch.**

```sh
npm start
```

Open **http://127.0.0.1:4318**. The bottom of the sidebar shows **API connected**. Keep the terminal open; Ctrl-C stops Tywin, and `npm start` brings everything back.

**3. Connect Stockroom.** Click **Repositories** in the sidebar, then **Try Stockroom**. Tywin reads the public repository; nothing from it runs yet. Check the review that appears: revision `main @ 04228d90`, test script `npm run test`, and **Allow loopback network during tests** already ticked, because Stockroom's tests start a local server. Click **Review and approve**, then **Approve and register**. Tywin discovers Stockroom's 6 open PRs.

If the review says dependencies are missing, run this in a second terminal from the `tywin-ai` folder, then click **Inspect** again:

```sh
TYWIN_STATE_ROOT=~/tywin-state npm run prepare-dependencies -- varunchauhan12/stockroom
```

You can also click **Try Dispatch** to connect the second demo repository (5 PRs) the same way. Leave loopback off for Dispatch.

<!-- SCREENSHOT repositories: upload docs/images/repositories.png, then replace this comment with:
![Repositories page with Stockroom and Dispatch connected](docs/images/repositories.png) -->

**4. Start a shift.** Click **Mission Control**, then **Start shift**. In the dialog:

| Step | What to set |
| --- | --- |
| 1 Repositories | Tick `varunchauhan12/stockroom` |
| 2 Pull request revisions | Tick **#1** (*demo: introduce API contract regression*, which breaks 14 tests) and **#6** (*feat: add Clear filters action*, which already passes) |
| 3 Window and limits | Shift duration (s): `900`. Model request budget: `3`. Max jobs: `2`. Leave the rest. |
| 4 Review and authorize | Read the warning: this uses up to 3 model requests and never publishes or merges |

Click **Start shift**. Each revision is authorized by its exact base and head commit.

<!-- SCREENSHOT mission-control: upload docs/images/mission-control.png, then replace this comment with:
![Mission Control with a running shift](docs/images/mission-control.png) -->

**5. Watch it work.** Click **Agent Activity**. PR #1 runs its original tests (14 of 133 fail), then the Investigator, Repair Engineer and Reviewer each run once, and Tywin re-runs the tests on the patched copy. PR #6 passes its tests straight away, so no specialist runs and no model request is made. In the recorded run each PR took under a minute; allow a few minutes on your machine.

**6. Review the repair.** Click **Repair Review**, then PR #1. You see 14 failing tests before and 0 after with the same test inventory, the Reviewer's verdict, each specialist's findings and the exact diff. The patch is not applied to GitHub.

<!-- SCREENSHOT repair-review: upload docs/images/repair-review.png, then replace this comment with:
![Repair Review showing a verified, unapplied patch](docs/images/repair-review.png) -->

**7. Look at the checkpoints.** Click **Time Machine** and pick PR #1's job in the **Job run** selector. It lists each committed Omega checkpoint of the run. These are what a crashed job resumes from.

<!-- SCREENSHOT time-machine: upload docs/images/time-machine.png, then replace this comment with:
![Time Machine with the committed checkpoints of a run](docs/images/time-machine.png) -->

**8. Get the Morning Report.** Once both PRs have settled, go back to **Mission Control** and click **Stop**, or let the 15-minute window run out. Then click **Morning Brief**. It summarizes the shift, and its **Report downloads** panel has the Executive Brief PDF, the Engineering Report PDF, and Markdown and JSON versions.

<!-- SCREENSHOT morning-brief: upload docs/images/morning-brief.png, then replace this comment with:
![Morning Brief with the Report downloads panel](docs/images/morning-brief.png) -->

That is the full loop. The [judge guide](docs/judges.md) covers more PRs, other repositories, the pull-the-plug test, Approve & Commit and troubleshooting.

#### Let Tirion install it instead

Paste this into Tirion in an empty folder:

```text
Install and launch Tywin AI. Do not start a shift, run a repair, write to GitHub, or print any secret.
1. Run: git clone https://github.com/varunchauhan12/tywin-ai.git && cd tywin-ai && npm run setup
   Show me the setup summary. If it reports a problem, stop and tell me how to fix it.
2. Start Tywin in the background: nohup npm start > ~/tywin.log 2>&1 &
   Wait until ~/tywin.log shows "Tywin console on http://127.0.0.1:4318".
3. Tell me to open http://127.0.0.1:4318, click Try Stockroom and Try Dispatch on the Repositories page,
   approve each detected policy, then choose which PRs a shift may repair.
```

## Overnight results

The six-hour Night Shift on Stockroom, unattended from 01:06 to 07:21 IST on 22 December 2026:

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

- **No credentials of ours.** The demo repositories are public. You never need write access to discover PRs, analyse them or generate local patches, and Tywin creates its internal API key itself.
- **Model calls use your own Tirion provider.** Every shift has a hard model-request ceiling that you set.
- **Optional integrations:** Approve & Commit, Discord Morning Brief notifications, and a SonarQube project for a connected repository. None of them is needed to discover PRs, run repairs, review results or get the Morning Report.
- **Approve & Commit needs your own write access** to a repository you control ([runbook](docs/operator-publication.md)). The browser can never write to GitHub; you confirm each commit in your terminal. Merging is always done by you on GitHub.
- A read-only GitHub token is optional, for private repositories or faster polling.

Tywin supports **Node.js projects using npm and Vitest**, on macOS. The [judge guide](docs/judges.md) has the details.

## Links

| | |
| --- | --- |
| Tywin | [github.com/varunchauhan12/tywin-ai](https://github.com/varunchauhan12/tywin-ai) |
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

- **Tywin's own quality gate:** every push to `main` runs the test suites with coverage in GitHub Actions and a [SonarQube Cloud](https://sonarcloud.io/project/overview?id=varunchauhan12_tywin-ai) analysis. The analysis must pass the unchanged Sonar way quality gate. This gate covers Tywin's code, not the repairs Tywin proposes.
- **How repairs are verified:** a repair is marked validated only when the repository's **original test suite** passes on the patched copy with an unchanged test inventory, and Tywin's Reviewer approves it. This is test validation, not a SonarQube quality gate on the repaired code.
- **Optional runtime SonarQube:** a connected repository can be given its own SonarQube project; Tywin then shows that project's baseline analysis of the PR head. The demo repositories don't use it, and nothing else depends on it.
- **AI tools used to build Tywin:** [Kiro](https://kiro.dev) (Anthropic Claude models) and the [Tirion](docs/judges.md#1-prerequisites) CLI, working under the author's direction and review.
- **AI at runtime:** repairs are proposed by AI models through the Tirion CLI, using the operator's own Tirion sign-in and provider, and orchestrated by Omega (`@future-agi/omega-core`). The recorded runs used the author's Tirion sign-in with its ChatGPT (OpenAI Codex) provider. Model output is untrusted: only exact-text edits in approved folders are accepted, and only a deterministic re-run of the original tests marks a repair validated.
- **UI components:** from [Kokonut UI](https://kokonutui.com) and [Cult UI](https://www.cult-ui.com), MIT-licensed ([notices](web/THIRD_PARTY_NOTICES.md)). PDF reports use PDFKit (MIT) and the Geist typeface (OFL-1.1) ([notices](THIRD_PARTY_NOTICES.md)).

[MIT License](LICENSE)
