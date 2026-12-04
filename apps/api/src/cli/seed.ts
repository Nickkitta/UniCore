// npm -w apps/api run seed -- [--file <набор.json>] [--start-date ГГГГ-ММ-ДД]
import { runCommand } from './cli.js';
import { seed } from './seed.commands.js';

process.exitCode = await runCommand(seed, process.argv.slice(2));
