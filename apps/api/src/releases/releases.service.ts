import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  androidReleasePath,
  androidReleaseSchema,
  apkPath,
  type AppVersionResponse,
  currentUpdatePath,
  type OtaRelease,
  otaReleaseSchema,
  releasesUrlPath,
  type UpdatePlatform,
} from '@unicore/shared';
import { z } from 'zod';
import type { Env } from '../config/env.js';

/**
 * The published releases in RELEASES_DIR: the release scripts on the owner's machine write the
 * files (see deploy/README.md), the server only reads them. No database: a release replaces
 * its file with `mv`, so a reader sees the old file or the new one, never half of it.
 */
@Injectable()
export class ReleasesService {
  private readonly root: string;
  private readonly publicBaseUrl: string;

  constructor(config: ConfigService<Env, true>) {
    this.root = path.resolve(config.get('RELEASES_DIR', { infer: true }));
    this.publicBaseUrl = config.get('PUBLIC_BASE_URL', { infer: true });
  }

  /** The current over-the-air update for the runtime version; null before the first one. */
  currentUpdate(platform: UpdatePlatform, runtimeVersion: string): Promise<OtaRelease | null> {
    return this.read(currentUpdatePath(platform, runtimeVersion), otaReleaseSchema);
  }

  /** The current APK with the link Caddy serves it at; `android: null` before the first one. */
  async appVersion(): Promise<AppVersionResponse> {
    const release = await this.read(androidReleasePath, androidReleaseSchema);
    if (!release) return { android: null };
    return {
      android: {
        versionCode: release.versionCode,
        version: release.version,
        minVersionCode: release.minVersionCode,
        changes: release.changes,
        apkUrl: `${this.publicBaseUrl}${releasesUrlPath}/${apkPath(release.file)}`,
      },
    };
  }

  /**
   * The file parsed with its schema, or null when it doesn't exist (nothing published yet, or
   * no RELEASES_DIR at all in development). A broken file is a 500 with its path in the log:
   * the release scripts check the files, so it means a hand edit on the server.
   */
  private async read<S extends z.ZodType>(file: string, schema: S): Promise<z.infer<S> | null> {
    let text: string;
    try {
      text = await readFile(path.join(this.root, file), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (error) {
      throw new Error(`Release file ${file} is not JSON`, { cause: error });
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new Error(`Release file ${file} is invalid: ${z.prettifyError(parsed.error)}`);
    }
    return parsed.data;
  }
}
