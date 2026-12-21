import { setTimeout as delay } from 'node:timers/promises';
import { missingSonar, sonarProject } from './sonar-contract.ts';
import type { SonarEvidence, SonarFinding, SonarProject } from './sonar-contract.ts';

const sha = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i;
const key = /^[\w-]{1,128}$/;
const origin = 'https://sonarcloud.io';
export type ReadSonar = (project: SonarProject, revision: string, signal?: AbortSignal) => Promise<SonarEvidence>;

export function sonarClient({ token, request = fetch, timeoutMs = 3000, retryMs = 200 }: {
  token?: string; request?: typeof fetch; timeoutMs?: number; retryMs?: number;
} = {}): ReadSonar {
  async function get<T>(path: string, query: Record<string, string>, signal?: AbortSignal): Promise<T | null> {
    const url = new URL(path, origin);
    url.search = new URLSearchParams(query).toString();
    for (let attempt = 0; attempt < 2 && !signal?.aborted; attempt++) {
      const timeout = AbortSignal.timeout(timeoutMs);
      try {
        const response = await request(url, { redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
        if (response.ok) return await response.json() as T;
        await response.body?.cancel();
        if (response.status !== 429 && response.status < 500) return null;
      } catch { /* Do not persist upstream errors, headers, or response bodies. */ }
      if (attempt === 0) {
        try { await delay(retryMs, undefined, { signal }); } catch { return null; }
      }
    }
    return null;
  }
  return async (input, revision, parent) => {
    const project = sonarProject(input);
    const evidence = missingSonar(project, revision);
    const timeout = AbortSignal.timeout(8000);
    const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
    const branch = project.branch ? { branch: project.branch } : {} as Record<string, string>;
    const latest = async () => {
      const result = await get<{ analyses?: { revision?: string; key?: string; date?: string }[] }>('/api/project_analyses/search',
        { ...branch, project: project.projectKey, ps: '1' }, signal);
      return Array.isArray(result?.analyses) ? result.analyses[0] : undefined;
    };
    const analysis = await latest();
    if (!analysis || typeof analysis.key !== 'string' || !key.test(analysis.key)) return evidence;
    evidence.analysisId = analysis.key;
    evidence.analyzedAt = typeof analysis.date === 'string' && Number.isFinite(Date.parse(analysis.date)) ? analysis.date : null;
    evidence.analyzedRevision = typeof analysis.revision === 'string' && sha.test(analysis.revision) ? analysis.revision.toLowerCase() : null;
    evidence.status = !evidence.analyzedRevision ? 'unknown' : evidence.analyzedRevision === revision.toLowerCase() ? 'current' : 'stale';
    const gate = await get<{ projectStatus?: { status?: string } }>('/api/qualitygates/project_status', { analysisId: analysis.key }, signal);
    const status = gate?.projectStatus?.status;
    if (status === 'OK' || status === 'ERROR' || status === 'WARN' || status === 'NONE') evidence.gate = status;
    if (evidence.status !== 'current') return evidence;
    evidence.findingsStatus = 'unavailable';
    const response = await get<{ issues?: unknown[] }>('/api/issues/search',
      { ...branch, componentKeys: project.projectKey, resolved: 'false', ps: '30' }, signal);
    if (!Array.isArray(response?.issues) || (await latest())?.key !== analysis.key) return evidence;
    evidence.findingsStatus = 'available';
    const prefix = `${project.projectKey}:`;
    const clean = (value: string) => token ? value.split(token).join('[redacted]') : value;
    evidence.findings = response.issues.slice(0, 30).flatMap((value): SonarFinding[] => {
      const item = value as { component?: string; rule?: string; line?: number; message?: string } | null;
      if (typeof item?.component !== 'string' || !item.component.startsWith(prefix) || typeof item.rule !== 'string' || typeof item.message !== 'string') return [];
      const path = item.component.slice(prefix.length);
      if (!path || path.length > 240 || path.split('/').some((part) => !part || part === '..' || part === '.') || /[\\\x00-\x1f]/.test(path)) return [];
      return [{ path: clean(path), rule: clean(item.rule).slice(0, 100), line: Number.isSafeInteger(item.line) && item.line! > 0 ? item.line! : null,
        message: clean(item.message).slice(0, 500) }];
    });
    return evidence;
  };
}

export const readSonar: ReadSonar = (project, revision, signal) => sonarClient({ token: process.env.TYWIN_SONAR_TOKEN })(project, revision, signal);
