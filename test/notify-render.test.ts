import { describe, expect, test } from 'vitest';
import type { BriefSummary, TestTotals } from '../src/notify-contract.ts';
import { EMBED_LIMITS, bar, discordPayload, formatDuration } from '../src/notify-discord.ts';

const tests = (passed: number, failed: number, jobs = 1): TestTotals => ({ jobs, notRecorded: 0, scripts: jobs, passed, failed, pending: 0, unavailable: 0 });
const none: TestTotals = { jobs: 0, notRecorded: 0, scripts: 0, passed: 0, failed: 0, pending: 0, unavailable: 0 };

function summary(overrides: Partial<BriefSummary> = {}): BriefSummary {
  return {
    shiftId: 'shift-4fe6f915-2985-487c-ae16-dcadb0d9415d', reason: 'duration_elapsed', startedAt: '2026-12-21T19:36:04.700Z', endedAt: '2026-12-22T01:51:04.704Z',
    windowSeconds: 22_500, wallMs: 22_500_004, runtimeMs: 22_500_003, executionMs: 313_008, idleMs: 22_186_995, downtimeMs: 0,
    repositories: [{ label: 'repository-1', discovered: 6, processed: 6, healthy: 1, verifiedRepairs: 5, unresolved: 0, skipped: 0 }],
    totals: { discovered: 6, processed: 6, healthy: 1, verifiedRepairs: 5, unresolved: 0, skipped: 0, failuresEliminated: 55 },
    unresolved: [], unresolvedOmitted: 0,
    tests: { before: tests(745, 55, 6), after: tests(665, 0, 5) },
    recovery: {},
    sonar: { jobsWithEvidence: 0, jobsWithoutConfiguration: 6, baseline: { current: 0, stale: 0, unavailable: 0, unknown: 0 },
      gates: { OK: 0, ERROR: 0, WARN: 0, NONE: 0, unknown: 0 }, candidatesNotAnalyzed: 0 },
    model: { observed: 15, charged: 15, ceiling: 18, attemptsWithoutCount: 0 },
    ...overrides,
  };
}

const render = (value: BriefSummary) => {
  const payload = discordPayload(value);
  const embed = payload.embeds[0]!;
  const field = (name: string) => embed.fields.find((item) => item.name === name)?.value;
  return { payload, embed, field, text: JSON.stringify(payload) };
};

function expectWithinLimits(embed: ReturnType<typeof render>['embed']) {
  expect(embed.title.length).toBeLessThanOrEqual(EMBED_LIMITS.title);
  expect(embed.description.length).toBeLessThanOrEqual(EMBED_LIMITS.description);
  expect(embed.fields.length).toBeLessThanOrEqual(EMBED_LIMITS.fields);
  for (const field of embed.fields) {
    expect(field.name.length).toBeLessThanOrEqual(EMBED_LIMITS.fieldName);
    expect(field.value.length).toBeGreaterThan(0);
    expect(field.value.length).toBeLessThanOrEqual(EMBED_LIMITS.fieldValue);
  }
  const total = embed.title.length + embed.description.length + embed.footer.text.length + embed.fields.reduce((sum, item) => sum + item.name.length + item.value.length, 0);
  expect(total).toBeLessThanOrEqual(EMBED_LIMITS.total);
}

describe('Discord Morning Brief', () => {
  test('successful shift: headline metrics, test bars, budget and a next action', () => {
    const { payload, embed, field, text } = render(summary());
    expect(payload.allowed_mentions).toEqual({ parse: [] });
    expect(embed).toMatchObject({ title: 'Your Morning Brief', color: 0xd5bc86, timestamp: '2026-12-22T01:51:04.704Z' });
    expect(embed.description).toBe('Tywin verified **5 repairs** across 1 repository, eliminating 55 failing tests. 1 PR already passed and needed no change. Nothing needs your attention.');
    expect(embed.fields.slice(0, 6)).toEqual([
      { name: 'Verified repairs', value: '**5**', inline: true }, { name: 'Tests fixed', value: '**55**', inline: true },
      { name: 'Healthy PRs', value: '**1**', inline: true }, { name: 'Duration', value: '**6h 15m**', inline: true },
      { name: 'Model requests', value: '**15 of 18**', inline: true }, { name: 'Not selected', value: '**0**', inline: true },
    ]);
    expect(field('Tests before → after')).toBe('Before  `█████████░`  745/800 passing · 55 failing\nAfter   `██████████`  665/665 passing');
    expect(field('Repositories')).toBe('**repository-1** · 5 repaired · 1 healthy');
    expect(field('Model budget')).toBe('`████████░░` 83% used · 15 of 18 charged');
    expect(field('Recovery')).toBe('No interruptions');
    expect(field('SonarQube')).toBeUndefined();
    expect(JSON.stringify(embed)).not.toContain('SonarQube');
    expect(field('Next')).toBe('• Review 5 verified patches in Repair Review, then Approve & Commit the ones you accept.');
    expect(field('Needs attention')).toBeUndefined();
    // Identifiers and codes stay in the footer, not in the report body.
    expect(embed.description + embed.fields.map((item) => item.value).join('')).not.toMatch(/shift-|duration_elapsed|repair_validated/);
    expect(embed.footer.text).toBe('Tywin AI · shift-4fe6f915-2985-487c-ae16-dcadb0d9415d · window complete · counts only, no code, diffs, test output or PR titles');
    expect(text).not.toMatch(/@everyone|@here/);
    expectWithinLimits(embed);
  });

  test('partially successful shift: genuine failures keep their reasons, scope skips are only a count', () => {
    const { embed, field } = render(summary({
      reason: 'stop_requested', wallMs: 2_712_000,
      repositories: [
        { label: 'acme/web_app', discovered: 5, processed: 2, healthy: 0, verifiedRepairs: 1, unresolved: 1, skipped: 3 },
        { label: 'acme/api', discovered: 6, processed: 1, healthy: 1, verifiedRepairs: 0, unresolved: 0, skipped: 5 },
      ],
      totals: { discovered: 11, processed: 3, healthy: 1, verifiedRepairs: 1, unresolved: 1, skipped: 8, failuresEliminated: 7 },
      unresolved: [{ label: 'acme/web_app', pr: 2, outcome: 'shift_stop_requested' }],
      tests: { before: tests(203, 11, 3), after: tests(70, 0, 1) }, model: { observed: 4, charged: 4, ceiling: 12, attemptsWithoutCount: 0 },
    }));
    expect(embed.description).toBe('Tywin verified **1 repair** across 2 repositories, eliminating 7 failing tests. 1 PR already passed and needed no change. 1 PR needs your attention. 8 PRs were not selected for repair.');
    expect(field('Not selected')).toBe('**8**');
    expect(field('Duration')).toBe('**45m 12s**');
    // Repository names are Markdown-escaped so they can never format the message.
    expect(field('Repositories')).toBe('**acme/web\\_app** · 1 repaired · 1 unresolved · 3 not selected\n**acme/api** · 1 healthy · 5 not selected');
    expect(field('Needs attention')).toBe('**acme/web\\_app** #2 · shift stopped before it finished');
    expect(field('Next')).toBe('• Review 1 verified patch in Repair Review, then Approve & Commit the ones you accept.\n• Look into 1 unresolved PR before the next shift.');
    expect(JSON.stringify(embed)).not.toContain('pr_not_authorized');
    expectWithinLimits(embed);
  });

  test('monitoring-only shift: no repair section, a clear summary and a seconds-accurate duration', () => {
    const { embed, field } = render(summary({
      reason: 'stop_requested', wallMs: 26_480, runtimeMs: 26_000, executionMs: 1_000, idleMs: 25_000,
      repositories: [{ label: 'repository-1', discovered: 6, processed: 0, healthy: 0, verifiedRepairs: 0, unresolved: 0, skipped: 6 },
        { label: 'repository-2', discovered: 5, processed: 0, healthy: 0, verifiedRepairs: 0, unresolved: 0, skipped: 5 }],
      totals: { discovered: 11, processed: 0, healthy: 0, verifiedRepairs: 0, unresolved: 0, skipped: 11, failuresEliminated: 0 },
      tests: { before: none, after: none }, model: { observed: 0, charged: 0, ceiling: 0, attemptsWithoutCount: 0 },
    }));
    expect(embed.description).toBe('Monitoring only: Tywin watched 11 PRs across 2 repositories for 26s and was not asked to repair any. 11 PRs were not selected for repair.');
    expect(field('Duration')).toBe('**26s**');
    expect(field('Tests before → after')).toBeUndefined();
    expect(field('Model requests')).toBe('**0 of 0**');
    expect(field('Model budget')).toBe('Model calls disabled for this shift (ceiling 0)');
    expect(field('Next')).toBe('• Authorize the PRs you want repaired when you start the next shift.');
    expectWithinLimits(embed);
  });

  test('authorized PRs already settled at the same revision are not described as unrequested work', () => {
    const { embed, field } = render(summary({
      reason: 'stop_requested', wallMs: 3_000, repositories: [
        { label: 'repository-1', discovered: 6, processed: 0, healthy: 0, verifiedRepairs: 0, unresolved: 0, skipped: 5 },
        { label: 'repository-2', discovered: 5, processed: 0, healthy: 0, verifiedRepairs: 0, unresolved: 0, skipped: 4 }],
      totals: { discovered: 11, processed: 0, healthy: 0, verifiedRepairs: 0, unresolved: 0, skipped: 9, failuresEliminated: 0 },
      tests: { before: none, after: none }, model: { observed: 0, charged: 0, ceiling: 0, attemptsWithoutCount: 0 },
    }));
    expect(embed.description).toBe('Tywin watched 11 PRs across 2 repositories for 3s. No authorized PR needed new work. 9 PRs were not selected for repair.');
    expect(embed.description).not.toContain('Monitoring only');
    expect(field('Next')).toBe('• No action needed.');
  });

  test('failed shift: no verified repair, reasons in plain words, unknown codes never shown raw', () => {
    const { embed, field } = render(summary({
      wallMs: 900_000, repositories: [{ label: 'repository-1', discovered: 2, processed: 2, healthy: 0, verifiedRepairs: 0, unresolved: 2, skipped: 0 }],
      totals: { discovered: 2, processed: 2, healthy: 0, verifiedRepairs: 0, unresolved: 2, skipped: 0, failuresEliminated: 0 },
      unresolved: [{ label: 'repository-1', pr: 3, outcome: 'review_rejected' }, { label: 'repository-1', pr: 5, outcome: 'some_new_code<@123>' }],
      tests: { before: tests(120, 13, 2), after: none }, model: { observed: 6, charged: 6, ceiling: 6, attemptsWithoutCount: 1 },
    }));
    expect(embed.description).toBe('Tywin worked on 2 PRs across 1 repository and verified no repair. 2 PRs need your attention.');
    expect(field('Needs attention')).toBe('**repository-1** #3 · Reviewer rejected the patch\n**repository-1** #5 · some new code');
    expect(field('Tests before → after')).toBe('Before  `█████████░`  120/133 passing · 13 failing\nAfter   not recorded');
    expect(field('Model budget')).toBe('`██████████` 100% used · 6 of 6 charged\n1 attempt without a count');
    expect(field('Next')).toBe('• Look into 2 unresolved PRs before the next shift.\n• Check provider usage: some model attempts reported no count.');
    expect(JSON.stringify(embed)).not.toMatch(/<@|some_new_code/);
    expectWithinLimits(embed);
  });

  test('healthy-only shift: reads as a clean bill of health, not a failed repair', () => {
    const { embed, field } = render(summary({
      reason: 'stop_requested', wallMs: 19_400, repositories: [
        { label: 'repository-1', discovered: 6, processed: 1, healthy: 1, verifiedRepairs: 0, unresolved: 0, skipped: 5 },
        { label: 'repository-2', discovered: 5, processed: 1, healthy: 1, verifiedRepairs: 0, unresolved: 0, skipped: 4 }],
      totals: { discovered: 11, processed: 2, healthy: 2, verifiedRepairs: 0, unresolved: 0, skipped: 9, failuresEliminated: 0 },
      tests: { before: tests(213, 0, 2), after: { ...none, jobs: 2, notRecorded: 2 } }, model: { observed: 0, charged: 0, ceiling: 0, attemptsWithoutCount: 0 },
    }));
    expect(embed.description).toBe('Tywin checked 2 PRs across 2 repositories. All of them already passed, so no repair was needed. Nothing needs your attention. 9 PRs were not selected for repair.');
    expect(field('Tests before → after')).toBe('Before  `██████████`  213/213 passing\nAfter   no patch needed');
    expect(field('Duration')).toBe('**19s**');
    expect(embed.footer.text).toContain(' · stopped by operator · ');
    expect(JSON.stringify(embed)).not.toMatch(/verified no repair|failed/);
  });

  test('recovered shift: interruption and resume are reported without event kinds', () => {
    const { embed, field } = render(summary({ recovery: { 'job.interrupted': 1, 'run.resuming': 1 }, downtimeMs: 95_000 }));
    expect(embed.description).toContain('It recovered from 1 interruption without repeating completed work.');
    expect(field('Recovery')).toBe('1 interruption · 1 resumed from checkpoint');
    expect(JSON.stringify(embed)).not.toMatch(/job\.interrupted|run\.resuming/);
  });

  test('reports SonarQube baseline evidence without claiming the repaired candidate was scanned', () => {
    const { field } = render(summary({ sonar: { jobsWithEvidence: 3, jobsWithoutConfiguration: 0, baseline: { current: 2, stale: 1, unavailable: 0, unknown: 0 },
      gates: { OK: 2, ERROR: 0, WARN: 0, NONE: 0, unknown: 1 }, candidatesNotAnalyzed: 2 } }));
    expect(field('SonarQube')).toBe('Baseline 2 current · 1 not current · gate OK 2\nRepaired candidates are test-verified, not re-scanned');
  });

  test('stays inside every Discord embed limit for very large shifts', () => {
    const repositories = Array.from({ length: 40 }, (_, index) => ({ label: `org/${'r'.repeat(90)}${index}`, discovered: 9, processed: 9, healthy: 1, verifiedRepairs: 4, unresolved: 2, skipped: 2 }));
    const unresolved = Array.from({ length: 10 }, (_, index) => ({ label: `org/${'r'.repeat(90)}${index}`, pr: 1000 + index, outcome: 'validation_failed' }));
    const { embed, field } = render(summary({ repositories, unresolved, unresolvedOmitted: 70,
      totals: { discovered: 360, processed: 360, healthy: 40, verifiedRepairs: 160, unresolved: 80, skipped: 80, failuresEliminated: 9_999 } }));
    expect(field('Repositories')).toContain('+34 more');
    expect(field('Needs attention')).toMatch(/\n\+73 more$/); // 7 lines fit, 3 more did not, and 70 were already omitted.
    expectWithinLimits(embed);
  });

  test('formats durations exactly, including seconds for short shifts', () => {
    expect([0, 4_000, 59_400, 60_000, 95_000, 2_712_000, 3_599_000, 3_600_000, 22_500_004, 90_000_000].map(formatDuration))
      .toEqual(['0s', '4s', '59s', '1m', '1m 35s', '45m 12s', '59m 59s', '1h 00m', '6h 15m', '25h 00m']);
    expect([bar(0, 10), bar(5, 10), bar(10, 10), bar(1, 0)]).toEqual(['`░░░░░░░░░░`', '`█████░░░░░`', '`██████████`', '`░░░░░░░░░░`']);
  });
});
