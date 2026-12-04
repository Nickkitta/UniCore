import { Module } from '@nestjs/common';
import { SeedService } from './seed.service.js';

/**
 * The seeder: writes a seed set (apps/api/seed/*.json) through SeedService. No routes: the
 * seed commands (src/cli/seed.commands.ts) call it. Writes `users`, `profiles`,
 * `organizations` and `activities`, only the rows of its sets (marked with `seed_key`).
 */
@Module({
  providers: [SeedService],
})
export class SeedModule {}
