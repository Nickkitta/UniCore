import { emailSchema } from '@unicore/shared';
import { AdminsService } from '../admin/admins.service.js';
import { type Command, UsageError } from './cli.js';

/** The single argument: an email, normalized like the API does. */
export function parseEmail(args: string[]): string {
  if (args.length !== 1) throw new UsageError('Нужна ровно одна почта');
  const parsed = emailSchema.safeParse(args[0]);
  if (!parsed.success) throw new UsageError(`Неверная почта: ${args[0]}`);
  return parsed.data;
}

/** admin:grant — makes the user with the email an administrator. */
export const adminGrant: Command<string> = {
  usage: 'npm -w apps/api run admin:grant -- <почта>',
  parse: parseEmail,
  async run(app, email, io) {
    const result = await app.get(AdminsService).grant(email);
    io.out(
      result.changed ? `${result.email} теперь администратор` : `${result.email} уже администратор`,
    );
  },
};

/** admin:revoke — takes the admin role away; it takes effect on the user's next request. */
export const adminRevoke: Command<string> = {
  usage: 'npm -w apps/api run admin:revoke -- <почта>',
  parse: parseEmail,
  async run(app, email, io) {
    const result = await app.get(AdminsService).revoke(email);
    io.out(
      result.changed
        ? `${result.email} больше не администратор`
        : `${result.email} и так не администратор`,
    );
  },
};
