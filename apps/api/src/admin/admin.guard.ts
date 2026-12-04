import { type CanActivate, type ExecutionContext, Injectable, UseGuards } from '@nestjs/common';
import type { AuthenticatedRequest } from '../common/current-user.decorator.js';
import { DomainError } from '../common/domain-error.js';
import { AdminsService } from './admins.service.js';

/**
 * Lets administrators through, anyone else gets 403 UNICORE_FORBIDDEN. Runs after the global
 * AuthGuard, which has put the user on the request. The role is read from the database on
 * every request: the access token carries no roles, so admin:revoke works at once.
 */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly admins: AdminsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const { user } = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!user || !(await this.admins.isAdmin(user.userId))) {
      throw new DomainError('UNICORE_FORBIDDEN');
    }
    return true;
  }
}

/** Administrators only: on the controllers of /v1/admin/*. */
export const AdminOnly = () => UseGuards(AdminGuard);
