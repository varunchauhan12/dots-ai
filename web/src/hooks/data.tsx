import { createContext, useContext, type ReactNode } from 'react';
import { api } from '../api/client.ts';
import type { Repository, ShiftView } from '../api/types.ts';
import { useResource, type Resource } from './useResource.ts';

/** Shared, polled collections used across pages, so each list is fetched once per interval. */
interface Shared {
  shifts: Resource<ShiftView[]>;
  repositories: Resource<Repository[]>;
}

const SharedContext = createContext<Shared | null>(null);

export function SharedDataProvider({ children }: { children: ReactNode }) {
  const shifts = useResource('shifts', api.shifts, { intervalMs: 5_000 });
  const repositories = useResource('repositories', api.repositories, { intervalMs: 15_000 });
  return <SharedContext.Provider value={{ shifts, repositories }}>{children}</SharedContext.Provider>;
}

function useShared(): Shared {
  const value = useContext(SharedContext);
  if (!value) throw new Error('SharedDataProvider is missing');
  return value;
}

export const useShifts = () => useShared().shifts;
export const useRepositories = () => useShared().repositories;

/** The shift Mission Control focuses on: the first unfinished shift, otherwise the newest. */
export function focusShift(shifts: readonly ShiftView[] | undefined): ShiftView | undefined {
  if (!shifts?.length) return undefined;
  return shifts.find((view) => view.process === 'running_here' && view.persisted.endedAt === undefined)
    ?? shifts.find((view) => view.persisted.endedAt === undefined)
    ?? shifts[0];
}
