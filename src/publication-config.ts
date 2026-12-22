import { closeSync, fstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openArtifact } from './api-artifacts.ts';
import { repositoryName } from './github.ts';
import { branchRef, publicationGitHub } from './publication-github.ts';
import type { RequiredCheck } from './publication-github.ts';
import type { createQueue } from './queue.ts';
import { createPublication } from './publication.ts';
import type { PublicationPolicy } from './publication.ts';

const invalid = () => new Error('invalid_publication_config');
const accessToken = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{20,512}$/.test(value);
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
function record(value: unknown, keys: string[], optional: string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      !keys.every((key) => Object.hasOwn(value, key)) ||
      Object.keys(value).some((key) => !keys.includes(key) && !optional.includes(key))) throw invalid();
  return value as Record<string, unknown>;
}

export function parsePublicationConfig(value: unknown, reserved: (string | undefined)[]) {
  const { operatorSecret, credentials, repositories } = record(value, ['operatorSecret', 'credentials', 'repositories']);
  const { read, publish, merge } = record(credentials, ['read', 'publish'], ['merge']);
  if (typeof operatorSecret !== 'string' || !/^[a-f0-9]{64}$/.test(operatorSecret) ||
      !accessToken(read) || !accessToken(publish) || (merge !== undefined && !accessToken(merge))) throw invalid();
  const secrets = merge === undefined ? [operatorSecret, read, publish] : [operatorSecret, read, publish, merge];
  if (new Set(secrets).size !== secrets.length || secrets.some((secret) => reserved.includes(secret)) ||
      !Array.isArray(repositories) || !repositories.length || repositories.length > 20) throw invalid();
  const policies = new Map<string, PublicationPolicy>();
  for (const item of repositories) {
    const { name: input, repositoryId, baseRef, headPrefix, checks, mergeMethod } = record(item,
      ['name', 'repositoryId', 'baseRef', 'headPrefix'], merge ? ['checks', 'mergeMethod'] : []);
    if (typeof input !== 'string' || !positive(repositoryId) || !branchRef(baseRef) || typeof headPrefix !== 'string' ||
        !headPrefix.endsWith('/') || !branchRef(`${headPrefix}branch`) || baseRef.startsWith(headPrefix)) throw invalid();
    const name = repositoryName(input);
    if (policies.has(name)) throw invalid();
    if (!merge) {
      policies.set(name, { repositoryId, baseRef, headPrefix, checks: [] });
      continue;
    }
    if (!Array.isArray(checks) || checks.length < 2 || checks.length > 16 ||
        (mergeMethod !== 'merge' && mergeMethod !== 'squash' && mergeMethod !== 'rebase')) throw invalid();
    const required = checks.map((entry): RequiredCheck => {
      const { kind, name, appId } = record(entry, ['kind', 'name', 'appId']);
      if ((kind !== 'ci' && kind !== 'sonar') || typeof name !== 'string' || !name.trim() || name.length > 160 || !positive(appId)) throw invalid();
      return { kind, name, appId };
    });
    if (!required.some(({ kind }) => kind === 'ci') || !required.some(({ kind }) => kind === 'sonar') ||
        new Set(required.map(({ name, appId }) => `${appId}:${name}`)).size !== required.length) throw invalid();
    policies.set(name, { repositoryId, baseRef, headPrefix, checks: required, mergeMethod });
  }
  return { operatorSecret, credentials: { read, publish, merge }, policies };
}

export function readPublicationConfig(input: string, apiToken: string) {
  const file = openArtifact(input);
  if (!file) throw invalid();
  try {
    const stat = fstatSync(file.fd);
    if (stat.size > 32 * 1024 || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()) throw invalid();
    return parsePublicationConfig(JSON.parse(readFileSync(file.fd, 'utf8')),
      [apiToken, process.env.GH_TOKEN, process.env.GITHUB_TOKEN, process.env.TYWIN_SONAR_TOKEN, process.env.TYWIN_DISCORD_WEBHOOK_URL]);
  } finally { closeSync(file.fd); }
}

export function publicationFromFile(root: string, input: string, apiToken: string, queue: Pick<ReturnType<typeof createQueue>, 'snapshot'>) {
  const config = readPublicationConfig(resolve(root, input), apiToken);
  return createPublication(root, queue.snapshot, config.operatorSecret, config.policies, publicationGitHub(config.credentials));
}
