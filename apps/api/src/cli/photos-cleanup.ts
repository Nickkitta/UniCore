// npm -w apps/api run photos:cleanup
import { runCommand } from './cli.js';
import { photosCleanup } from './photos.commands.js';

process.exitCode = await runCommand(photosCleanup, process.argv.slice(2));
