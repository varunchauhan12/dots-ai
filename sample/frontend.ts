import { usersPath } from './users-path.ts';

export function fetchUsers(transport: (request: Request) => Promise<Response>) {
  return transport(new Request(new URL(usersPath, 'https://sample.invalid')));
}
