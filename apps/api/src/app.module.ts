import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MailModule } from '@nestjs/mail';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { ActivitiesModule } from './activities/activities.module.js';
import { AdminModule } from './admin/admin.module.js';
import { AuthModule } from './auth/auth.module.js';
import { authThrottlerOptions } from './auth/rate-limits.js';
import { loggerParams } from './common/logger.params.js';
import { type Env, envSchema } from './config/env.js';
import { DatabaseModule } from './db/database.module.js';
import { HealthModule } from './health/health.module.js';
import { LegalModule } from './legal/legal.module.js';
import { mailOptions } from './mail/mail.options.js';
import { PhotosModule } from './photos/photos.module.js';
import { ProfileModule } from './profile/profile.module.js';
import { ReleasesModule } from './releases/releases.module.js';
import { RoomsModule } from './rooms/rooms.module.js';
import { SeedModule } from './seed/seed.module.js';
import { SnapshotModule } from './snapshot/snapshot.module.js';
import { StorageModule } from './storage/storage.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: envSchema,
      // Tests get their variables from the Vitest config, never from a developer's .env.
      ignoreEnvFile: process.env.NODE_ENV === 'test',
    }),
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        loggerParams(config.get('LOG_LEVEL', { infer: true })),
    }),
    // Global: Mailer for any module. Tests replace MailTransport with InMemoryMailTransport.
    MailModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        mailOptions({
          MAIL_TRANSPORT: config.get('MAIL_TRANSPORT', { infer: true }),
          SMTP_URL: config.get('SMTP_URL', { infer: true }),
          MAIL_FROM: config.get('MAIL_FROM', { infer: true }),
        }),
    }),
    // Global: the counters for AuthThrottlerGuard, which only AuthController uses.
    ThrottlerModule.forRoot(authThrottlerOptions),
    // The jobs of the server (the photo cleanup); only here: each import would run them again.
    ScheduleModule.forRoot(),
    DatabaseModule,
    // Global: FileStorage on PHOTOS_DIR. Tests replace it with MemoryFileStorage.
    StorageModule,
    HealthModule,
    AuthModule,
    AdminModule,
    ProfileModule,
    ActivitiesModule,
    SnapshotModule,
    RoomsModule,
    PhotosModule,
    // No database: reads the files of RELEASES_DIR.
    ReleasesModule,
    // The consent and the privacy policy as open pages.
    LegalModule,
    // No routes: the seed commands call it.
    SeedModule,
  ],
})
export class AppModule {}
