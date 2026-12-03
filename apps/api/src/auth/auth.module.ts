import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AdminModule } from '../admin/admin.module.js';
import { AuthController } from './auth.controller.js';
import { AuthGuard } from './auth.guard.js';
import { AuthService } from './auth.service.js';
import { EmailVerificationService } from './email-verification.service.js';
import { TokensService } from './tokens.service.js';
import { UsersService } from './users.service.js';

/**
 * Accounts, passwords, sessions, email confirmation, the /v1/auth/* routes and the global
 * AuthGuard, which every route but the `@Public()` ones goes through.
 */
@Module({
  imports: [AdminModule],
  controllers: [AuthController],
  providers: [
    UsersService,
    TokensService,
    EmailVerificationService,
    AuthService,
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
  exports: [UsersService, TokensService],
})
export class AuthModule {}
