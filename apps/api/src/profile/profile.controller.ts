import { Body, Controller, HttpCode, HttpStatus, Patch } from '@nestjs/common';
import { type ProfilePatch, profilePatchSchema } from '@unicore/shared';
import { type AuthUser, CurrentUser } from '../common/current-user.decorator.js';
import { ProfileService } from './profile.service.js';

/**
 * PATCH /v1/profile: the user's own profile, so there is no id in the address. The schema
 * drops fields the user may not change (id, email, accountKind, isAdmin). Answers 204;
 * the client reloads the snapshot.
 */
@Controller('profile')
export class ProfileController {
  constructor(private readonly profile: ProfileService) {}

  @Patch()
  @HttpCode(HttpStatus.NO_CONTENT)
  update(
    @CurrentUser() user: AuthUser,
    @Body({ schema: profilePatchSchema }) body: ProfilePatch,
  ): Promise<void> {
    return this.profile.update(user.userId, body);
  }
}
