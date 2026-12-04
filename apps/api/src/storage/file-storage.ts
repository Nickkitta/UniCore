/** A key is the id of a photo: a UUID in lowercase, as Postgres prints it. */
const fileKeyPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Throws a TypeError unless `key` is a lowercase UUID. The rule keeps a key from ever being a
 * path (`../x`, `a/b`), from meaning one file on disk and two in memory (Windows and macOS
 * ignore the case of file names) and from being a reserved Windows name (`con`). The server
 * makes the keys itself, so a bad one is a bug, not bad input.
 */
export function assertFileKey(key: string): void {
  if (!fileKeyPattern.test(key)) throw new TypeError(`Invalid file key: ${JSON.stringify(key)}`);
}

/**
 * Where the photo files live: a folder on disk (DiskFileStorage, PHOTOS_DIR) or memory in
 * tests (MemoryFileStorage). The class is also the injection token: `constructor(private
 * readonly files: FileStorage)`. Every method checks the key with `assertFileKey`.
 */
export abstract class FileStorage {
  /** Stores the file under `key`, replacing one stored before; a reader never sees half of it. */
  abstract put(key: string, data: Buffer): Promise<void>;

  /** The content of the file, or undefined when there is none. */
  abstract get(key: string): Promise<Buffer | undefined>;

  /** Removes the file; a missing one is fine, so cleanup can run twice. */
  abstract delete(key: string): Promise<void>;
}
