import { describe, expect, it } from 'vitest';
import { parseFailure } from '../../src/lib/failures.ts';

const RECORDED = [
  'GET /api/products sorts by name ascending by default',
  'Error: expected 200 "OK", got 404 "Not Found"',
  '    at list (<workspace>/tests/api/products.list.test.ts:8:73)',
  '    at <workspace>/tests/api/products.list.test.ts:23:26',
  '    at async <workspace>/tests/api/client-contract.test.ts:45:22',
  '    at file://<workspace>/node_modules/vitest/dist/chunks/run.js:1695:35',
  '    at new Promise (<anonymous>)',
  '----',
  '    at list (<workspace>/tests/api/products.list.test.ts:8:73)',
].join('\n');

describe('parseFailure', () => {
  it('splits a recorded failure into test name, error and frames', () => {
    const failure = parseFailure(RECORDED);
    expect(failure.test).toBe('GET /api/products sorts by name ascending by default');
    expect(failure.error).toEqual({ name: 'Error', message: 'expected 200 "OK", got 404 "Not Found"' });
    expect(failure.frames.map((frame) => `${frame.fn} ${frame.file}:${frame.line}`)).toEqual([
      'list tests/api/products.list.test.ts:8',
      '<anonymous> tests/api/products.list.test.ts:23',
      '<anonymous> tests/api/client-contract.test.ts:45',
      '<anonymous> node_modules/vitest/dist/chunks/run.js:1695',
    ]);
  });

  it('keeps a bare test name without inventing an error', () => {
    expect(parseFailure('GET /api/products > sorts by name')).toEqual({ test: 'GET /api/products > sorts by name', error: null, frames: [] });
  });

  it('recognises assertion errors', () => {
    expect(parseFailure('sorts\nAssertionError: expected 1 to be less than 0\n    at <workspace>/tests/sorting.test.ts:14:83').error)
      .toEqual({ name: 'AssertionError', message: 'expected 1 to be less than 0' });
  });
});
