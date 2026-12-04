import type { ExecutionContext } from '@nestjs/common';
import type { AuthUser } from '../common/current-user.decorator.js';
import { DomainError } from '../common/domain-error.js';
import { AdminGuard } from './admin.guard.js';
import type { AdminsService } from './admins.service.js';

/** A request context with the user AuthGuard would have put on it. */
function contextOf(user?: AuthUser) {
  return {
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}

function guardWith(isAdmin: boolean) {
  const admins = { isAdmin: vi.fn().mockResolvedValue(isAdmin) };
  return { guard: new AdminGuard(admins as unknown as AdminsService), admins };
}

describe('AdminGuard', () => {
  it('lets an administrator through, checking the role in the database', async () => {
    const { guard, admins } = guardWith(true);
    await expect(guard.canActivate(contextOf({ userId: 'admin-id' }))).resolves.toBe(true);
    expect(admins.isAdmin).toHaveBeenCalledWith('admin-id');
  });

  it('answers UNICORE_FORBIDDEN to anyone else', async () => {
    const { guard } = guardWith(false);
    const error = await guard
      .canActivate(contextOf({ userId: 'user-id' }))
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe('UNICORE_FORBIDDEN');
  });

  it('answers UNICORE_FORBIDDEN without a user, without asking the database', async () => {
    const { guard, admins } = guardWith(true);
    await expect(guard.canActivate(contextOf())).rejects.toBeInstanceOf(DomainError);
    expect(admins.isAdmin).not.toHaveBeenCalled();
  });
});
