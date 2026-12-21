import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { eventStream, type StreamSnapshot } from '../api/sse.ts';

const IDLE: StreamSnapshot = { url: '', state: 'idle', events: [], cursor: null, error: null, reconnects: 0, replays: 0, lastActivityAt: null };
const noop = () => () => {};

/** Subscribes to the shared SSE stream for `url` (or nothing when null). */
export function useEventStream(url: string | null) {
  const stream = useMemo(() => (url ? eventStream(url) : null), [url]);
  const snapshot = useSyncExternalStore(stream?.subscribe ?? noop, stream?.getSnapshot ?? (() => IDLE));
  return { ...snapshot, replay: () => stream?.replay() };
}

/** Calls `onEvents` with the count of new events whenever the stream grows (throttled). */
export function useOnNewEvents(count: number, onEvents: () => void, throttleMs = 1_500) {
  const last = useRef(count);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const callback = useRef(onEvents);
  callback.current = onEvents;
  useEffect(() => {
    if (count > last.current && !timer.current) {
      timer.current = setTimeout(() => { timer.current = null; callback.current(); }, throttleMs);
    }
    last.current = count;
  }, [count, throttleMs]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
}
