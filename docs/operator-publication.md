# Operator runbook: Approve & Commit

Repair Review prepares a reviewed handoff; the actual GitHub write runs from a terminal you control, directly against the loopback Tywin API. The console proxy never forwards `X-Tywin-Approval`, and the API refuses publication requests carrying an `Origin` or `Sec-Fetch-Site` header. The approval file is not a credential. Do not pass credentials through the browser or an agent session.

## Recommended: configure a publish-only API

Use a fine-grained GitHub read credential scoped to the approved repository (Metadata and Pull requests read) and a **separate** fine-grained write credential scoped to that repository (Contents write). Grant neither a branch-protection bypass. Use a credential that allows GitHub checks to run on the published commit, not a workflow's `GITHUB_TOKEN`. Use short-lived credentials where possible. Privately generate a random 32-byte operator secret (`openssl rand -hex 32`), then create this JSON with a private editor. The placeholders below are not credentials:

```json
{
  "operatorSecret": "<64 lowercase hex digits>",
  "credentials": { "read": "<read credential>", "publish": "<contents-write credential>" },
  "repositories": [{ "name": "owner/repo", "repositoryId": 123, "baseRef": "main", "headPrefix": "repairable/" }]
}
```

Use the actual numeric repository ID, the real base branch and a narrow allowlisted PR branch prefix ending in `/`. The existing repository registration must also be enabled and the pinned repair verified. Omit merge credentials and policy fields: this disables Tywin's merge endpoint without changing GitHub's rules or checks.

Store the file outside all repositories (for example, `$HOME/.config/tywin/publication.json`) with mode `0600`. Use a workspace for testing, never the recorded overnight evidence. Start Tywin with the config; `npm start` refuses to start if another API already listens on its port:

```sh
chmod 600 ~/.config/tywin/publication.json
TYWIN_PUBLICATION_CONFIG=~/.config/tywin/publication.json npm start
```

## Perform one reviewed commit

1. In **Repair Review**, open a current, verified repair, inspect its findings and diff, and click **Approve & Commit**. Check the repository, PR, branch, changed files, exact diff and full SHAs in the dialog. **Cancel** performs no write.
2. Select **Download approval file**. This records only the reviewed target and digest. It does not authorize or write anything yet. Treat it as private review data, not as a secret or a transferable authorization.
3. In a second terminal in this checkout, load the same local API secret and publication config, then run the command with the actual download path. Do not echo the secret, put it in a command argument, or paste it into the browser.

   ```sh
   export TYWIN_API_TOKEN="$(cat ~/.config/tywin/api-token)"
   export TYWIN_PUBLICATION_CONFIG=~/.config/tywin/publication.json
   npm run approve-commit -- "$HOME/Downloads/tywin-job-1-approval.json"
   ```

4. The terminal rechecks the job, live eligibility and exact diff digest against the downloaded binding. After inspecting the displayed target, type `COMMIT owner/repo#123` using the actual repository and PR that the terminal prints. Anything else cancels. The client sends one request to the local API, not directly to GitHub. GitHub must still accept the exact current PR head.
5. Click **Refresh publication status** in Repair Review. On success, the persisted commit SHA links to **View on GitHub**. If GitHub rejects the request, inspect the explanation and audit record. If the result is submitted, uncertain, or lost, do not repeat the command; reconcile on GitHub first. Review and merge manually on GitHub after its required checks pass.

## If a result is uncertain

Tywin never resends a write whose result it could not confirm. Repair Review then shows the attempt as *uncertain*, and new attempts for that PR are refused. To recover:

1. Check the PR on GitHub. If a commit titled "Tywin: approved repair for PR #…" is there, the write succeeded; do not try again.
2. If GitHub shows no such commit, reconcile from your terminal. The command reads GitHub with the read credential only. It refuses unless the PR head and its branch still point at the exact approved commit, which proves nothing was written; then it asks you to type `RECONCILE owner/repo#<pr>`:

   ```sh
   export TYWIN_PUBLICATION_CONFIG=~/.config/tywin/publication.json
   TYWIN_STATE_ROOT=~/tywin-state npm run reconcile-publication -- <job-id>
   ```

   The attempt and its audit trail are kept, marked `reconciled_not_applied`. The repair becomes eligible again, and a new commit still needs a fresh **Approve & Commit** and your typed confirmation.

## Direct API reference (advanced)

The commands below document the pre-existing direct API. The merge route is unavailable with the recommended publish-only config. Do not enable it for the Approve & Commit flow.

Each write needs two credentials: the normal API bearer (`TYWIN_API_TOKEN`) and the separate operator secret from the publication config. Publish and merge are separate approvals. Approving a publish never approves a merge.

Background, guarantees and the config format: [local-api.md, Human-approved publication](local-api.md#human-approved-publication).

## Rules

- Review the diff and the exact approval object yourself before each write. Never pipe a `GET` response straight into a `POST`.
- Keep credentials out of process arguments, shell history and logs. The commands below write them to `0600` files with shell builtins (`printf`) or `jq` reading the config file, and pass them to `curl` with `-H @file`.
- Never retry a write whose outcome is `submitted` or `uncertain`. Reconcile it on GitHub first (step 6).
- Do not run these commands from an agent session, a shift, or the console process.
- Merging needs every configured CI **and** SonarQube check to pass on the exact published commit. Tywin does not relax or bypass that gate, and neither should the operator.

## 0. Start the API with publication enabled (once)

The config file must be owned by you, mode `0600`, and stored outside this repository and outside any repaired checkout. Create its operator secret without echoing it:

```sh
export TYWIN_PUBLICATION_FILE="$HOME/.config/tywin/publication.json"   # operator-owned path, outside the repo
umask 077 && mkdir -p "$(dirname "$TYWIN_PUBLICATION_FILE")"
openssl rand -hex 32 > "$HOME/.config/tywin/operator-secret"            # paste into "operatorSecret", then delete this file
# Write the JSON from local-api.md into $TYWIN_PUBLICATION_FILE with your editor, then:
chmod 600 "$TYWIN_PUBLICATION_FILE"
```

From the repository root, in the terminal that runs the API (`TYWIN_API_TOKEN` and `TYWIN_API_POLICIES` already exported):

```sh
TYWIN_PUBLICATION_CONFIG="$TYWIN_PUBLICATION_FILE" npm run api
# or, with the console:  cd web && TYWIN_PUBLICATION_CONFIG="$TYWIN_PUBLICATION_FILE" npm run stack
```

The API removes `TYWIN_PUBLICATION_CONFIG` from its environment after reading it, and `npm run stack` never passes it to the console process. If the file is invalid, readable by others, or reuses another credential, the API refuses to start.

## 1. Prepare a private request directory (each operator terminal)

Run in the operator terminal, which needs `TYWIN_API_TOKEN` and `TYWIN_PUBLICATION_FILE` exported:

```sh
umask 077
API=http://127.0.0.1:4317/api
OP=$(mktemp -d)
printf 'Authorization: Bearer %s\n' "$TYWIN_API_TOKEN" > "$OP/read.headers"
cp "$OP/read.headers" "$OP/write.headers"
jq -r '"X-Tywin-Approval: " + .operatorSecret' "$TYWIN_PUBLICATION_FILE" >> "$OP/write.headers"
JOB=<job-id>    # from Repair Review or `curl -sS -H @"$OP/read.headers" "$API/jobs?status=repaired"`
```

## 2. Review the repair (read-only)

```sh
curl -fsS -H @"$OP/read.headers" "$API/jobs/$JOB" | jq '{
  job: .job | {id, repository, number, title, baseSha, headSha, status, current, runId},
  report: .report | {status, outcome}, diffAvailable,
  before: [.baseline[] | {script, status, total, failed}], after: [.validation[] | {script, status, total, failed}] }'
curl -fsS -H @"$OP/read.headers" -o "$OP/repair.diff" "$API/jobs/$JOB/diff"
less "$OP/repair.diff"
shasum -a 256 "$OP/repair.diff"
```

Continue only if the job is `current`, `repaired`, `repair_validated`, every `after` script passed, and you have read the whole diff. Repair Review in the console shows the same evidence and recomputes the patch digest in the browser.

## 3. Approve and publish the repair

Read the publication state and save the exact publish approval the API proposes:

```sh
curl -fsS -H @"$OP/read.headers" "$API/jobs/$JOB/publication" > "$OP/view.json"
jq '{publish, publication, checks}' "$OP/view.json"
jq -e '.publish.eligible == true' "$OP/view.json" && jq '.publish.approval' "$OP/view.json" > "$OP/publish-approval.json"
cat "$OP/publish-approval.json"
```

Check every field yourself: `baseSha` and `headSha` match the job from step 2, `baseRef` is the configured base, `headRef` is the PR's topic branch, and `patchSha256` is the digest of the diff you read:

```sh
[ "$(jq -r .patchSha256 "$OP/publish-approval.json")" = "$(shasum -a 256 "$OP/repair.diff" | cut -d' ' -f1)" ] && echo "patch digest matches the reviewed diff"
```

If anything differs, stop. Otherwise approve. **This command writes one commit to the PR branch on GitHub:**

```sh
curl -sS -X POST -H @"$OP/write.headers" -H 'Content-Type: application/json' \
  --data-binary @"$OP/publish-approval.json" "$API/jobs/$JOB/publication/publish" | jq .
```

`201` with `"state": "succeeded"` and a `commitSha` means GitHub created the commit. Any other answer has an `error` and a `message`. When a write was attempted, the persisted `operation` is included. A refusal such as `approval_mismatch` or `revision_stale` sent nothing to GitHub. Fetch a fresh view and review again.

## 4. Wait for required checks on the published commit

The repository's CI and SonarQube must run on the new PR head. Re-read until the merge is eligible or clearly blocked:

```sh
curl -fsS -H @"$OP/read.headers" "$API/jobs/$JOB/publication" > "$OP/view.json"
jq '{published: .publication | {id, state, commitSha}, merge, checks}' "$OP/view.json"
```

`checks_pending` means wait. `checks_failed`, `checks_stale`, `checks_unavailable` and `branch_protection_blocked` mean do not merge: investigate on GitHub. Each read may query GitHub, so poll by hand rather than in a loop.

## 5. Approve the merge (separate decision)

```sh
jq -e '.merge.eligible == true and .merge.approval.headSha == .publication.commitSha' "$OP/view.json" \
  && jq '.merge.approval' "$OP/view.json" > "$OP/merge-approval.json"
cat "$OP/merge-approval.json"
```

Confirm on GitHub that the PR's head is that `headSha`, its base is `baseRef`, and every required check passed. **This command merges the pull request on GitHub:**

```sh
curl -sS -X POST -H @"$OP/write.headers" -H 'Content-Type: application/json' \
  --data-binary @"$OP/merge-approval.json" "$API/jobs/$JOB/publication/merge" | jq .
```

Clean up the request directory when you are done:

```sh
rm -r -- "$OP"
```

## 6. If an outcome is `submitted` or `uncertain`

Do not resend. The API also refuses a second attempt (`already_attempted`). Stop the API (Ctrl-C) so the audit database is not being written, copy it into a private directory, and read the copy. The database uses WAL mode, so `sqlite3 -readonly` cannot open it directly, and querying the original could change its files.

```sh
umask 077
EVIDENCE=$(mktemp -d)
cp -p .tywin/publication/operations.sqlite* "$EVIDENCE/"
sqlite3 "$EVIDENCE/operations.sqlite" \
  "SELECT id, action, approved_head, json_extract(payload,'\$.state'), json_extract(payload,'\$.commitSha') FROM operations WHERE job_id = $JOB;" \
  "SELECT seq, timestamp, kind FROM audit WHERE operation_id IN (SELECT id FROM operations WHERE job_id = $JOB) ORDER BY seq;"
```

Compare the operation ID, approved head and audit trail with the PR's commits and merge state on GitHub. Keep the database as evidence. Do not delete it to make a retry possible. Finish any remaining step by hand on GitHub only after you know what happened.
