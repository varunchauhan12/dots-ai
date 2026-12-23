# Tywin AI

**Tywin repairs failing pull requests while you sleep.** You connect GitHub repositories, choose exactly which PR revisions it may work on, and start a Night Shift. For each authorized PR, Tywin runs the repository's own tests in a macOS sandbox. When tests fail, three AI specialists (Investigator, Repair Engineer and Reviewer) propose a fix, and Tywin re-runs the original tests to prove it. In the morning you review verified patches and a Morning Brief. You can approve a commit to the PR yourself, then merge it on GitHub.

**▶ Demo video:** _link coming soon_ <!-- DEMO_VIDEO_URL -->

## Overnight results

A real six-hour Night Shift on [Stockroom](https://github.com/varunchauhan12/stockroom), unattended from 01:06 to 07:21 IST on 22 December 2026:

| | |
| --- | --- |
| Pull requests | 6 authorized, all handled |
| Repaired and validated | 5 of 5 regressions, 55 failing tests eliminated |
| Healthy PR | Left alone, with no model call |
| Model requests | 15 used of an 18-request ceiling |
| GitHub | 75 read-only polls; nothing was pushed or merged |

**[Morning Report](runs/2026-12-22-stockroom-six-hour-night-shift/)** ([Executive Brief PDF](runs/2026-12-22-stockroom-six-hour-night-shift/morning-brief.pdf) · [Engineering Report PDF](runs/2026-12-22-stockroom-six-hour-night-shift/engineering-report.pdf)) · **[Morning Brief](runs/2026-12-22-stockroom-six-hour-night-shift/MORNING-BRIEF.md)** · **[Run log](runs/2026-12-22-stockroom-six-hour-night-shift/shifts/shift-4fe6f915-2985-487c-ae16-dcadb0d9415d/events.jsonl)** · **[Results and patches](runs/2026-12-22-stockroom-six-hour-night-shift/)**

**Pull-the-plug test:** a live worker was killed with `SIGKILL` right after the Investigator, then resumed in the same Omega run from its checkpoint, without calling the Investigator again, and validated the repair (14 failing tests → 0). [Timeline and receipts](runs/2026-12-23-stockroom-pr1-pull-the-plug-recovery/).

## Try Tywin

You need macOS, Node.js 22.18 or later, and git. To run repairs you also need the [Tirion](docs/judges.md#1-prerequisites) CLI, signed in with your own model provider (`tirion auth login`). Connecting repositories and browsing PRs work without it.

```sh
git clone https://github.com/varunchauhan12/tywin-ai.git && cd tywin-ai && npm run setup
npm start
```

`npm run setup` checks your machine, including whether Tirion is signed in, then installs and builds everything. `npm start` opens Tywin at **http://127.0.0.1:4318**. Tywin creates its internal API key for you, and there is nothing else to configure.

1. **Repositories → Try Stockroom**, then **Try Dispatch**, or paste any compatible GitHub repository URL. No GitHub token is needed.
2. Review the detected policy and click **Approve and register**. Tywin discovers each repository's open PRs.
3. **Mission Control → Start shift**: tick the PRs Tywin may repair, keep the model budget small (3 requests per PR), and start.
4. Watch **Activity**. When the PRs settle, open **Repairs** for the verified diffs. End the shift, or let its window run out, to get the **Morning Brief**. Its **Report downloads** panel has the Executive Brief and Engineering Report PDFs, plus Markdown and JSON.

Ctrl-C stops Tywin; `npm start` brings everything back.

### Or let Tirion set it up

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

## What you need, and what you don't

- **No credentials of ours.** The demo repositories are public, and you never need write access to them to discover PRs, analyse them or generate local patches.
- **Model calls use your own Tirion provider**, and every shift has a hard model-request ceiling that you set.
- **Optional, advanced integrations:** Approve & Commit, Discord Morning Brief notifications, and a SonarQube project for a connected repository. None of them is needed to discover PRs, run repairs, review results or get the in-app Morning Brief.
- **Approve & Commit needs your own write access** to a repository you control ([runbook](docs/operator-publication.md)). The browser can never write to GitHub; you confirm each commit in your terminal. Merging is always done by you on GitHub.
- A read-only GitHub token is optional, for private repositories or faster polling.

Tywin supports **Node.js projects using npm and Vitest**, on macOS. The [judge guide](docs/judges.md) covers details, integrations and troubleshooting.

## Links

| | |
| --- | --- |
| Tywin | [github.com/varunchauhan12/tywin-ai](https://github.com/varunchauhan12/tywin-ai) |
| Stockroom demo (6 PRs) | [github.com/varunchauhan12/stockroom](https://github.com/varunchauhan12/stockroom) |
| Dispatch demo (5 PRs) | [github.com/varunchauhan12/dispatch](https://github.com/varunchauhan12/dispatch) |
| SonarQube Cloud | [varunchauhan12_tywin-ai](https://sonarcloud.io/project/overview?id=varunchauhan12_tywin-ai) |
| Overnight run log | [events.jsonl](runs/2026-12-22-stockroom-six-hour-night-shift/shifts/shift-4fe6f915-2985-487c-ae16-dcadb0d9415d/events.jsonl) |
| Morning Report | [Overview](runs/2026-12-22-stockroom-six-hour-night-shift/) · [Executive Brief PDF](runs/2026-12-22-stockroom-six-hour-night-shift/morning-brief.pdf) · [Engineering Report PDF](runs/2026-12-22-stockroom-six-hour-night-shift/engineering-report.pdf) · [MORNING-BRIEF.md](runs/2026-12-22-stockroom-six-hour-night-shift/MORNING-BRIEF.md) |
| Pull-the-plug recovery | [runs/2026-12-23-stockroom-pr1-pull-the-plug-recovery](runs/2026-12-23-stockroom-pr1-pull-the-plug-recovery/) |

## More

- [Judge guide](docs/judges.md): step-by-step use, supported projects, credentials, pull-the-plug recovery, Approve & Commit, integrations and troubleshooting.
- [Recorded runs](runs/README.md): what is published and what was redacted.
- [Approve & Commit runbook](docs/operator-publication.md) · [Recovery demonstration](docs/recovery-demo.md) · [Technical reference](docs/reference.md) · [Local API](docs/local-api.md)

## Quality and AI disclosure

- **Tywin's own quality gate:** every push to `main` runs the test suites with coverage in GitHub Actions and a [SonarQube Cloud](https://sonarcloud.io/project/overview?id=varunchauhan12_tywin-ai) analysis. The analysis must pass the unchanged Sonar way quality gate.
- **How repairs are verified:** a repair is marked validated only when the repository's **original test suite** passes on the patched copy with an unchanged test inventory, and Tywin's Reviewer approves it. This is test validation, not a SonarQube quality gate on the repaired code.
- **Optional runtime SonarQube:** a connected repository can be given its own SonarQube project; Tywin then shows that project's baseline analysis of the PR head. The demo repositories don't use it, and nothing else depends on it.
- **AI tools used to build Tywin:** [Kiro](https://kiro.dev) (Anthropic Claude models) and the [Tirion](docs/judges.md#1-prerequisites) CLI, working under the author's direction and review.
- **AI at runtime:** repairs are proposed by AI models through the Tirion CLI, using the operator's own Tirion sign-in and provider, and orchestrated by Omega (`@future-agi/omega-core`). The recorded runs used the author's Tirion sign-in with its ChatGPT (OpenAI Codex) provider. Model output is untrusted: only exact-text edits in approved folders are accepted, and only a deterministic re-run of the original tests marks a repair validated.
- **UI components:** from [Kokonut UI](https://kokonutui.com) and [Cult UI](https://www.cult-ui.com), MIT-licensed ([notices](web/THIRD_PARTY_NOTICES.md)). PDF reports use PDFKit (MIT) and the Geist typeface (OFL-1.1) ([notices](THIRD_PARTY_NOTICES.md)).

[MIT License](LICENSE)
