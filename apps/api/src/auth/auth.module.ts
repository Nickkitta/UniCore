import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AdminModule } from '../admin/admin.module.js';
import { AccountDeletionService } from './account-deletion.service.js';
import { AccountController } from './account.controller.js';
import { AuthController } from './auth.controller.js';
import { AuthGuard } from './auth.guard.js';
import { AuthService } from './auth.service.js';
import { EmailVerificationService } from './email-verification.service.js';
import { PasswordResetService } from './password-reset.service.js';
import { TokensService } from './tokens.service.js';
import { UsersService } from './users.service.js';

/**
 * Accounts, passwords, sessions, email confirmation, password reset, the /v1/auth/* routes and
 * the global AuthGuard, which every route but the `@Public()` ones goes through. Deleting an account
 * (DELETE /v1/account, account:delete) cascades to the tables of other modules and removes the
 * photo files from FileStorage: the one place besides PhotosModule that deletes them.
 */
@Module({
  imports: [AdminModule],
  controllers: [AuthController, AccountController],
  providers: [
    UsersService,
    TokensService,
    EmailVerificationService,
    PasswordResetService,
    AuthService,
    AccountDeletionService,
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
  exports: [UsersService, TokensService, AccountDeletionService],
})
export class AuthModule {}
