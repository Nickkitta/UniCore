import type { INestApplicationContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { DomainError } from '../common/domain-error.js';
import type { Env } from '../config/env.js';
import { describeDatabase } from '../db/database.js';

// Server commands run from a terminal: `npm -w apps/api run <command> -- <args>`. Each one
// starts the app without HTTP, with the same .env, migrations and services as the server,
// and calls a service. The scripts run the built files in dist/cli: the sources use
// decorators, which Node can't strip. On PGlite run them only while the server is stopped:
// PGlite allows one process per data folder.

/** Where a command writes: the terminal, or the lines a test collects. */
export interface CliIo {
  out(line: string): void;
  err(line: string): void;
}

export const processIo: CliIo = {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
};

/** Wrong arguments: the command prints its usage and doesn't start the app. */
export class UsageError extends Error {
  override readonly name = 'UsageError';
}

export const exitCodes = { ok: 0, failed: 1, usage: 2 } as const;

export interface Command<Input> {
  /** How to call the command, printed after a usage error. */
  usage: string;
  /** Checks the arguments before the app starts; throws UsageError. */
  parse(args: string[]): Input;
  /** Does the work; a DomainError is printed as the command's error. */
  run(app: INestApplicationContext, input: Input, io: CliIo): Promise<void>;
}

/**
 * Runs a command and returns the exit code: 0 done, 1 failed, 2 wrong arguments.
 * An entry file in this folder calls it: `process.exitCode = await runCommand(…)`.
 */
export async function runCommand<Input>(
  command: Command<Input>,
  args: string[],
  io: CliIo = processIo,
): Promise<number> {
  let input: Input;
  try {
    input = command.parse(args);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    io.err(error.message);
    io.err(`Использование: ${command.usage}`);
    return exitCodes.usage;
  }

  let app: INestApplicationContext;
  try {
    // Warnings and errors only: the startup lines of Nest would bury the command's output.
    app = await NestFactory.createApplicationContext(AppModule, {
      logger: ['error', 'warn'],
      abortOnError: false,
    });
  } catch {
    // Nest has printed the error already (its ExceptionHandler), e.g. an unreachable database.
    return exitCodes.failed;
  }

  try {
    const config = app.get<ConfigService<Env, true>>(ConfigService);
    const database = describeDatabase({
      databaseUrl: config.get('DATABASE_URL', { infer: true }),
      pgliteDir: config.get('PGLITE_DIR', { infer: true }),
    });
    io.out(`База: ${database}`);
    await command.run(app, input, io);
    return exitCodes.ok;
  } catch (error) {
    if (error instanceof DomainError) io.err(error.message);
    else io.err(error instanceof Error ? (error.stack ?? error.message) : String(error));
    return exitCodes.failed;
  } finally {
    await app.close();
  }
}
