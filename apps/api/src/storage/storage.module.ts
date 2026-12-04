import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { DiskFileStorage } from './disk-file-storage.js';
import { FileStorage } from './file-storage.js';

/**
 * FileStorage for the whole app: the folder in PHOTOS_DIR, created at startup. Tests replace
 * it with MemoryFileStorage (`createTestApp().files`).
 */
@Global()
@Module({
  providers: [
    {
      provide: FileStorage,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        DiskFileStorage.open(config.get('PHOTOS_DIR', { infer: true })),
    },
  ],
  exports: [FileStorage],
})
export class StorageModule {}
