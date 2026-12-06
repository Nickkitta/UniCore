import { Controller, Get, Header } from '@nestjs/common';
import type { AppVersionResponse } from '@unicore/shared';
import { Public } from '../common/public.decorator.js';
import { ReleasesService } from './releases.service.js';

/** Open: the app asks it before sign-in too, and an outdated build may not sign in at all. */
@Controller('app')
@Public()
export class AppVersionController {
  constructor(private readonly releases: ReleasesService) {}

  /**
   * The current APK: the app shows "Доступна версия …" when its versionCode is lower and the
   * blocking "Обновите приложение" below `minVersionCode`. Not cached: a release that raises the
   * minimum must reach the apps at once.
   */
  @Get('version')
  @Header('Cache-Control', 'no-store')
  version(): Promise<AppVersionResponse> {
    return this.releases.appVersion();
  }
}
