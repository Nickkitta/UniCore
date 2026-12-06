import { Module } from '@nestjs/common';
import { AppVersionController } from './app-version.controller.js';
import { ReleasesService } from './releases.service.js';
import { UpdatesController } from './updates.controller.js';

/**
 * App releases from RELEASES_DIR: the manifest of over-the-air updates for expo-updates and the
 * current APK for the update dialog. No database tables: the release scripts write the files.
 */
@Module({
  controllers: [UpdatesController, AppVersionController],
  providers: [ReleasesService],
})
export class ReleasesModule {}
