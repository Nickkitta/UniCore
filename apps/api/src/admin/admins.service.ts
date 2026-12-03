import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { normalizeEmail } from '@unicore/shared';
import { eq } from 'drizzle-orm';
import { DomainError } from '../common/domain-error.js';
import type { Db } from '../db/database.js';
import { admins, users } from '../db/schema.js';

/** What grant or revoke did; `changed: false` means the user already had that role. */
export interface AdminChange {
  email: string;
  changed: boolean;
}

/**
 * The admin role. Only the admin:grant and admin:revoke commands change it: there is no route
 * for that. The access token carries no roles, so a revoke takes effect on the next request.
 */
@Injectable()
export class AdminsService {
  constructor(@InjectDrizzle() private readonly db: Db) {}

  /** Makes the user with this email an administrator. Throws UNICORE_NOT_FOUND. */
  async grant(email: string): Promise<AdminChange> {
    const user = await this.findUser(email);
    const granted = await this.db
      .insert(admins)
      .values({ userId: user.id })
      .onConflictDoNothing({ target: admins.userId })
      .returning({ userId: admins.userId });
    return { email: user.email, changed: granted.length > 0 };
  }

  /** Takes the admin role from the user with this email. Throws UNICORE_NOT_FOUND. */
  async revoke(email: string): Promise<AdminChange> {
    const user = await this.findUser(email);
    const revoked = await this.db
      .delete(admins)
      .where(eq(admins.userId, user.id))
      .returning({ userId: admins.userId });
    return { email: user.email, changed: revoked.length > 0 };
  }

  /** Whether the user is an administrator right now. */
  async isAdmin(userId: string): Promise<boolean> {
    const rows = await this.db
      .select({ userId: admins.userId })
      .from(admins)
      .where(eq(admins.userId, userId));
    return rows.length > 0;
  }

  private async findUser(email: string) {
    const normalized = normalizeEmail(email);
    const [user] = await this.db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(eq(users.email, normalized));
    if (!user) {
      throw new DomainError('UNICORE_NOT_FOUND', `Пользователь с почтой ${normalized} не найден`);
    }
    return user;
  }
}
