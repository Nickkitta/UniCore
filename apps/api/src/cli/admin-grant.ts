// npm -w apps/api run admin:grant -- <email>
import { adminGrant } from './admin.commands.js';
import { runCommand } from './cli.js';

process.exitCode = await runCommand(adminGrant, process.argv.slice(2));
