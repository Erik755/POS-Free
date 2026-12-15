// On-disk framing for the engine.
//
// File header:  8 bytes magic | u32 LE format version
// Each record:  u32 LE payload length | u32 LE crc32(payload) | payload bytes (UTF-8 JSON)
//
// A record is valid only when all of its bytes are present and the checksum
// matches. Anything else is a torn or corrupted tail: replay stops there and
// the log is truncated back to the end of the last valid record.

import { crc32 } from './crc32.js';

export const LOG_MAGIC = 'POSLOG01';
export const SNAPSHOT_MAGIC = 'POSSNAP1';
export const FORMAT_VERSION = 1;
export const HEADER_BYTES = 12;
export const FRAME_OVERHEAD = 8;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function encodeJson(value) {
  return encoder.encode(JSON.stringify(value));
}

export function decodeJson(bytes) {
  return JSON.parse(decoder.decode(bytes));
}

export function fileHeader(magic) {
  const header = new Uint8Array(HEADER_BYTES);
  for (let i = 0; i < 8; i += 1) header[i] = magic.charCodeAt(i);
  new DataView(header.buffer).setUint32(8, FORMAT_VERSION, true);
  return header;
}

export function hasValidHeader(bytes, magic) {
  if (!bytes || bytes.length < HEADER_BYTES) return false;
  for (let i = 0; i < 8; i += 1) {
    if (bytes[i] !== magic.charCodeAt(i)) return false;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(8, true) === FORMAT_VERSION;
}

export function frameRecord(payloadBytes) {
  const framed = new Uint8Array(FRAME_OVERHEAD + payloadBytes.length);
  const view = new DataView(framed.buffer);
  view.setUint32(0, payloadBytes.length, true);
  view.setUint32(4, crc32(payloadBytes), true);
  framed.set(payloadBytes, FRAME_OVERHEAD);
  return framed;
}

export function frameJson(value) {
  return frameRecord(encodeJson(value));
}

/**
 * Walk a log body (everything after the file header).
 * Returns the payloads of every valid record plus the byte length they occupy.
 * Stops at the first record that is incomplete or fails its checksum.
 */
export function scanRecords(body) {
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  const payloads = [];
  let offset = 0;
  let stopReason = null;
  while (offset + FRAME_OVERHEAD <= body.length) {
    const length = view.getUint32(offset, true);
    const expected = view.getUint32(offset + 4, true);
    const start = offset + FRAME_OVERHEAD;
    if (length === 0 || start + length > body.length) {
      stopReason = 'torn';
      break;
    }
    const payload = body.subarray(start, start + length);
    if (crc32(payload) !== expected) {
      stopReason = 'checksum';
      break;
    }
    payloads.push(payload);
    offset = start + length;
  }
  if (stopReason === null && offset < body.length) stopReason = 'torn';
  return { payloads, validLength: offset, stopReason, discardedBytes: body.length - offset };
}

/** Encode a whole blob file (snapshot, index cache) as header + one framed record. */
export function encodeBlob(magic, value) {
  const payload = encodeJson(value);
  const framed = frameRecord(payload);
  const header = fileHeader(magic);
  const out = new Uint8Array(header.length + framed.length);
  out.set(header, 0);
  out.set(framed, header.length);
  return out;
}

/** Decode a blob file. Returns null when the file is absent, truncated or corrupted. */
export function decodeBlob(bytes, magic) {
  if (!hasValidHeader(bytes, magic)) return null;
  const body = bytes.subarray(HEADER_BYTES);
  const scan = scanRecords(body);
  if (scan.payloads.length !== 1 || scan.discardedBytes !== 0) return null;
  try {
    return decodeJson(scan.payloads[0]);
  } catch {
    return null;
  }
}
