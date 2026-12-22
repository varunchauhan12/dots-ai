import { spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import type { Policy } from './external-policy.ts';

const gitEnv = { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' };
const cap = 24 * 1024 * 1024;

function git(cwd: string, args: string[], allowed = [0]) {
  const run = spawnSync('git', ['--no-pager', '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd, env: gitEnv, timeout: 20_000, maxBuffer: cap,
  });
  if (run.error || run.status === null || !allowed.includes(run.status)) throw new Error('git_command_failed');
  return run.stdout;
}

export function authorize(policy: Policy, state: string) {
  const repository = realpathSync(policy.repository);
  const within = relative(state, repository);
  if (!within || (within !== '..' && !within.startsWith('../') && !isAbsolute(within))) throw new Error('unauthorized_repository');
  const top = git(repository, ['rev-parse', '--show-toplevel']).toString().trim();
  if (realpathSync(top) !== repository) throw new Error('authorization_must_name_git_root');
  const commit = git(repository, ['rev-parse', '--verify', '--end-of-options', `${policy.revision}^{commit}`]).toString().trim();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw new Error('invalid_commit');
  return { ...policy, repository, commit };
}

export type Target = ReturnType<typeof authorize>;

export function githubOrigin(repository: string) {
  // Inspect the raw origin without applying Git URL rewrite rules or calling a credential helper.
  const remote = git(repository, ['config', '--local', '--get', 'remote.origin.url']).toString().trim();
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w-]+\/[\w.-]+)$/i.exec(remote);
  if (!match) throw new Error('unsupported_github_origin');
  return match[1].replace(/\.git$/i, '').toLowerCase();
}
export type Tracked = { path: string; mode: number };

export function snapshotCommit(target: Target, workspace: string): Tracked[] {
  const entries = git(target.repository, ['ls-tree', '-rz', '--full-tree', target.commit]).toString().split('\0').filter(Boolean);
  if (!entries.length || entries.length > 2_000) throw new Error('unsupported_tree_size');
  let total = 0;
  return entries.map((entry) => {
    const match = /^(100644|100755) blob ([a-f0-9]+)\t([\s\S]+)$/.exec(entry);
    if (!match) throw new Error('unsupported_git_entry'); // No links, submodules, or devices.
    const [, mode, oid, path] = match;
    if (path.split('/').some((part) => !part || /^\.{1,2}$|^\.git$|^\.tywin(?:-|$)|^node_modules$|^\.npmrc$|^\.env(?:\.|$)/i.test(part)) ||
      /[\x00-\x1f\\]/.test(path)) throw new Error('unsafe_tracked_path');
    const data = git(target.repository, ['cat-file', 'blob', oid]);
    total += data.length;
    if (total > cap) throw new Error('unsupported_tree_size');
    const output = join(workspace, path);
    mkdirSync(dirname(output), { recursive: true });
    const permissions = mode === '100755' ? 0o755 : 0o644;
    writeFileSync(output, data, { flag: 'wx', mode: permissions });
    return { path, mode: permissions };
  });
}

export function gitDiff(root: string, changed: string[]) {
  return changed.map((path) => {
    const text = git(root, ['diff', '--no-index', '--no-color', '--no-ext-diff', '--no-textconv', '--', `before/${path}`, `after/${path}`], [1]).toString();
    return text.replace(/^diff --git a\/before\/(\S+) b\/after\/(\S+)$/m, 'diff --git a/$1 b/$2')
      .replace(/^--- a\/before\/(\S+)(\t?)$/m, '--- a/$1$2')
      .replace(/^\+\+\+ b\/after\/(\S+)(\t?)$/m, '+++ b/$1$2');
  }).join('');
}

/** A file's committed contents at the authorized commit, or null if it is not tracked there. Never reads the working tree. */
export function committedFile(target: Target, path: string) {
  if (!/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(path) || path.split('/').includes('..')) throw new Error('invalid_path');
  try { return git(target.repository, ['show', '--end-of-options', `${target.commit}:${path}`]).toString('utf8'); } catch { return null; }
}
