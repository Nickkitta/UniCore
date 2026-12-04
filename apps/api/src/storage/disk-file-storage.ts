import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { assertFileKey, FileStorage } from './file-storage.js';

/**
 * Files in a folder, one per key: `<root>/<key>`. A write goes to `<root>/.incoming` first and
 * is renamed into place, so a reader gets the old file or the whole new one, and a failed
 * write leaves nothing. No key starts with a dot, so `.incoming` never clashes with a file.
 */
export class DiskFileStorage extends FileStorage {
  private readonly incoming: string;

  private constructor(readonly root: string) {
    super();
    this.incoming = path.join(root, '.incoming');
  }

  /**
   * Opens the folder, creating it and its parents: at startup, so a wrong PHOTOS_DIR or
   * missing rights stop the server there instead of failing the first upload.
   */
  static async open(root: string): Promise<DiskFileStorage> {
    const storage = new DiskFileStorage(path.resolve(root));
    await mkdir(storage.incoming, { recursive: true });
    return storage;
  }

  async put(key: string, data: Buffer): Promise<void> {
    assertFileKey(key);
    const temporary = path.join(this.incoming, `${key}.${randomBytes(6).toString('hex')}`);
    try {
      await writeFile(temporary, data);
      await rename(temporary, this.pathOf(key));
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }

  async get(key: string): Promise<Buffer | undefined> {
    assertFileKey(key);
    try {
      return await readFile(this.pathOf(key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    assertFileKey(key);
    await rm(this.pathOf(key), { force: true });
  }

  private pathOf(key: string) {
    return path.join(this.root, key);
  }
}
