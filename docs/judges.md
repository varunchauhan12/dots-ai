# Tywin judge guide

This guide walks through installing Tywin, connecting Stockroom (or your own compatible repository) from the browser, and running a Night Shift. You don't write any policy files or restart anything.

**The path:** install prerequisites → sign in to Tirion → launch Tywin → connect Stockroom or your repository → check readiness → prepare dependencies if asked → approve the suggested policy → discover PRs → start a Night Shift.

## 1. Prerequisites

| Need | Check |
| --- | --- |
| macOS. Runs are confined with the built-in Seatbelt sandbox. | `/usr/bin/sandbox-exec -p '(version 1) (allow default)' /usr/bin/true && echo ok` |
| Node.js 22.18 or later, npm, git | `node -v && npm -v && git --version` |
| Tirion CLI, signed in. Only Night Shifts need it; connecting repositories does not. | `tirion auth login`, then `tirion doctor --only provider --no-update-check` |

Run the sandbox check from a normal Terminal window, not inside another sandboxed tool. A shift fails safely, without running tests, if confinement is unavailable.

## 2. Install and launch

```sh
git clone https://github.com/varunchauhan12/tywin-ai.git
cd tywin-ai
npm install
(cd web && npm install && npm run build)
```

Then launch from the same folder:

```sh
export TYWIN_API_TOKEN="$(openssl rand -hex 32)"
read -rs 'GH_TOKEN?Read-only GitHub token (Enter to skip): '; [[ -n $GH_TOKEN ]] && export GH_TOKEN
mkdir -p ~/tywin-state && export TYWIN_STATE_ROOT=~/tywin-state
cd web && npm run stack
```

Open **http://127.0.0.1:4318**. Ctrl-C stops Tywin. Running the same commands again restores every repository, shift and piece of evidence from `~/tywin-state`.

> The `tywin/integration` branch has these features. Until it is merged, check it out after cloning: `git checkout tywin/integration`.

### GitHub tokens and credentials

- **You don't need a token to try Stockroom.** It is public. Without a token GitHub allows 60 API requests per hour, and each discovery poll of one repository uses two of them. A shift polling every 5 minutes therefore uses about 24 per hour per repository. Use a token for faster polling, several repositories, or a busy network that shares your IP address.
- **Use a read-only token.** Create a fine-grained token with *Metadata: read* and *Contents: read*, limited to the repositories you'll connect. For Stockroom, choose *Public repositories (read-only)*. Tywin uses it only to read PRs and download repositories.
- **Keep it secret.** The `read -rs` line above keeps the token out of your shell history and off the screen. Tywin keeps it in the API process only. The console strips it before starting the browser-facing server, it never reaches the browser, and it is never written to disk or logs. Never put a token inside a repository URL; Tywin rejects such URLs.
- **Publishing is a different credential.** Writing a patch to GitHub or merging a PR needs a separate operator configuration with its own secret and write tokens (see [operator-publication.md](operator-publication.md)). The browser can never trigger a GitHub write.

## 3. Stockroom walkthrough

[Stockroom](https://github.com/varunchauhan12/stockroom) is a small inventory app: a Node.js backend and a React frontend. It has six open PRs. Five introduce real regressions that break its 133 Vitest tests, and one is a clean feature.

1. **Repositories → Try Stockroom.** Tywin checks GitHub access and downloads the repository into `~/tywin-state/tywin-repositories/`. It then reads the committed configuration. Nothing from the repository runs: no install, no scripts, no hooks.
2. **Check readiness.** The review shows:
   - the revision (`main @ 04228d90`);
   - npm with lockfile v3;
   - how many locked dependencies are already in your npm cache;
   - the editable folders `backend/src/`, `frontend/src/` and `shared/src/`;
   - the supported test scripts, with `npm run test` selected.
3. **Prepare dependencies if asked.** If some dependencies are missing from the cache, the review shows a "Missing dependency prerequisite" box. In a second terminal, from the `tywin-ai` folder, run:
   ```sh
   TYWIN_STATE_ROOT=~/tywin-state npm run prepare-dependencies -- varunchauhan12/stockroom
   ```
   This copies only the package manifests into a temporary folder and runs `npm ci --ignore-scripts` there, which fills your npm cache. Then click **Try Stockroom** or **Inspect** again; it should report all dependencies cached. You can approve before or after this step, but runs need it.
4. **Approve.** Stockroom's tests start a local server, so tick **Allow loopback network during tests**. Leave the model limits at 1 attempt × 1 request per specialist. Click **Review and approve**, then **Approve and register**. Tywin saves the policy privately, registers Stockroom and discovers its six PRs.
5. **Start a Night Shift.** Go to **Mission Control → Start shift**.
   - Tick the PR revisions to repair. Each is pinned by its exact base and head SHA.
   - For a quick test, set a 15-minute duration and a model-request budget of 3 (one PR: 3 specialists × 1 request).
   - Click **Start shift**.

   Follow it in **Agent Activity**, then review the before and after tests, diagnoses and validated diff in **Repair Review**. The summary is in **Morning Brief**.
6. **Optional recovery test.** Stop Tywin with Ctrl-C during a shift, ideally between jobs or while tests run. Relaunch with the same `TYWIN_STATE_ROOT`, then **Mission Control → Resume**. The shift continues under its original deadline and budget, from its last committed Omega checkpoint. **Time Machine** shows the checkpoints and the recorded recovery. A specialist call that was in flight is never replayed automatically, because it may already have been charged. That job is marked for human review instead.

You don't need write access to Stockroom for any of this. Tywin only reads the repository and its PRs. Patches stay local and unapplied, and model calls use your own Tirion account. To test publishing, use a repository you own (see section 8).

## 3a. Dispatch: a second demonstration repository

[Dispatch](https://github.com/varunchauhan12/dispatch) is a small, independent task tracker: projects and membership, a task workflow, priorities, labels, search, statistics and a REST API. It has 70 deterministic Vitest tests and five open PRs:

| PR | Kind | Expected baseline in Tywin |
| --- | --- | --- |
| #1 `demo/status-transition-regression` | Intentional regression: tasks can skip review | 7 of 70 tests fail, so specialists are asked to repair it |
| #2 `demo/priority-sort-regression` | Intentional regression: `low` sorts before `medium` | 4 of 70 fail |
| #3 `demo/membership-permission-regression` | Intentional regression: a pending invite acts as membership | 7 of 70 fail |
| #4 `feature/task-label-management` | Healthy feature with 8 new tests | 78 of 78 pass, so it ends `already_passing` with no model call |
| #5 `feature/improved-task-search` | Healthy improvement with 7 new tests | 77 of 77 pass, so it ends `already_passing` |

The regressions are documented as intentional in their commit messages and in `docs/demo-pull-requests.md` in that repository. They are never merged.

**Dispatch is an in-memory demonstration application, not a production authentication system.** Its data lives only while the process runs, and its "accounts" (`ada`, `grace`, `linus`, `margaret`, `ken`) are fictional. A request picks its account with an `X-Dispatch-User` header, with no password or token.

To connect it:
1. Go to **Repositories → Connect a GitHub repository** and paste `https://github.com/varunchauhan12/dispatch`.
2. Click **Inspect repository**. The review shows `main @ 40ac1c4`, the editable folder `src/` and the test script `npm run test`.
3. Leave loopback networking off; Dispatch's tests call the API in-process. Approve.
4. Tywin discovers the five PRs.

With Stockroom connected as well, **Mission Control → Start shift** lists all 11 revisions. You can pin any mix across both repositories, and **Pull Requests** and **Morning Brief** can be filtered per repository.

## 4. Connect your own repository

Paste `https://github.com/owner/repo` or `owner/repo` into **Repositories → Connect a GitHub repository → Inspect repository**. Private repositories need the read-only `GH_TOKEN` described above. The rest is the same as for Stockroom: review readiness, prepare dependencies if asked, approve, and start a shift.

Check the requirements in [Supported projects](#supported-projects-and-known-limitations) first; the console also lists them above the URL field.

The review only suggests conventional source folders (`src/`, `lib/`, `app/` and similar, including `backend/src/` and `packages/x/src/`). Other code folders and root-level files such as `routes/` or `server.js` are listed unticked. Tick them only if specialists may edit them. Tests, configuration, scripts and build output are always protected.

### Prepare dependencies

Runs install dependencies offline inside the sandbox, from your local npm cache. If the review reports missing dependencies, run this once from the `tywin-ai` folder:

```sh
TYWIN_STATE_ROOT=~/tywin-state npm run prepare-dependencies -- owner/repo
```

It downloads the locked packages with install scripts disabled. Then inspect the repository again; the review should report every dependency cached. The command reads the default branch's lockfile only. If a PR adds or changes dependencies, the packages it needs may not be cached, and that PR's run stops at installation (`dependency_install_failed`). Keep demo PRs to source changes.

### Create a controlled test PR

To watch Tywin repair something in a repository you own:

1. Create a branch **in the same repository**, not a fork; Tywin never runs heads from forks: `git switch -c demo/off-by-one`.
2. Make a small source change under an editable folder that an existing test catches. For example, change a `<` to `<=` in a function your tests cover. Don't edit or delete tests: Tywin compares the test inventory before and after a repair and protects test and config files from specialists.
3. Run `npm test` locally and confirm that one or more tests now fail.
4. Push the branch and open a PR against the default branch: `git push -u origin demo/off-by-one`, then open the PR on GitHub.
5. In Tywin, click **Discover PRs** on the repository's card, then **Mission Control → Start shift**. Pin only that PR and set a model-request budget of 3, which is one attempt for each of the three specialists.
6. Review the result in **Repair Review**. The patch stays local and unapplied. Close the PR when you're done; Tywin never pushes or merges as part of a shift.

## Supported projects and known limitations

The current execution adapter supports **Node.js projects using npm and Vitest, running on macOS**.

| Requirement | Why |
| --- | --- |
| `package.json` and `package-lock.json` (npm 7+, lockfile v2/v3) committed at the repository root | Runs execute `npm ci --offline --ignore-scripts` and `npm run <script>` at the root. |
| A root `test` or `test:<name>` script that runs Vitest once, such as `vitest run`, `vitest`, or `vitest run --project api`. No shell operators. | Tywin appends its JSON reporter and compares the test inventory before and after. |
| `vitest` locked in `package-lock.json` | It must be installable offline. |
| Dependencies from `registry.npmjs.org` (or `registry.yarnpkg.com`) with integrity hashes | Runs install offline from the npm cache. Git, file and private-registry dependencies cannot be prepared safely. |
| Editable JavaScript or TypeScript sources | Specialists may only edit existing code files in approved folders. |
| At most 2,000 tracked files and 24 MB. No symlinks or submodules. No tracked `.env`, `.npmrc` or `node_modules`. | The checkout is reproduced from Git objects inside the sandbox. |
| Same-repository PRs only | Heads from forks are never run. |

**Supported today**

| Area | Supported |
| --- | --- |
| Platform | macOS, with the Seatbelt sandbox |
| Language | JavaScript and TypeScript on Node.js 22.18+ |
| Package manager | npm, with a committed `package-lock.json` (v2 or v3) |
| Test runner | Vitest, run once by a root `test` or `test:<name>` script |
| Layouts | Root-level projects, `frontend/` and `backend/` folders under a root package, npm workspaces with a root `package.json` and lockfile |
| Hosting | Public GitHub repositories, or private ones readable by the API's read-only token. Same-repository PRs only. |

**Not supported:**
- Yarn, pnpm or Bun projects.
- Jest, Mocha, Playwright or Cypress tests.
- Repositories whose `package.json` is only in a subfolder (for example `frontend/` and `backend/` with no root package). npm workspaces with a root `package.json` and lockfile are supported.
- Non-JavaScript ecosystems, such as Python, Ruby, Go, Rust, Java or .NET.
- Linux and Windows.
- PRs from forks.

Tywin never modifies your repository and never installs anything without your explicit command.

## 5. Advanced: an existing local checkout

If you keep a clone elsewhere, for example one with extra local commits, add it through an operator-approved policy instead of managed onboarding.

1. Write a policy file outside the Tywin state directory, for example `~/tywin-policies/myapp.policy.json`:
   ```json
   { "repository": "/Users/you/code/myapp", "revision": "main", "editable": ["src/"], "tests": ["test"],
     "install": true, "loopback": false, "testTimeoutSeconds": 90,
     "model": { "attemptsPerRole": 1, "requestsPerAttempt": 1, "timeoutSeconds": 45 } }
   ```
2. List it in a registry file, `~/tywin-policies/registry.json`:
   ```json
   { "myapp": "./myapp.policy.json" }
   ```
3. Launch with `export TYWIN_API_POLICIES=~/tywin-policies/registry.json` added to the commands in section 2.
4. Go to **Repositories → Advanced: operator-approved policies**. Pick `myapp` once all its readiness checks pass, then add it.

The checkout's `origin` must be the GitHub repository's https or SSH URL. Before PRs can run, their head commits must exist in that checkout (`git fetch origin '+refs/pull/*/head:refs/remotes/origin/pull/*'`). Managed onboarding does this fetch automatically.

## 6. Troubleshooting

| Message | What to do |
| --- | --- |
| *Repository address not accepted* | Use `https://github.com/owner/repo` or `owner/repo`. SSH URLs, other hosts and URLs containing tokens are refused. |
| *GitHub access problem* (not found or private, 401, 403, 429) | Check the spelling. For private repositories, or after hitting the hourly limit, relaunch with a read-only `GH_TOKEN` that can read the repository. |
| *Could not reach GitHub or the Tywin API* | Check your connection and that `git` can reach github.com, then inspect again. If the console says "API offline", relaunch `npm run stack`. |
| *Unsupported project structure* | Each problem shows its fix, for example committing `package-lock.json` or adding `"test": "vitest run"`. If the fix means changing the project, use a compatible repository instead. |
| *Missing dependency prerequisite* | Run the `npm run prepare-dependencies -- owner/repo` command shown, then inspect again. |
| *Already connected* | Follow the link to the repository entry. |
| A shift's job ends with `dependency_install_failed` or `test_results_unavailable` | Dependencies were not cached, or the tests need loopback networking. Prepare dependencies. If needed, add the repository again with loopback allowed. |
| *Another shift holds the scheduler lock* | Only one shift runs at a time. Stop the current one, or wait for it to finish. |

## 7. Viewing the completed overnight evidence

The genuine six-hour economy Night Shift (`shift-4fe6f915-2985-487c-ae16-dcadb0d9415d`) produced these results:
- 6 h 15 min, with 75 GitHub polls;
- 15 of 18 model requests used;
- PRs #1–#5 `repair_validated`, PR #6 `already_passing`.

Its evidence lives on the developer's machine, not in Git. It contains private test diagnostics and its database ties it to that machine's paths. To browse it without rerunning anything paid, launch against the private copy:

```sh
export TYWIN_STATE_ROOT="$HOME/projects/tywin-ai/.tywin/preflight/economy-night-console"   # copy; the original stays untouched
unset GH_TOKEN TYWIN_PUBLICATION_CONFIG
cd web && npm run stack
```

All eight pages then show that run's recorded events, checkpoints, test results, diffs and brief.

**Recorded evidence and new runs are separate.** Each state root has its own shifts and its own evidence. A shift you start writes only to the state root you launched with, so judging in `~/tywin-state` never mixes with or alters the recorded run. Nothing in the console is sample data: empty pages mean that state root has no runs yet.

## 8. Publication (optional, your own repository)

Publishing a validated repair commits it to the PR branch, and merging merges the PR. Both are GitHub writes, so test them only on a repository you own. Each needs its own explicit operator approval from a terminal, using the separate secret and write tokens described in [operator-publication.md](operator-publication.md). The console shows eligibility, required CI and SonarQube checks, and the outcomes, but it can never approve a write. Shifts never publish or merge.
