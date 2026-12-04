// npm -w apps/api run seed:refresh -- [--file <набор.json>] [--start-date ГГГГ-ММ-ДД]
import { runCommand } from './cli.js';
import { seedRefresh } from './seed.commands.js';

process.exitCode = await runCommand(seedRefresh, process.argv.slice(2));
