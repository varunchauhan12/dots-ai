import { useCallback, useEffect, useRef, useState } from 'react';

export interface Resource<T> {
  data: T | undefined;
  error: unknown;
  /** True until the first load settles. */
  loading: boolean;
  /** True while a reload is in flight after data has already been shown. */
  refreshing: boolean;
  reload: () => void;
}

/**
 * Loads data for `key`, optionally polling. Keeps the last good data visible if a refresh
 * fails, so a brief disconnect does not blank the screen (the error is still reported).
 * Pass `key = null` to skip loading.
 */
export function useResource<T>(key: string | null, loader: () => Promise<T>, options: { intervalMs?: number } = {}): Resource<T> {
  const [state, setState] = useState<{ key: string | null; data: T | undefined; error: unknown; loading: boolean; refreshing: boolean }>(
    { key, data: undefined, error: undefined, loading: key !== null, refreshing: false },
  );
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((value) => value + 1), []);

  if (state.key !== key) {
    // Reset synchronously on key change so stale data for another entity is never shown.
    setState({ key, data: undefined, error: undefined, loading: key !== null, refreshing: false });
  }

  useEffect(() => {
    if (key === null) return;
    let cancelled = false;
    setState((current) => (current.key === key && current.data !== undefined ? { ...current, refreshing: true } : current));
    loaderRef.current().then(
      (data) => { if (!cancelled) setState({ key, data, error: undefined, loading: false, refreshing: false }); },
      (error: unknown) => { if (!cancelled) setState((current) => ({ ...current, key, error, loading: false, refreshing: false })); },
    );
    return () => { cancelled = true; };
  }, [key, tick]);

  useEffect(() => {
    if (key === null || !options.intervalMs) return;
    const timer = setInterval(() => { if (document.visibilityState !== 'hidden') reload(); }, options.intervalMs);
    return () => clearInterval(timer);
  }, [key, options.intervalMs, reload]);

  return { data: state.key === key ? state.data : undefined, error: state.error, loading: state.loading, refreshing: state.refreshing, reload };
}
