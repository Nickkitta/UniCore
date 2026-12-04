import { randomUUID } from 'node:crypto';
import { readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Test, type TestingModule } from '@nestjs/testing';
import { AppModule } from '../src/app.module.js';
import { DiskFileStorage } from '../src/storage/disk-file-storage.js';
import { FileStorage } from '../src/storage/file-storage.js';
import { MemoryFileStorage } from '../src/storage/memory-file-storage.js';
import { createTestApp, type TestApp } from './app.js';

// ConfigModule reads PHOTOS_DIR when AppModule is imported, hence vi.hoisted. The folder
// itself doesn't exist yet: the app creates it.
const photosDir = await vi.hoisted(async () => {
  // Static imports are not evaluated yet when vi.hoisted runs.
  const fs = await import('node:fs');
  const os = await import('node:os');
  const nodePath = await import('node:path');
  const dir = nodePath.join(
    fs.mkdtempSync(nodePath.join(os.tmpdir(), 'unicore-photos-')),
    'photos',
  );
  process.env.PHOTOS_DIR = dir;
  return dir;
});

afterAll(async () => {
  await rm(path.dirname(photosDir), { recursive: true, force: true });
});

// The apps are built in hooks: booting PGlite and the migrations can take longer than a test.
// This block runs first, while PHOTOS_DIR doesn't exist yet.
describe('FileStorage in createTestApp()', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  it('keeps the files in memory and never creates PHOTOS_DIR', async () => {
    const files = t.app.get(FileStorage);
    expect(files).toBe(t.files);
    expect(files).toBeInstanceOf(MemoryFileStorage);

    const key = randomUUID();
    await files.put(key, Buffer.from('фото'));
    expect(t.files.keys()).toEqual([key]);
    await expect(stat(photosDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('FileStorage of the app as it starts', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    await moduleRef.init();
  });

  afterAll(async () => {
    await moduleRef.close();
  });

  it('is the folder in PHOTOS_DIR, created at startup', async () => {
    expect((await stat(photosDir)).isDirectory()).toBe(true);

    const files = moduleRef.get(FileStorage);
    expect(files).toBeInstanceOf(DiskFileStorage);
    expect((files as DiskFileStorage).root).toBe(path.resolve(photosDir));

    const key = randomUUID();
    await files.put(key, Buffer.from('фото'));
    expect((await readFile(path.join(photosDir, key))).toString()).toBe('фото');
  });
});
