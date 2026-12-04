import { assertFileKey, FileStorage } from './file-storage.js';

/**
 * Files in memory, for tests: `createTestApp()` puts one in place of the disk. It keeps and
 * returns copies, like the disk does, so changing a buffer after `put` or `get` changes no file.
 * The methods are async like the disk's: a bad key rejects the promise rather than throwing.
 */
export class MemoryFileStorage extends FileStorage {
  private readonly files = new Map<string, Buffer>();

  async put(key: string, data: Buffer): Promise<void> {
    assertFileKey(key);
    this.files.set(key, Buffer.from(data));
  }

  async get(key: string): Promise<Buffer | undefined> {
    assertFileKey(key);
    const data = this.files.get(key);
    return data && Buffer.from(data);
  }

  async delete(key: string): Promise<void> {
    assertFileKey(key);
    this.files.delete(key);
  }

  /** The stored keys, sorted: for checks in tests. */
  keys(): string[] {
    return [...this.files.keys()].sort();
  }
}
