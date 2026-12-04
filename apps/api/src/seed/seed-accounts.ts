import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// The passwords of the seeded accounts: one file per set, never printed to the console. A
// password is saved before its account is written, so an interrupted run takes the same password
// next time instead of leaving an account nobody can sign in to.

export interface SeedAccount {
  id: string;
  email: string;
  password: string;
  /** `pending` until the transaction that creates the account has committed. */
  status: 'pending' | 'created';
}

export interface SeedAccountsFile {
  namespace: string;
  accounts: SeedAccount[];
}

/** `<dir>/<namespace>.accounts.json`, absolute: the commands print it. */
export function seedAccountsPath(dir: string, namespace: string): string {
  return path.resolve(dir, `${namespace}.accounts.json`);
}

/** The file of the set, or an empty one if there is none yet. */
export async function readSeedAccounts(file: string, namespace: string): Promise<SeedAccountsFile> {
  if (!existsSync(file)) return { namespace, accounts: [] };
  const data = JSON.parse(await readFile(file, 'utf8')) as SeedAccountsFile;
  return { namespace, accounts: Array.isArray(data.accounts) ? data.accounts : [] };
}

/** Writes the file readable by its owner only (the mode has no effect on Windows). */
export async function writeSeedAccounts(file: string, data: SeedAccountsFile): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
}

/** A random password: 24 characters of base64url, far above the minimum length. */
export function seedPassword(): string {
  return randomBytes(18).toString('base64url');
}
