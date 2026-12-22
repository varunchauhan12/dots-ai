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

**[Morning Brief](runs/2026-12-22-stockroom-six-hour-night-shift/shifts/shift-4fe6f915-2985-487c-ae16-dcadb0d9415d/brief.md)** · **[Run log](runs/2026-12-22-stockroom-six-hour-night-shift/shifts/shift-4fe6f915-2985-487c-ae16-dcadb0d9415d/events.jsonl)** · **[Results and patches](runs/2026-12-22-stockroom-six-hour-night-shift/)**

## Try Tywin

You need macOS, Node.js 22.18 or later, and git. To let Tywin actually repair PRs, you also need the Tirion CLI signed in with your own model provider ([setup](docs/judges.md#1-prerequisites)). Connecting repositories and exploring PRs works without it.

```sh
git clone https://github.com/varunchauhan12/tywin-ai.git && cd tywin-ai
npm ci && npm ci --prefix web && npm run build --prefix web
npm start
```

Open **http://127.0.0.1:4318**, then:

1. **Repositories → Try Stockroom**, or paste any compatible GitHub repository URL.
2. Approve the detected policy. Tywin discovers the repository's open PRs.
3. **Mission Control → Start shift**: tick the PR revisions Tywin may repair, set a small model budget, and start.
4. Explore **Activity**, **Repairs**, **Time Machine** and **Morning Brief**.

To connect [Dispatch](https://github.com/varunchauhan12/dispatch) as well, paste its URL in step 1. Ctrl-C stops Tywin; `npm start` brings everything back.

### Or let Tirion set it up

Paste this into Tirion in an empty folder:

```text
Install and launch Tywin AI, then connect its two public demo repositories. Do not start a shift,
run a repair, call a model through Tywin, write to GitHub, or print any secret.

1. Check macOS, Node.js >= 22.18 and git. Run /usr/bin/sandbox-exec -p '(version 1) (allow default)' /usr/bin/true
2. git clone https://github.com/varunchauhan12/tywin-ai.git && cd tywin-ai
   npm ci && npm ci --prefix web && npm run build --prefix web
3. Start Tywin in the background: nohup npm start > ~/tywin.log 2>&1 &
   Wait until ~/tywin.log shows "Tywin console on http://127.0.0.1:4318".
4. For https://github.com/varunchauhan12/stockroom and then https://github.com/varunchauhan12/dispatch:
   POST {"repository":"<url>"} to http://127.0.0.1:4317/api/onboarding/inspect with the header
   "Authorization: Bearer $(cat ~/.config/tywin/api-token)". Show me the revision, editable folders, test scripts,
   dependencies and any problems. If dependencies are missing, run
   TYWIN_STATE_ROOT=~/tywin-state npm run prepare-dependencies -- <owner/repo> and inspect again.
   Then POST to /api/onboarding/approve with: repository, revision (from the inspection), editable, tests,
   install true, testTimeoutSeconds 90, model {"attemptsPerRole":1,"requestsPerAttempt":1,"timeoutSeconds":45},
   and loopback true for Stockroom (its tests start a local server) or false for Dispatch.
   Stockroom: editable ["backend/src/","frontend/src/","shared/src/"], tests ["test"]. Dispatch: editable ["src/"], tests ["test"].
5. GET /api/jobs and report the queued PRs per repository (expected 6 and 5).
6. Tell me to open http://127.0.0.1:4318 and choose which PRs a shift may repair.
```

## What you need, and what you don't

- **No credentials of ours.** The demo repositories are public, and you never need write access to them to discover PRs, analyse them or generate local patches.
- **Model calls use your own Tirion provider**, and every shift has a hard model-request ceiling that you set.
- **Publishing a commit needs your own write access** to a repository you control. The browser can never write to GitHub; you confirm each commit in your terminal. Merging is always done by you on GitHub.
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
| Morning Brief | [brief.md](runs/2026-12-22-stockroom-six-hour-night-shift/shifts/shift-4fe6f915-2985-487c-ae16-dcadb0d9415d/brief.md) |

## More

- [Judge guide](docs/judges.md): step-by-step use, supported projects, credentials, pull-the-plug recovery, Approve & Commit, integrations and troubleshooting.
- [Recorded runs](runs/README.md): what is published and what was redacted.
- [Approve & Commit runbook](docs/operator-publication.md) · [Recovery demonstration](docs/recovery-demo.md) · [Technical reference](docs/reference.md) · [Local API](docs/local-api.md)

UI components from [Kokonut UI](https://kokonutui.com) and [Cult UI](https://www.cult-ui.com) (MIT, see [notices](web/THIRD_PARTY_NOTICES.md)). Repairs are proposed by AI models through Tirion and orchestrated by Omega. Only a deterministic re-run of the original tests marks a repair validated. Tywin was built with AI coding agents, including Tirion and Kiro, under the author's direction and review.

[MIT License](LICENSE)
