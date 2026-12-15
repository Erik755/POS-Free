// Filesystem byte sink.
//
// A sink is only where bytes land. It knows nothing about records, checksums,
// transactions or recovery: the engine owns all of that. Swapping this for the
// IndexedDB sink changes where bytes are stored, never what the database means.
//
// Interface (all async):
//   open(name)        -> handle
//   read(name)        -> Uint8Array | null
//   write(name, bytes)      create/overwrite a whole file, durably
//   append(name, bytes)     append and fsync
//   remove(name)
//   list()
//   syncDir()
// handle: { name, size(), readAll(), writeAt(offset, bytes), append(bytes), fsync(), truncate(n), close() }

import fs from 'node:fs';
import path from 'node:path';

export class FsSink {
  constructor(directory) {
    this.directory = path.resolve(directory);
    this.kind = 'filesystem';
    fs.mkdirSync(this.directory, { recursive: true });
  }

  path(name) {
    return path.join(this.directory, name);
  }

  syncDir() {
    let fd;
    try {
      fd = fs.openSync(this.directory, 'r');
      fs.fsyncSync(fd);
    } catch {
      // Directory fsync is not supported on every platform (Windows); the
      // rename itself is still atomic there.
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }

  async list() {
    return fs.readdirSync(this.directory).sort();
  }

  async exists(name) {
    return fs.existsSync(this.path(name));
  }

  async size(name) {
    try {
      return fs.statSync(this.path(name)).size;
    } catch {
      return -1;
    }
  }

  async read(name) {
    try {
      return new Uint8Array(fs.readFileSync(this.path(name)));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async write(name, bytes) {
    const fd = fs.openSync(this.path(name), 'w');
    try {
      fs.writeSync(fd, bytes, 0, bytes.length, 0);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }

  async append(name, bytes) {
    const fd = fs.openSync(this.path(name), 'a');
    try {
      fs.writeSync(fd, bytes, 0, bytes.length);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }

  async rename(from, to) {
    fs.renameSync(this.path(from), this.path(to));
    this.syncDir();
  }

  async remove(name) {
    try {
      fs.unlinkSync(this.path(name));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  async open(name) {
    const fd = fs.openSync(this.path(name), 'a+');
    return {
      name,
      size: () => fs.fstatSync(fd).size,
      readAll: () => {
        const size = fs.fstatSync(fd).size;
        const buffer = new Uint8Array(size);
        if (size > 0) fs.readSync(fd, buffer, 0, size, 0);
        return buffer;
      },
      writeAt: (offset, bytes) => fs.writeSync(fd, bytes, 0, bytes.length, offset),
      append: (bytes) => fs.writeSync(fd, bytes, 0, bytes.length, fs.fstatSync(fd).size),
      fsync: () => fs.fsyncSync(fd),
      truncate: (length) => fs.ftruncateSync(fd, length),
      close: () => fs.closeSync(fd),
    };
  }
}
