import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { consoleStatus, onRequestOutcome, type ConsoleStatus } from '../api/client.ts';

export type ConnectionState = 'checking' | 'online' | 'proxy_offline' | 'backend_offline' | 'unauthorized';

interface Connection {
  state: ConnectionState;
  status: ConsoleStatus | null;
  recheck: () => void;
}

const ConnectionContext = createContext<Connection>({ state: 'checking', status: null, recheck: () => {} });

export function ConnectionProvider({ children, intervalMs = 10_000 }: { children: ReactNode; intervalMs?: number }) {
  const [state, setState] = useState<ConnectionState>('checking');
  const [status, setStatus] = useState<ConsoleStatus | null>(null);
  const [tick, setTick] = useState(0);
  const recheck = useCallback(() => setTick((value) => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    consoleStatus(controller.signal).then(
      (result) => {
        setStatus(result);
        setState(result.state === 'online' ? 'online' : result.state === 'unauthorized' ? 'unauthorized' : 'backend_offline');
      },
      () => { if (!controller.signal.aborted) setState('proxy_offline'); },
    );
    return () => controller.abort();
  }, [tick]);

  useEffect(() => {
    const timer = setInterval(recheck, intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs, recheck]);

  useEffect(() => onRequestOutcome((outcome) => {
    if (outcome.ok) { setState('online'); return; }
    const { kind } = outcome.error;
    if (kind === 'proxy_offline' || kind === 'backend_offline' || kind === 'unauthorized') setState(kind);
  }), []);

  const value = useMemo(() => ({ state, status, recheck }), [state, status, recheck]);
  return <ConnectionContext.Provider value={value}>{children}</ConnectionContext.Provider>;
}

export const useConnection = () => useContext(ConnectionContext);
