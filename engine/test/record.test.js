import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from '../src/crc32.js';
import {
  LOG_MAGIC,
  SNAPSHOT_MAGIC,
  decodeBlob,
  encodeBlob,
  encodeJson,
  fileHeader,
  frameRecord,
  hasValidHeader,
  scanRecords,
} from '../src/record.js';

test('crc32 matches the standard check vector', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
});

test('a framed record round-trips', () => {
  const framed = frameRecord(encodeJson({ hello: 'world' }));
  const scan = scanRecords(framed);
  assert.equal(scan.payloads.length, 1);
  assert.equal(scan.discardedBytes, 0);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(scan.payloads[0])), { hello: 'world' });
});

test('several records in a row are all readable', () => {
  const one = frameRecord(encodeJson({ n: 1 }));
  const two = frameRecord(encodeJson({ n: 2, pad: 'x'.repeat(40) }));
  const body = new Uint8Array(one.length + two.length);
  body.set(one, 0);
  body.set(two, one.length);
  const scan = scanRecords(body);
  assert.equal(scan.payloads.length, 2);
  assert.equal(scan.validLength, body.length);
});

test('a record cut anywhere before its end is detected as torn', () => {
  const framed = frameRecord(encodeJson({ n: 1, pad: 'y'.repeat(64) }));
  for (let cut = 1; cut < framed.length; cut += 1) {
    const scan = scanRecords(framed.subarray(0, cut));
    assert.equal(scan.payloads.length, 0, `cut at ${cut} should not yield a record`);
    assert.equal(scan.discardedBytes, cut);
    assert.ok(scan.stopReason);
  }
});

test('a flipped byte inside a record fails its checksum', () => {
  const framed = frameRecord(encodeJson({ amount: 100 }));
  const copy = new Uint8Array(framed);
  copy[10] ^= 0xff;
  const scan = scanRecords(copy);
  assert.equal(scan.payloads.length, 0);
  assert.equal(scan.stopReason, 'checksum');
});

test('a valid record followed by a torn one keeps the valid one', () => {
  const good = frameRecord(encodeJson({ n: 1 }));
  const torn = frameRecord(encodeJson({ n: 2 })).subarray(0, 6);
  const body = new Uint8Array(good.length + torn.length);
  body.set(good, 0);
  body.set(torn, good.length);
  const scan = scanRecords(body);
  assert.equal(scan.payloads.length, 1);
  assert.equal(scan.validLength, good.length);
  assert.equal(scan.discardedBytes, torn.length);
});

test('a zero length frame is rejected rather than looped over', () => {
  const body = new Uint8Array(16);
  const scan = scanRecords(body);
  assert.equal(scan.payloads.length, 0);
  assert.equal(scan.validLength, 0);
});

test('blob files carry a magic header and round-trip', () => {
  const bytes = encodeBlob(SNAPSHOT_MAGIC, { a: 1 });
  assert.ok(hasValidHeader(bytes, SNAPSHOT_MAGIC));
  assert.ok(!hasValidHeader(bytes, LOG_MAGIC));
  assert.deepEqual(decodeBlob(bytes, SNAPSHOT_MAGIC), { a: 1 });
});

test('a blob with a corrupted body decodes to null', () => {
  const bytes = encodeBlob(SNAPSHOT_MAGIC, { a: 1 });
  bytes[bytes.length - 3] ^= 0xff;
  assert.equal(decodeBlob(bytes, SNAPSHOT_MAGIC), null);
});

test('a truncated blob decodes to null', () => {
  const bytes = encodeBlob(SNAPSHOT_MAGIC, { a: 1, pad: 'z'.repeat(30) });
  assert.equal(decodeBlob(bytes.subarray(0, bytes.length - 4), SNAPSHOT_MAGIC), null);
});

test('the log header is twelve bytes of magic plus version', () => {
  const header = fileHeader(LOG_MAGIC);
  assert.equal(header.length, 12);
  assert.equal(new TextDecoder().decode(header.subarray(0, 8)), 'POSLOG01');
});
