// npm run release:apk -- --changes <файл> [--required] [--build-id <id>] [--dry-run] [--force]
//
// Publishes a finished EAS preview build (the latest one, or --build-id) as the current APK:
// downloads it from EAS (its links expire), uploads it with android.json to deploy/releases on
// the server over SSH, and checks /v1/app/version and the download link. Installed apps with a
// lower versionCode then show "Доступна версия …" with the changes: one line of the file each.
// --required makes this build the minimum: older builds get the blocking "Обновите приложение".
// --force publishes a build that is not newer than the current APK.
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, stat, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';
import { androidReleasePath, androidReleaseSchema, otaReleaseSchema } from '@unicore/shared';
import {
  apiBaseUrl,
  eas,
  expoUpdates,
  fail,
  fetchWithTimeout,
  formatBytes,
  git,
  jsonOutput,
  main,
  remoteDir,
  scp,
  shellQuote,
  ssh,
  sshTarget,
} from './lib.mjs';

await main(async () => {
  const { values } = parseArgs({
    options: {
      changes: { type: 'string' },
      required: { type: 'boolean', default: false },
      'build-id': { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
    },
  });
  if (!values.changes) fail('Нужен файл со списком изменений: --changes changes.txt');
  const changes = (await readFile(values.changes, 'utf8'))
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*[-•*]\s*/, '').trim())
    .filter(Boolean);
  if (changes.length === 0) fail(`В ${values.changes} нет ни одного изменения`);

  // 1. The build on EAS.
  console.log('Ищу сборку на EAS…');
  const build = values['build-id']
    ? jsonOutput(await eas(['build:view', values['build-id'], '--json']))
    : jsonOutput(
        await eas([
          'build:list',
          '--platform',
          'android',
          '--build-profile',
          'preview',
          '--status',
          'finished',
          '--limit',
          '1',
          '--json',
        ]),
      )[0];
  if (!build) fail('Нет готовых сборок preview для Android: npm run build:apk');
  if (build.status !== 'FINISHED' || build.platform !== 'ANDROID') {
    fail(`Сборка ${build.id}: ${build.platform}, ${build.status} — нужна готовая сборка Android`);
  }
  const apkUrl = build.artifacts?.buildUrl;
  if (!apkUrl?.endsWith('.apk')) fail(`У сборки ${build.id} нет APK (${apkUrl})`);
  const versionCode = Number(build.appBuildVersion);
  const runtimeVersion = build.runtimeVersion ?? build.fingerprint?.hash;
  if (!runtimeVersion) fail(`EAS не сообщил runtime version сборки ${build.id}`);
  const commit = build.gitCommitHash ?? '';
  console.log(
    `Сборка ${build.id}: версия ${build.appVersion} (${versionCode}), runtime ${runtimeVersion}, коммит ${commit.slice(0, 8)}`,
  );

  // The runtime the phones will report must be the one updates are published for.
  if (commit && commit === (await git(['rev-parse', 'HEAD']))) {
    const local = jsonOutput(
      await expoUpdates(['runtimeversion:resolve', '--platform', 'android']),
    );
    if (local.runtimeVersion !== runtimeVersion) {
      fail(
        `Runtime version на компьютере (${local.runtimeVersion}) не совпадает с EAS (${runtimeVersion}).\n` +
          'Обновления, выпущенные отсюда, не дойдут до этой сборки. Проверьте npm ci и незакоммиченные файлы.',
      );
    }
  } else {
    console.warn('! Коммит сборки не совпадает с HEAD: runtime version не сверена с компьютером');
  }

  // 2. What is on the server now: the current APK and the over-the-air updates.
  const [apkSection = '', updatesSection = ''] = (
    await ssh(`cd ${shellQuote(remoteDir)}
cat ${androidReleasePath} 2>/dev/null || true
echo '---updates---'
cat updates/android/*/current.json 2>/dev/null || true`)
  ).split('---updates---');
  const previous = apkSection.trim()
    ? androidReleaseSchema.parse(JSON.parse(apkSection.trim()))
    : null;
  if (previous && previous.versionCode >= versionCode && !values.force) {
    fail(
      `На сервере уже версия ${previous.version} (${previous.versionCode}) — эта сборка не новее. Заменить: --force`,
    );
  }
  const updates = updatesSection
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => otaReleaseSchema.parse(JSON.parse(line)))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const latestUpdate = updates[0];
  if (latestUpdate && commit) {
    const included = await git(['merge-base', '--is-ancestor', latestUpdate.commit, commit])
      .then(() => true)
      .catch(() => false);
    if (!included) {
      console.warn(
        `! Сборка не содержит коммит последнего обновления по воздуху (${latestUpdate.commit.slice(0, 8)}, «${latestUpdate.message}»):\n` +
          '  кто установит этот APK, получит код старше, чем у тех, кто обновился по воздуху.',
      );
    }
  }

  const file = `unicore-${build.appVersion}-${versionCode}.apk`;
  const release = androidReleaseSchema.parse({
    versionCode,
    version: build.appVersion,
    minVersionCode: values.required ? versionCode : (previous?.minVersionCode ?? 1),
    runtimeVersion,
    changes,
    file,
    commit,
    publishedAt: new Date().toISOString(),
  });

  // 3. The APK from EAS: its link expires, ours stays.
  const work = await mkdtemp(path.join(os.tmpdir(), 'unicore-apk-'));
  const stage = path.join(work, String(versionCode));
  await mkdir(stage);
  console.log('Скачиваю APK с EAS…');
  const download = await fetchWithTimeout(apkUrl, {}, 10 * 60_000);
  if (!download.ok || !download.body) fail(`EAS не отдал APK: HTTP ${download.status}`);
  await pipeline(Readable.fromWeb(download.body), createWriteStream(path.join(stage, file)));
  const size = (await stat(path.join(stage, file))).size;
  await writeFile(path.join(stage, 'android.json'), `${JSON.stringify(release)}\n`);
  console.log(
    `\nAPK ${file}, ${formatBytes(size)}\n  минимальная версия: ${release.minVersionCode}${values.required ? ' (обязательное обновление)' : ''}\n${changes.map((change) => `  • ${change}`).join('\n')}`,
  );
  if (values['dry-run']) {
    console.log(`\nПробный запуск: файлы — в ${stage}. На сервер ничего не загружено.`);
    return;
  }

  // 4. Upload: the APK first, then android.json with one mv, so the link in it always works.
  console.log(`Загружаю на ${sshTarget}…`);
  const incoming = `${remoteDir}/.incoming`;
  await ssh(`mkdir -p ${shellQuote(incoming)}`);
  await scp([String(versionCode)], `${incoming}/`, work);
  await ssh(`cd ${shellQuote(remoteDir)}
src=${shellQuote(`.incoming/${versionCode}`)}
mkdir -p apk
mv "$src"/${shellQuote(file)} apk/
mv "$src/android.json" ${androidReleasePath}
rm -rf "$src"`);

  // 5. What the apps get.
  const baseUrl = await apiBaseUrl();
  const version = await (await fetchWithTimeout(`${baseUrl}/v1/app/version`)).json();
  if (version?.android?.versionCode !== versionCode) {
    fail(`/v1/app/version отдаёт не эту сборку: ${JSON.stringify(version)}`);
  }
  const head = await fetchWithTimeout(version.android.apkUrl, { headers: { Range: 'bytes=0-99' } });
  await head.body?.cancel();
  if (head.status !== 206)
    fail(`APK по ссылке ${version.android.apkUrl} недоступен: HTTP ${head.status}`);
  await rm(work, { recursive: true, force: true });
  console.log(
    `\n✔ Выпущен APK ${release.version} (${versionCode}): ${version.android.apkUrl}\n` +
      '  Приложения с меньшим versionCode покажут окно обновления при запуске.',
  );
});
