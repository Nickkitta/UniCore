import { Controller, Get, Headers, HttpStatus, Res, StreamableFile } from '@nestjs/common';
import { updateRequestHeadersSchema, updateSigningKeyId } from '@unicore/shared';
import type { Response } from 'express';
import { DomainError } from '../common/domain-error.js';
import { describeIssues } from '../common/input-validation.pipe.js';
import { Public } from '../common/public.decorator.js';
import { ReleasesService } from './releases.service.js';

/**
 * The update server of the app: `updates.url` in apps/mobile/app.json points here, and
 * expo-updates in the APK asks it on every cold start (the Expo Updates protocol v1). The asset
 * files of an update are served by Caddy from RELEASES_DIR, not by this server.
 */
@Controller('updates')
@Public()
export class UpdatesController {
  constructor(private readonly releases: ReleasesService) {}

  /**
   * 200 with the manifest of the current update for the platform and runtime version, byte for
   * byte as the release script signed it, and its signature: the app checks it against the
   * certificate built into the APK. 204 when nothing is published for the runtime version or the
   * app already runs the current update. 422 for headers other than expo-updates sends: Nest
   * runs no pipes on @Headers(), so they are checked here. Headers are set in the handler, not
   * with @Header, so that a 422 doesn't go out labelled application/expo+json.
   */
  @Get('manifest')
  async manifest(
    @Headers() headers: Record<string, string | undefined>,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile | undefined> {
    const parsed = updateRequestHeadersSchema.safeParse(headers);
    if (!parsed.success) {
      throw new DomainError('UNICORE_INVALID_INPUT', describeIssues(parsed.error.issues));
    }
    const request = parsed.data;
    const release = await this.releases.currentUpdate(
      request['expo-platform'],
      request['expo-runtime-version'],
    );
    response.set({
      'expo-protocol-version': '1',
      'expo-sfv-version': '0',
      // Every check must reach the server: a cached answer would hide a new update.
      'cache-control': 'private, max-age=0',
    });
    if (!release || release.id === request['expo-current-update-id']) {
      // An empty answer with expo-protocol-version: "nothing to do", and no signature needed.
      response.status(HttpStatus.NO_CONTENT);
      return undefined;
    }
    response.set('expo-signature', `sig="${release.signature}", keyid="${updateSigningKeyId}"`);
    const body = Buffer.from(release.manifest, 'utf8');
    return new StreamableFile(body, { type: 'application/expo+json', length: body.length });
  }
}
