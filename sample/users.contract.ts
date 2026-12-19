import { expect, test } from 'vitest';
import { backend } from './backend.ts';
import { fetchUsers } from './frontend.ts';

test('frontend reads the backend users API', async () => {
  const response = await fetchUsers(backend);
  expect(response.status, `Users API returned HTTP ${response.status}`).toBe(200);
  expect(await response.json()).toEqual([{ id: 1, name: 'Ada' }]);
});
