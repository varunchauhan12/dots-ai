/**
 * SonarQube Cloud evidence as recorded by the backend. Baseline analysis (the PR head as SonarQube last
 * analyzed it) and repaired-candidate verification are always shown separately: Tywin never analyzes a
 * candidate, so a baseline gate is never presented as evidence about a repair. Missing data is shown as
 * missing, never as a pass.
 */
import type { ReactNode } from 'react';
import type { SonarEvidence, SonarProject, SonarVerification } from '../api/types.ts';
import { dateTime, shortSha } from '../lib/format.ts';
import { Badge, KeyValue, Label, Mono } from './ui.tsx';

type Tone = Parameters<typeof Badge>[0]['tone'];

export const BASELINE_LABEL: Record<SonarEvidence['status'], string> = {
  current: 'Baseline analysis',
  stale: 'Stale analysis',
  unavailable: 'Analysis unavailable',
  unknown: 'Analysis revision unknown',
};

export function baselineExplanation(evidence: SonarEvidence): string {
  switch (evidence.status) {
    case 'current': return 'SonarQube analyzed exactly this pull request head before any repair.';
    case 'stale': return `The latest analysis is for ${shortSha(evidence.analyzedRevision)}, not the analyzed head ${shortSha(evidence.expectedRevision)}. Its gate and findings do not describe this revision.`;
    case 'unknown': return 'The latest analysis has no usable revision, so it cannot be matched to this pull request head.';
    case 'unavailable': return 'Analysis history could not be read or was empty. No quality result is available.';
  }
}

function gateTone(evidence: SonarEvidence): Tone {
  if (evidence.status !== 'current') return 'muted';
  return evidence.gate === 'OK' ? 'ok' : evidence.gate === 'ERROR' ? 'bad' : evidence.gate === 'WARN' ? 'gold' : 'muted';
}

export function BaselineBadge({ evidence }: { evidence: SonarEvidence }) {
  const tone: Tone = evidence.status === 'current' ? 'info' : evidence.status === 'stale' ? 'gold' : 'muted';
  return <Badge tone={tone} title={baselineExplanation(evidence)}>{BASELINE_LABEL[evidence.status]}</Badge>;
}

export function GateBadge({ evidence }: { evidence: SonarEvidence }) {
  if (evidence.gate === null) return <Badge tone="muted">Gate not recorded</Badge>;
  const scope = evidence.status === 'current' ? '' : ' (other revision)';
  return <Badge tone={gateTone(evidence)}>Gate {evidence.gate}{scope}</Badge>;
}

export function CandidateBadge({ verification }: { verification: SonarVerification }) {
  return verification.candidate === 'not_analyzed'
    ? <Badge tone="muted" title="Tywin does not run SonarQube on repaired candidates.">Repaired candidate: not analyzed</Badge>
    : <Badge tone="muted">No repaired candidate</Badge>;
}

/** One-line summary for lists (Morning Brief entries). */
export function SonarLine({ verification }: { verification: SonarVerification | undefined }) {
  if (!verification) return <span className="text-2xs text-ink-4">SonarQube not configured for this run</span>;
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <BaselineBadge evidence={verification.baseline} />
      {verification.baseline.status !== 'unavailable' && <GateBadge evidence={verification.baseline} />}
      <CandidateBadge verification={verification} />
    </span>
  );
}

export function SonarProjectLine({ project }: { project: SonarProject | undefined }) {
  if (!project) return <span className="text-ink-3">Not configured</span>;
  return <span><Mono className="text-ink-2">{project.projectKey}</Mono>{project.branch && <span className="text-ink-3"> · branch <Mono>{project.branch}</Mono></span>}</span>;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div><Label>{label}</Label><div className="mt-2 space-y-2">{children}</div></div>;
}

/** Full evidence panel body (Repair Review, Repository latest evidence). */
export function SonarEvidencePanel({ verification, compact }: { verification: SonarVerification | undefined; compact?: boolean }) {
  if (!verification) {
    return <p className="px-5 py-4 text-xs leading-relaxed text-ink-3">SonarQube was not configured for this run, so no quality evidence was recorded.</p>;
  }
  const { baseline } = verification;
  return (
    <div className="space-y-5 px-5 py-4">
      <Row label="Baseline analysis">
        <div className="flex flex-wrap items-center gap-1.5"><BaselineBadge evidence={baseline} />{baseline.status !== 'unavailable' && <GateBadge evidence={baseline} />}</div>
        <p className="text-xs leading-relaxed text-ink-3">{baselineExplanation(baseline)}</p>
        {!compact && (
          <KeyValue items={[
            ['Project', <SonarProjectLine project={baseline.project} />],
            ['Pull request head', <Mono title={baseline.expectedRevision}>{shortSha(baseline.expectedRevision)}</Mono>],
            ['Analyzed revision', baseline.analyzedRevision ? <Mono title={baseline.analyzedRevision}>{shortSha(baseline.analyzedRevision)}</Mono> : 'Not recorded'],
            ['Analyzed', baseline.analyzedAt ? dateTime(baseline.analyzedAt) : 'Not recorded'],
          ]} />
        )}
      </Row>
      {!compact && baseline.status === 'current' && (
        <Row label={`Unresolved findings${baseline.findingsStatus === 'available' ? ` · ${baseline.findings.length}` : ''}`}>
          {baseline.findingsStatus !== 'available' ? <p className="text-xs text-ink-3">Findings were not available for this analysis.</p>
            : baseline.findings.length === 0 ? <p className="text-xs text-ink-3">No unresolved findings were returned.</p>
            : (
              <ul className="space-y-1.5">
                {baseline.findings.map((finding, index) => (
                  <li key={`${finding.rule}-${finding.path}-${finding.line}-${index}`} className="text-xs leading-relaxed">
                    <Mono className="text-ink-2">{finding.path}{finding.line ? `:${finding.line}` : ''}</Mono>
                    <span className="text-ink-4"> · {finding.rule}</span>
                    <p className="text-ink-3">{finding.message}</p>
                  </li>
                ))}
              </ul>
            )}
        </Row>
      )}
      <Row label="Repaired-candidate verification">
        <div className="flex flex-wrap items-center gap-1.5">
          <CandidateBadge verification={verification} />
          <Badge tone={verification.testVerified ? 'ok' : 'muted'}>{verification.testVerified ? 'Test-verified' : 'Not test-verified'}</Badge>
          <Badge tone="muted">Not quality-gate verified</Badge>
        </div>
        <p className="text-xs leading-relaxed text-ink-3">
          {verification.candidate === 'not_analyzed'
            ? 'The repaired candidate was not analyzed by SonarQube. Only the policy tests verify it; the baseline gate above does not certify the repair.'
            : 'No repair was proposed, so there is no candidate to verify.'}
        </p>
      </Row>
    </div>
  );
}
