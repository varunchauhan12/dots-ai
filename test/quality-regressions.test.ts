import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { backend } from '../sample/backend.ts';
import { fetchUsers } from '../sample/frontend.ts';
import { usersPath } from '../sample/users-path.ts';
import type { Policy } from '../src/external-policy.ts';
import { runSuite } from '../src/external-tests.ts';
import type { Launch } from '../src/external-tests.ts';
import { applyEdits, verifyTracked } from '../src/external-workspace.ts';
import { openRun } from '../src/recovery.ts';
import type { SavedCheckpoint } from '../src/recovery.ts';

const roots: string[] = [];
function fixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'tywin-quality-'));
  roots.push(root);
  return root;
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const policy: Policy = { repository: '.', revision: 'main', editable: ['Upper.ts', 'apple.ts', 'math.test.ts'], tests: ['test'], install: false, loopback: false };

test('the in-process frontend uses HTTPS and preserves the existing request path and backend response', async () => {
  const transport = vi.fn(backend);
  const response = await fetchUsers(transport);
  expect(transport).toHaveBeenCalledTimes(1);
  const [request] = transport.mock.calls[0];
  expect(request.url).toBe(`https://sample.invalid${usersPath}`);
  expect(request.method).toBe('GET');
  const original = await backend(new Request(`https://sample.invalid${usersPath}`));
  expect(response.status).toBe(original.status);
  expect(await response.text()).toBe(await original.text());
});

test('inventory hashes match saved runs and do not depend on Vitest assertion order', async () => {
  const root = fixture();
  const title = ['Zebra', 'apple', 'éclair'];
  const launch: Launch = async ({ cwd }) => {
    writeFileSync(join(cwd, '.tywin-vitest.json'), JSON.stringify({ success: true, numTotalTests: 3, numPassedTests: 3,
      numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, testResults: [{ name: join(cwd, 'report.test.ts'),
        assertionResults: title.map((fullName) => ({ fullName, status: 'passed' })) }] }));
    return { exitCode: 0, output: '' };
  };
  const rows = ['Zebra', 'apple', 'éclair'].map((name) => JSON.stringify(['<workspace>/report.test.ts', name, 'ran']));
  const expected = createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  const artifact = join(root, 'results.json');
  expect(await runSuite(policy, root, launch, artifact, () => {})).toMatchObject([{ status: 'passed', inventory: expected }]);
  title.reverse();
  expect(await runSuite(policy, root, launch, artifact, () => {})).toMatchObject([{ status: 'passed', inventory: expected }]);
});

test('validates the whole proposal before writing and reports changed paths in stable order', () => {
  const root = fixture();
  const files = policy.editable.map((path) => ({ path, mode: 0o644 }));
  for (const { path } of files) writeFileSync(join(root, path), 'original');
  const edit = (path: string) => ({ path, before: 'original', after: 'updated' });
  expect(() => applyEdits(policy, root, files, [edit('apple.ts'), edit('math.test.ts')])).toThrow('proposal_out_of_scope');
  expect(readFileSync(join(root, 'apple.ts'), 'utf8')).toBe('original');
  expect(applyEdits(policy, root, files, [edit('apple.ts'), edit('Upper.ts')])).toEqual(['Upper.ts', 'apple.ts']);
  const verify = verifyTracked(root, files);
  expect(verify).not.toThrow();
  writeFileSync(join(root, 'math.test.ts'), 'tampered test');
  expect(verify).toThrow('tracked_files_changed');
});

test('rejects mismatched checkpoint identity and releases the run lock', () => {
  const root = fixture();
  const run = openRun(root);
  const record: SavedCheckpoint = { runId: run.runId, workflowRunId: 'original-attempt', checkpoint: {
    id: 'first-checkpoint', phase: 'after_superstep', superstep: 0, createdAt: new Date().toISOString(),
    completedNodeIds: ['input'], scheduledNodeIds: [], matchedEdgeIds: [], nextNodeIds: ['detect'], state: {},
  } };
  try {
    run.identify(record.workflowRunId);
    run.checkpoint({ ...record, runId: 'different-run' });
  } finally { run.close(); }
  expect(() => openRun(root, run.runId)).toThrow('invalid_checkpoint_identity');
  writeFileSync(join(run.runDir, 'checkpoint.json'), JSON.stringify(record));
  const resumed = openRun(root, run.runId);
  try {
    expect(resumed.saved).toEqual(record);
    expect(resumed.identity.originalWorkflowRunId).toBe(record.workflowRunId);
  } finally { resumed.close(); }
});
