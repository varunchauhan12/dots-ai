/**
 * Splits a recorded test failure into its test name, error and stack frames. Tywin stores each
 * failure as `<test name>\n<Error>: <message>\n    at …`; anything else is kept as a bare name.
 * Nothing is invented: a failure with no recorded error or frames yields none.
 */
import { parseStack, type StackFrame } from '../components/vendor/ai-stack-trace.tsx';

export interface ParsedFailure { test: string; error: { name: string; message: string } | null; frames: StackFrame[] }

const ERROR_LINE = /^((?:[\w$.]*(?:Error|Exception|Failure))|Error)\s*:\s?(.*)$/;

export function parseFailure(text: string): ParsedFailure {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const test = lines[0]?.trim() || 'Unnamed test';
  const rest = lines.slice(1);
  const errorIndex = rest.findIndex((line) => !/^\s*at /.test(line) && line.trim() !== '');
  let error: ParsedFailure['error'] = null;
  if (errorIndex >= 0) {
    const line = rest[errorIndex]!.trim();
    const match = ERROR_LINE.exec(line);
    error = match ? { name: match[1]!, message: match[2] ?? '' } : { name: 'Failure', message: line };
  }
  const stack = rest.filter((line) => /^\s*at /.test(line))
    .map((line) => line.replace(/^(\s*at )async /, '$1').replace(/file:\/\//g, '').replace(/<workspace>\//g, ''));
  const frames: StackFrame[] = [];
  for (const frame of parseStack(stack.join('\n'))) {
    const previous = frames.at(-1);
    if (previous && previous.file === frame.file && previous.line === frame.line) continue;
    if (frames.some((seen) => seen.file === frame.file && seen.line === frame.line && !/node_modules|^node:/.test(frame.file))) continue;
    frames.push(frame);
  }
  return { test, error, frames };
}
