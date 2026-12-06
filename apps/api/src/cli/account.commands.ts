import { idSchema } from '@unicore/shared';
import { AccountDeletionService } from '../auth/account-deletion.service.js';
import { UsersService } from '../auth/users.service.js';
import { DomainError } from '../common/domain-error.js';
import { parseEmail } from './admin.commands.js';
import { type Command, UsageError } from './cli.js';

type Target = { email: string } | { id: string };

/**
 * account:delete — deletes an account and everything that is the person's (task 8.10), for a
 * request that came by email; the app has its own button. `--id` deletes by the id from the
 * `Account deleted` lines of the log: after a restore from a backup, the accounts deleted since
 * then are back and go again (deploy/README.md).
 */
export const accountDelete: Command<Target> = {
  usage: 'npm -w apps/api run account:delete -- <почта> | --id <id аккаунта>',
  parse(args) {
    if (args[0] !== '--id') return { email: parseEmail(args) };
    const parsed = idSchema.safeParse(args[1]?.toLowerCase());
    if (args.length !== 2 || !parsed.success) {
      throw new UsageError('После --id нужен id аккаунта (UUID)');
    }
    return { id: parsed.data };
  },
  async run(app, target, io) {
    const label = 'id' in target ? target.id : target.email;
    const notFound = new DomainError('UNICORE_NOT_FOUND', `Аккаунт ${label} не найден`);
    const userId = 'id' in target ? target.id : await app.get(UsersService).idByEmail(target.email);
    if (!userId) throw notFound;
    const result = await app
      .get(AccountDeletionService)
      .delete(userId)
      .catch((error: unknown) => {
        // No such account: a mistyped id, or one deleted before the backup.
        if (error instanceof DomainError && error.code === 'UNICORE_AUTH_REQUIRED') throw notFound;
        throw error;
      });
    io.out(
      `Удалён аккаунт ${label}: событий ${result.events}, сообщений ${result.messages}, фото ${result.photos}`,
    );
    if (result.organizations.length > 0) {
      io.out(
        `Вместе с ним удалены сообщества: ${result.organizations.join(', ')}; их события остались без сообщества`,
      );
    }
  },
};
