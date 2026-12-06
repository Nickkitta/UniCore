// npm -w apps/api run account:delete -- <почта> | --id <id аккаунта>
import { accountDelete } from './account.commands.js';
import { runCommand } from './cli.js';

process.exitCode = await runCommand(accountDelete, process.argv.slice(2));
