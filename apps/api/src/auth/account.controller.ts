import { Body, Controller, Delete, HttpCode, HttpStatus, UseGuards } from '@nestjs/common';
import { type DeleteAccountRequest, deleteAccountRequestSchema } from '@unicore/shared';
import { type AuthUser, CurrentUser } from '../common/current-user.decorator.js';
import { AccountDeletionService } from './account-deletion.service.js';
import { AuthThrottlerGuard } from './rate-limits.js';

/** The signed-in user's own account. */
@Controller('account')
// Limited like sign-in: a stolen access token mustn't be a way to guess the password.
@UseGuards(AuthThrottlerGuard)
export class AccountController {
  constructor(private readonly deletion: AccountDeletionService) {}

  /**
   * Deletes the account and everything that is the person's at once, after the password once
   * more: 204, then the session is gone too. A wrong password is 403 UNICORE_WRONG_PASSWORD.
   */
  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  delete(
    @CurrentUser() user: AuthUser,
    @Body({ schema: deleteAccountRequestSchema }) body: DeleteAccountRequest,
  ): Promise<void> {
    return this.deletion.deleteWithPassword(user.userId, body.password);
  }
}
