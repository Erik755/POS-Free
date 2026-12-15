// Deterministic fault injection for the crash suite.
//
// The engine calls crashPoint('name') at every write step. When the process was
// started with ENGINE_CRASH_POINT=<name> the call kills the process with SIGKILL,
// which is the closest thing to a power cut a user process can produce: no
// finally blocks, no flush on exit, nothing but what already reached the OS.
//
// ENGINE_CRASH_AFTER=<n> picks the nth occurrence of that point (1-based).
// ENGINE_CRASH_LOG=<path> appends a line per crash point reached, so the harness
// can prove the point it asked for is the one that actually fired.

import { appendFileSync } from 'node:fs';

const counts = new Map();

export const CRASH_POINTS = [
  'log.append.before',
  'log.append.partial',
  'log.append.after',
  'log.flush.before',
  'log.flush.after',
  'index.update',
  'snapshot.write.before',
  'snapshot.write.partial',
  'snapshot.write.after',
  'snapshot.rotate.after',
  'compaction.newlog.after',
  'compaction.delete.after',
  'migration.step.before',
  'migration.step.after',
];

export function crashPoint(name) {
  const target = process.env.ENGINE_CRASH_POINT || '';
  if (!target) return;
  const logPath = process.env.ENGINE_CRASH_LOG || '';
  if (logPath) {
    try {
      appendFileSync(logPath, `${name}\n`);
    } catch {
      // The harness only needs best-effort tracing.
    }
  }
  if (target !== name) return;
  const after = Number.parseInt(process.env.ENGINE_CRASH_AFTER || '1', 10) || 1;
  const seen = (counts.get(name) || 0) + 1;
  counts.set(name, seen);
  if (seen < after) return;
  process.kill(process.pid, 'SIGKILL');
}

export function crashPointEnabled(name) {
  return (process.env.ENGINE_CRASH_POINT || '') === name;
}
