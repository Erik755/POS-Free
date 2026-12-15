import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FsSink, openDatabase } from '../src/index.js';
import { runSteps } from '../support/workload.js';

export const CHILD = fileURLToPath(new URL('./crash-child.js', import.meta.url));

export function tempDir(prefix = 'engine-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function removeDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

/** Digest after every commit of the reference run, plus the fresh-database digest. */
export async function referenceRun(steps) {
  const dir = tempDir('engine-reference-');
  const db = await openDatabase({ sink: new FsSink(dir) });
  const prefixes = [db.digestString()];
  await runSteps(db, steps, async (count, handle) => {
    prefixes.push(handle.digestString());
  });
  const finalDigest = db.digestString();
  await db.close();
  removeDir(dir);
  return { prefixes, finalDigest };
}

export function runChild({ dir, mode, point, after = 1, orders = 24, traceDir }) {
  const crashLog = path.join(traceDir || tempDir('engine-trace-'), 'crash-points.log');
  const result = spawnSync(process.execPath, [CHILD, dir, mode, String(orders)], {
    env: {
      ...process.env,
      ENGINE_CRASH_POINT: point,
      ENGINE_CRASH_AFTER: String(after),
      ENGINE_CRASH_LOG: crashLog,
    },
    encoding: 'utf8',
  });
  const stdout = result.stdout || '';
  const markers = stdout.split('\n').filter((line) => line.startsWith('COMMITTED')).length;
  const reached = fs.existsSync(crashLog)
    ? fs.readFileSync(crashLog, 'utf8').split('\n').filter(Boolean)
    : [];
  return { ...result, markers, reached, stdout };
}

/** Reopen a directory and report what recovery produced. */
export async function inspect(dir) {
  const db = await openDatabase({ sink: new FsSink(dir) });
  const result = {
    digest: db.digestString(),
    schemaVersion: db.schemaVersion,
    info: db.logInfo(),
    indexes: db.verifyIndexes(),
    indexSizes: db.indexes.sizes(),
    orders: db.count('Order'),
  };
  await db.close();
  return result;
}
