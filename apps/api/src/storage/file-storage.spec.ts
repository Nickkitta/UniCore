import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DiskFileStorage } from './disk-file-storage.js';
import { assertFileKey, type FileStorage } from './file-storage.js';
import { MemoryFileStorage } from './memory-file-storage.js';

/** Bytes of a file: the start of a JPEG, with a zero and 0xff in it. */
const jpeg = () => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);

const badKeys = [
  '',
  '../x',
  'a/b',
  'a\\b',
  '.incoming',
  'con',
  randomUUID().toUpperCase(),
  `${randomUUID()}.jpg`,
  `../${randomUUID()}`,
];

let tempRoot: string;

beforeAll(async () => {
  tempRoot = await mkdtemp(path.join(tmpdir(), 'unicore-files-'));
});

afterAll(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

let diskCount = 0;
/** A disk storage in a fresh folder of its own. */
const openDisk = () => DiskFileStorage.open(path.join(tempRoot, `disk-${++diskCount}`));

describe('assertFileKey', () => {
  it('takes a lowercase UUID only', () => {
    expect(() => assertFileKey(randomUUID())).not.toThrow();
    for (const key of badKeys) expect(() => assertFileKey(key), key).toThrow(TypeError);
  });
});

// The same checks for both drivers: the services see no difference between them.
describe.each([
  ['DiskFileStorage', openDisk],
  ['MemoryFileStorage', () => Promise.resolve(new MemoryFileStorage())],
] as [string, () => Promise<FileStorage>][])('%s', (_name, open) => {
  let files: FileStorage;

  beforeEach(async () => {
    files = await open();
  });

  it('gives back the bytes it stored', async () => {
    const key = randomUUID();
    await files.put(key, jpeg());
    expect(await files.get(key)).toEqual(jpeg());
  });

  it('answers undefined for a file it does not have', async () => {
    expect(await files.get(randomUUID())).toBeUndefined();
  });

  it('replaces a file stored under the same key', async () => {
    const key = randomUUID();
    await files.put(key, jpeg());
    await files.put(key, Buffer.from('второй'));
    expect((await files.get(key))?.toString()).toBe('второй');
  });

  it('deletes a file, and a missing one without an error', async () => {
    const key = randomUUID();
    const other = randomUUID();
    await files.put(key, jpeg());
    await files.put(other, jpeg());
    await files.delete(key);
    expect(await files.get(key)).toBeUndefined();
    expect(await files.get(other)).toEqual(jpeg());
    await expect(files.delete(key)).resolves.toBeUndefined();
    await expect(files.delete(randomUUID())).resolves.toBeUndefined();
  });

  it('keeps its own copy: changing a buffer after put or get changes no file', async () => {
    const key = randomUUID();
    const data = jpeg();
    await files.put(key, data);
    data.fill(0);
    const read = await files.get(key);
    read?.fill(1);
    expect(await files.get(key)).toEqual(jpeg());
  });

  it('turns away a key that is not a lowercase UUID, in every method', async () => {
    for (const key of badKeys) {
      await expect(files.put(key, jpeg()), key).rejects.toThrow(TypeError);
      await expect(files.get(key), key).rejects.toThrow(TypeError);
      await expect(files.delete(key), key).rejects.toThrow(TypeError);
    }
  });
});

describe('DiskFileStorage on disk', () => {
  it('keeps a file as <root>/<key> with the same bytes', async () => {
    const files = await openDisk();
    const key = randomUUID();
    await files.put(key, jpeg());
    expect(await readFile(path.join(files.root, key))).toEqual(jpeg());
  });

  it('creates the folder and its parents when it opens', async () => {
    const root = path.join(tempRoot, 'nested', 'photos');
    const files = await DiskFileStorage.open(root);
    expect(files.root).toBe(root);
    expect((await stat(root)).isDirectory()).toBe(true);
    await DiskFileStorage.open(root);
  });

  it('leaves nothing in .incoming and nothing else in the folder', async () => {
    const files = await openDisk();
    const keys = [randomUUID(), randomUUID()];
    await Promise.all(keys.map((key) => files.put(key, jpeg())));
    await files.put(keys[0], jpeg());
    expect(await readdir(path.join(files.root, '.incoming'))).toEqual([]);
    expect((await readdir(files.root)).sort()).toEqual(['.incoming', ...keys].sort());
  });

  it('resolves a relative folder against the working directory', async () => {
    const relative = path.relative(process.cwd(), path.join(tempRoot, 'relative'));
    const files = await DiskFileStorage.open(relative);
    expect(files.root).toBe(path.join(tempRoot, 'relative'));
  });
});
