/** Operator-facing explanations for the API's machine-readable error codes. */
import { ApiError } from '../api/client.ts';

const MESSAGES: Record<string, string> = {
  network_error: 'The console server is not responding. Check that `npm run dev` or `npm start` is still running in web/.',
  backend_unreachable: 'The Tywin API is not reachable on its loopback port. Start it with `npm run api` in the repository root.',
  backend_timeout: 'The Tywin API did not answer in time.',
  unauthorized: 'The Tywin API rejected the console token. Start the API and the console with the same TYWIN_API_TOKEN.',
  host_not_allowed: 'This console only answers on 127.0.0.1 and localhost.',
  origin_not_allowed: 'The request came from a different origin and was refused.',
  cross_site_request: 'The request was cross-site and was refused.',
  csrf_check_failed: 'The request failed the console CSRF check.',
  invalid_registration: 'Enter a repository and a policy alias only.',
  invalid_github_repository: 'Use the GitHub owner/repository format, for example acme/stockroom.',
  policy_not_found: 'No policy is configured under this alias. Aliases come from the TYWIN_API_POLICIES file on the server.',
  repository_already_registered: 'This repository is already registered.',
  github_origin_mismatch: "The policy's local checkout does not have this GitHub repository as its origin.",
  unsupported_github_origin: "The policy checkout's origin is not a supported GitHub remote.",
  unauthorized_repository: 'The policy does not authorize this repository.',
  invalid_external_policy: 'The policy file behind this alias is invalid.',
  invalid_model_limits: 'The policy file has invalid model limits.',
  invalid_test_timeout: 'The policy file has an invalid test timeout.',
  authorization_must_name_git_root: 'The policy must point at the root of a Git checkout.',
  git_command_failed: 'Git could not read the policy checkout.',
  invalid_commit: 'The policy revision does not resolve to a commit.',
  github_http_404: 'GitHub could not find this repository with the configured credentials.',
  github_http_401: 'GitHub rejected the server credentials (GH_TOKEN).',
  github_http_403: 'GitHub refused the request. Check the server token permissions or rate limit.',
  github_repository_identity_mismatch: 'GitHub reported a different repository identity than expected.',
  queue_busy: 'The queue is busy: a shift is running a job or another discovery is in progress. Try again shortly.',
  policy_file_missing: 'The policy file behind this alias does not exist on the server.',
  checkout_not_found: 'The local checkout named by the policy does not exist.',
  checkout_unavailable: 'The local checkout named by the policy could not be read.',
  package_json_missing: 'package.json is not committed at the policy revision.',
  test_script_missing: 'A policy test script is not defined in package.json at the policy revision.',
  lockfile_missing: 'The policy installs dependencies, but package-lock.json is not committed at the policy revision.',
  repository_paused: 'This repository is paused. Enable it before discovering its pull requests.',
  discovery_failed: 'GitHub discovery failed. Check the API server log and its GitHub credentials (GH_TOKEN).',
  github_http_429: 'GitHub rate-limited the API server. Set a read-only GH_TOKEN for the API or wait for the limit to reset.',
  shift_scheduler_busy: 'Another shift holds the scheduler lock. Stop or finish it first.',
  shift_already_ended: 'This shift has already ended.',
  invalid_shift_repositories: 'Choose between 1 and 100 repositories.',
  invalid_shift_limits: 'One of the shift limits is outside the allowed range.',
  invalid_shift_config: 'The shift configuration is invalid.',
  invalid_shift_authorized_pull_requests: 'The authorized pull request list is invalid. Each entry needs a shift repository, a PR number and full base and head SHAs, without duplicates.',
  shift_repository_not_registered: 'Every shift repository must be registered first.',
  shift_not_found: 'This shift does not exist.',
  job_not_found: 'This job does not exist.',
  repository_not_found: 'This repository is not registered, or has no results in this brief.',
  artifact_not_found: 'This artifact has not been published yet.',
  too_many_event_streams: 'The API is at its limit of 16 live event streams. Close other console tabs.',
  event_cursor_expired: 'The event log was truncated; replaying from the start.',
  body_too_large: 'The request is larger than 32 KiB.',
  internal_error: 'The Tywin API reported an internal error.',
};

export function explain(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.kind === 'unauthorized') return MESSAGES.unauthorized!;
    return MESSAGES[error.code] ?? `The request failed (${error.code}).`;
  }
  return 'Something went wrong.';
}

export function errorCode(error: unknown): string | null {
  return error instanceof ApiError ? error.code : null;
}
