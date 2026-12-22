# Tywin first-run guide

Launch Tywin and connect a GitHub repository from the browser. You don't write any JSON or restart anything.

## Requirements

- macOS. Every repair run is confined with the built-in Seatbelt sandbox.
- Node.js 22.18 or later, npm, and git (`node -v`, `git --version`).
- To run repairs (not needed for onboarding): the Tirion CLI, signed in. Check it with `tirion doctor --only provider`.
- Recommended: a read-only GitHub token. Without one, only public repositories work and GitHub allows 60 API requests per hour.

## 1. Install and launch (once)

```sh
cd tywin-ai
npm install
cd web && npm install && npm run build

export TYWIN_API_TOKEN="$(openssl rand -hex 32)"     # console ↔ API secret, generated locally
read -rs 'GH_TOKEN?GitHub token (Enter to skip): '; [[ -n $GH_TOKEN ]] && export GH_TOKEN
mkdir -p ~/tywin-state && export TYWIN_STATE_ROOT=~/tywin-state
npm run stack
```

Open **http://127.0.0.1:4318**. Ctrl-C stops Tywin. Running the same commands again brings back all repositories, shifts and evidence, because everything is stored under `~/tywin-state`.

## 2. Connect a repository

1. Go to **Repositories → Connect a GitHub repository**.
2. Paste `https://github.com/owner/repo` or `owner/repo`, then click **Inspect repository**.
3. Tywin checks access with the server's token and clones the repository into `~/tywin-state/tywin-repositories/`. It then reads the committed `package.json` and `package-lock.json`. Nothing from the repository runs: there is no install, no scripts and no hooks.
4. Review the suggested policy:
   - **Editable source folders:** where specialists may edit code.
   - **Test scripts:** the Vitest scripts that prove a repair.
   - **Offline install** and **loopback network** during tests.
   - **Model limits:** 1 attempt × 1 request per specialist by default.
5. Click **Review and approve**, then **Approve and register**. The repository is registered and its open PRs are discovered.

If the review says some locked dependencies are not in the npm cache, run the command it shows once, from `tywin-ai/` with the same `TYWIN_STATE_ROOT`:

```sh
TYWIN_STATE_ROOT=~/tywin-state npm run prepare-dependencies -- owner/repo
```

This copies only the package manifests into a temporary folder and runs `npm ci --ignore-scripts` there to fill the npm cache. Repair runs install offline from that cache inside the sandbox.

## 3. Run a shift

**Mission Control → Start shift.** Select the repository, tick the PR revisions to repair (they are pinned by exact SHA), and set a duration and a model-request budget. Then start. Watch progress live in **Agent Activity**. Review the results in **Repair Review** and **Morning Brief**.

Tywin never pushes or merges on its own. Publishing a validated patch to GitHub is a separate operator action with its own credential. See [operator-publication.md](operator-publication.md).

## What's supported

- **Projects:** Node.js with npm and a committed `package-lock.json` (v2 or v3).
- **Dependencies:** packages from `registry.npmjs.org` only.
- **Tests:** one-shot Vitest scripts named `test` or `test:<name>`.
- **Layout:** source under `src/`, `lib/` or `app/`, or a workspace folder such as `packages/x/src/`.

Yarn, pnpm, Bun, Jest, Playwright, symlinks, submodules and repositories with more than 2,000 files are reported as unsupported, with the reason.
