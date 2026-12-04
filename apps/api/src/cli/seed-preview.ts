// npm -w apps/api run seed:preview -- [--file <набор.json>] [--start-date ГГГГ-ММ-ДД]
import { runCommand } from './cli.js';
import { seedPreview } from './seed.commands.js';

process.exitCode = await runCommand(seedPreview, process.argv.slice(2));
