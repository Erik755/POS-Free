// Public surface of the engine package.

export { Database, openDatabase } from './database.js';
export { Indexes } from './indexes.js';
export { MIGRATIONS, SCHEMA_VERSION } from './migrations.js';
export { COLLECTIONS, createEmptyState, digest, digestString } from './state.js';
export { crc32 } from './crc32.js';
export {
  FORMAT_VERSION,
  HEADER_BYTES,
  LOG_MAGIC,
  SNAPSHOT_MAGIC,
  decodeBlob,
  encodeBlob,
  frameRecord,
  frameJson,
  scanRecords,
} from './record.js';
export { crashPoint, CRASH_POINTS } from './crashpoints.js';
export { FsSink } from './sink/fs.js';
export { MemorySink } from './sink/memory.js';
