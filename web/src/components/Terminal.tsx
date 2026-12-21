import { FitAddon } from '@xterm/addon-fit';
import { Terminal as XTerm } from '@xterm/xterm';
import { useEffect, useRef } from 'react';
import type { ExecutionEvent } from '../api/types.ts';
import { terminalLine } from '../lib/events.ts';

const THEME = {
  background: '#0c0e12',
  foreground: '#e8e9ed',
  cursor: '#0c0e12',
  cursorAccent: '#0c0e12',
  selectionBackground: 'rgba(214, 188, 135, 0.25)',
  black: '#15181d', brightBlack: '#5a5f6a',
};

/**
 * Read-only xterm.js view of structured execution events. There is no stdin, no onData
 * handler and no command channel: the terminal only renders lines produced by terminalLine(),
 * which strips control characters from every untrusted value.
 */
export function EventTerminal({ events, source, className, emptyMessage = 'Waiting for events…' }: {
  events: readonly ExecutionEvent[];
  /** Human-readable stream identity printed in the header, e.g. "shift-1a2b3c4d events". */
  source: string;
  className?: string;
  emptyMessage?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<XTerm | null>(null);
  const written = useRef(0);
  const first = useRef<ExecutionEvent | null>(null);

  useEffect(() => {
    if (!host.current) return;
    const terminal = new XTerm({
      disableStdin: true,
      cursorBlink: false,
      cursorStyle: 'underline',
      cursorInactiveStyle: 'none',
      convertEol: true,
      scrollback: 10_000,
      fontFamily: "'Geist Mono Variable', ui-monospace, Menlo, monospace",
      fontSize: 12,
      lineHeight: 1.45,
      letterSpacing: 0,
      theme: THEME,
      allowProposedApi: false,
      screenReaderMode: false,
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(host.current);
    term.current = terminal;
    const resize = new ResizeObserver(() => { try { fit.fit(); } catch { /* not visible */ } });
    resize.observe(host.current);
    try { fit.fit(); } catch { /* not visible yet */ }
    return () => {
      resize.disconnect();
      terminal.dispose();
      term.current = null;
      written.current = 0;
      first.current = null;
    };
  }, []);

  useEffect(() => {
    const terminal = term.current;
    if (!terminal) return;
    const header = () => {
      terminal.writeln(`\x1b[38;2;98;103;114m# ${source.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')}\x1b[0m`);
      terminal.writeln('\x1b[38;2;98;103;114m# Persisted structured execution events, formatted for reading. This is not raw shell output.\x1b[0m');
      if (events.length === 0) terminal.writeln(`\x1b[38;2;122;127;138m${emptyMessage}\x1b[0m`);
    };
    // A replay or a different stream replaces the buffer; otherwise append only new events.
    if (events.length < written.current || (events.length > 0 && first.current !== events[0]) || written.current === 0) {
      terminal.reset();
      header();
      written.current = 0;
      first.current = events[0] ?? null;
    }
    for (let index = written.current; index < events.length; index++) terminal.writeln(terminalLine(events[index]!));
    written.current = events.length;
  }, [events, source, emptyMessage]);

  return <div ref={host} className={className} role="log" aria-label={`Execution events: ${source}`} aria-live="off" data-testid="event-terminal" />;
}
