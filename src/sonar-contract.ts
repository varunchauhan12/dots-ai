export type SonarProject = { projectKey: string; branch?: string };
export type SonarFinding = { rule: string; path: string; line: number | null; message: string };
export type SonarEvidence = {
  project: SonarProject;
  status: 'current' | 'stale' | 'unavailable' | 'unknown';
  expectedRevision: string;
  analyzedRevision: string | null;
  analysisId: string | null;
  analyzedAt: string | null;
  gate: 'OK' | 'ERROR' | 'WARN' | 'NONE' | null;
  findingsStatus: 'available' | 'unavailable' | 'not_applicable';
  findings: SonarFinding[];
};
export type SonarVerification = { baseline: SonarEvidence; candidate: 'not_analyzed' | 'not_applicable'; testVerified: boolean; qualityGateVerified: false };

export function sonarProject(value: unknown): SonarProject {
  const p = value as Partial<SonarProject> | null;
  if (!p || typeof p !== 'object' || Array.isArray(p) || Object.keys(p).some((key) => !['projectKey', 'branch'].includes(key)) ||
      typeof p.projectKey !== 'string' || !/^[\w.:-]{1,200}$/.test(p.projectKey) ||
      (p.branch !== undefined && (typeof p.branch !== 'string' || !/^[\w./-]{1,255}$/.test(p.branch)))) throw new Error('invalid_sonar_project');
  return { projectKey: p.projectKey, ...(p.branch ? { branch: p.branch } : {}) };
}

export function missingSonar(project: SonarProject, expectedRevision: string): SonarEvidence {
  return { project, expectedRevision, status: 'unavailable', analyzedRevision: null, analysisId: null, analyzedAt: null,
    gate: null, findingsStatus: 'not_applicable', findings: [] };
}

export function sonarSummary(verification: SonarVerification): string {
  const { baseline, candidate } = verification;
  return `SonarQube baseline: ${baseline.status}; revision ${baseline.analyzedRevision ?? 'unknown'}; gate ${baseline.gate ?? 'unknown'}; findings ${baseline.findingsStatus} (${baseline.findings.length} included). Candidate: ${candidate === 'not_analyzed' ? 'not analyzed; no candidate quality-gate verification' : 'not applicable'}.`;
}
