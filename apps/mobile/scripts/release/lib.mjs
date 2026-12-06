// Shared helpers of the release scripts: running the Expo, EAS and git CLIs, SSH to the
// server, the settings of the preview build. The scripts run on the owner's machine; the server
// gets only the files (deploy/README.md, «Выпуски приложения»).
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

export const mobileDir = fileURLToPath(new URL('../../', import.meta.url));
export const repoDir = path.resolve(mobileDir, '../..');

/** The server over SSH, with the key you log in with: `deploy@<domain>`. */
export const sshTarget = process.env.UNICORE_RELEASES_SSH || 'deploy@api.unicore-app.ru';
/** deploy/releases of the checkout on the server, mounted into the api and Caddy. */
export const remoteDir = process.env.UNICORE_RELEASES_DIR || '/opt/unicore/deploy/releases';
/** The private key of update signing: never in the repository, never on the server. */
export const signingKeyPath =
  process.env.UNICORE_UPDATES_KEY ||
  path.join(os.homedir(), '.unicore', 'update-keys', 'private-key.pem');

/** A message for the owner and exit code 1, without a stack trace. */
export class ReleaseError extends Error {}

export function fail(message) {
  throw new ReleaseError(message);
}

/** Runs the script's main and turns a ReleaseError into a plain message. */
export async function main(run) {
  try {
    await run();
  } catch (error) {
    if (!(error instanceof ReleaseError)) throw error;
    console.error(`\n✖ ${error.message}`);
    process.exitCode = 1;
  }
}

/**
 * Runs a program and returns its stdout. `inherit` shows its output instead (long builds);
 * `input` goes to stdin. A non-zero exit fails with the program's stderr.
 */
export function run(command, args, { cwd = mobileDir, env = process.env, input, inherit } = {}) {
  return new Promise((resolve, reject) => {
    const stdio = [
      input === undefined ? 'ignore' : 'pipe',
      inherit ? 'inherit' : 'pipe',
      inherit ? 'inherit' : 'pipe',
    ];
    // npx is a .cmd on Windows, which Node starts only through a shell, as one command line.
    // Only plain words go into it, so the shell has nothing to interpret.
    const viaShell = process.platform === 'win32' && command === 'npx';
    if (viaShell && !args.every((arg) => /^[\w@.:=/-]+$/.test(arg))) {
      fail(`Недопустимый аргумент для ${command}: ${args.join(' ')}`);
    }
    const child = viaShell
      ? spawn([command, ...args].join(' '), { cwd, env, stdio, shell: true })
      : spawn(command, args, { cwd, env, stdio });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => (stdout += chunk));
    child.stderr?.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(stdout);
      else
        reject(
          new ReleaseError(
            `${path.basename(command)} ${args.slice(0, 2).join(' ')} завершился с кодом ${code}${stderr ? `:\n${stderr.trim()}` : ''}`,
          ),
        );
    });
    if (input !== undefined) child.stdin.end(input);
  });
}

/** The Expo CLI of the project (hoisted to the repository root by npm workspaces). */
export function expo(args, options) {
  return run(process.execPath, [require.resolve('expo/bin/cli'), ...args], options);
}

export function expoUpdates(args, options) {
  return run(process.execPath, [require.resolve('expo-updates/bin/cli.js'), ...args], options);
}

export function eas(args, options) {
  return run('npx', ['--yes', 'eas-cli@latest', ...args, '--non-interactive'], options);
}

export async function git(args) {
  return (await run('git', args, { cwd: repoDir })).trim();
}

/**
 * The JSON a CLI printed: one line (expo-updates) or indented (eas), maybe after notices. Tries
 * each line that starts with { or [ as the start of the JSON that runs to the end.
 */
export function jsonOutput(output) {
  const text = output.trim();
  for (const { index } of text.matchAll(/^[[{]/gm)) {
    try {
      return JSON.parse(text.slice(index));
    } catch {
      // A notice that happens to start with a bracket: try the next line.
    }
  }
  fail(`Нет JSON в выводе команды:\n${output}`);
}

/** Runs a POSIX shell script on the server as deploy, `set -eu` first. */
export function ssh(script) {
  return run('ssh', [sshTarget, 'sh', '-s'], { input: `set -eu\n${script}\n` });
}

/**
 * Copies files and folders of `cwd` to the server. Relative paths only: scp would read `C:` of
 * a Windows path as a host name.
 */
export function scp(names, remotePath, cwd) {
  return run('scp', ['-r', '-q', ...names, `${sshTarget}:${remotePath}`], { cwd });
}

/** A value safe inside single quotes of a shell script. */
export function shellQuote(value) {
  if (value.includes("'")) fail(`Недопустимая кавычка в «${value}»`);
  return `'${value}'`;
}

export async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

export async function appConfig() {
  return (await readJson(path.join(mobileDir, 'app.json'))).expo;
}

/**
 * The `env` of the preview build in eas.json: the EXPO_PUBLIC_* values the APK was built with.
 * An update must be exported with the same ones, Metro inlines them into the code.
 */
export async function previewEnv() {
  const easJson = await readJson(path.join(mobileDir, 'eas.json'));
  const env = easJson.build?.preview?.env;
  if (!env?.EXPO_PUBLIC_API_BASE_URL)
    fail('В eas.json у профиля preview нет EXPO_PUBLIC_API_BASE_URL');
  return env;
}

/** The API base URL of the preview build, without a trailing slash. */
export async function apiBaseUrl() {
  return (await previewEnv()).EXPO_PUBLIC_API_BASE_URL.replace(/\/+$/, '');
}

/** fetch that gives up after `timeoutMs`. */
export async function fetchWithTimeout(url, init = {}, timeoutMs = 30_000) {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    fail(`Нет ответа от ${url}: ${error.message}`);
  }
}

export function formatBytes(bytes) {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} МБ`
    : `${Math.ceil(bytes / 1024)} КБ`;
}
