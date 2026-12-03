// npm -w apps/api run admin:revoke -- <email>
import { adminRevoke } from './admin.commands.js';
import { runCommand } from './cli.js';

process.exitCode = await runCommand(adminRevoke, process.argv.slice(2));
