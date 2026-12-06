// npm run release:ota -- --message "Что изменилось" [--dry-run] [--force]
//
// Publishes the current commit as an over-the-air update for the installed APKs with the same
// runtime version: exports the JS bundle and assets, signs the manifest with the private key
// (UNICORE_UPDATES_KEY), uploads the files to deploy/releases on the server over SSH and checks
// what the phones will get. Phones download it in the background on their next launch.
// --dry-run builds and signs without the server; --force publishes for a runtime version that
// differs from the current APK's (only the APKs with that runtime get it).
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  androidReleaseSchema,
  currentUpdatePath,
  otaReleaseSchema,
  releasesUrlPath,
  updatesFolder,
  updateSigningKeyId,
} from '@unicore/shared';
import {
  apiBaseUrl,
  appConfig,
  expo,
  expoUpdates,
  fail,
  fetchWithTimeout,
  formatBytes,
  git,
  jsonOutput,
  main,
  mobileDir,
  previewEnv,
  remoteDir,
  scp,
  shellQuote,
  signingKeyPath,
  ssh,
  sshTarget,
} from './lib.mjs';
import {
  buildManifest,
  parseSignatureHeader,
  sha256Base64Url,
  signManifest,
  verifyManifest,
} from './manifest.mjs';

const platform = 'android';
const maxClockSkewMs = 60_000;

await main(async () => {
  const { values } = parseArgs({
    options: {
      message: { type: 'string', short: 'm' },
      'dry-run': { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
    },
  });
  const message = values.message?.trim();
  if (!message) fail('Нужно описание: npm run release:ota -- --message "Что изменилось"');
  const dryRun = values['dry-run'];

  // 1. The code to publish is a commit, so the update can be found and published again.
  const dirty = await git(['status', '--porcelain']);
  if (dirty && !dryRun)
    fail(`Есть незакоммиченные изменения — выпуск должен совпадать с коммитом:\n${dirty}`);
  const commit = await git(['rev-parse', 'HEAD']);

  const config = await appConfig();
  const baseUrl = await apiBaseUrl();
  const updatesUrl = `${baseUrl}/v1/updates/manifest`;
  if (config.updates?.url !== updatesUrl) {
    fail(
      `updates.url в app.json (${config.updates?.url}) не совпадает с ${updatesUrl} из eas.json`,
    );
  }
  const certificate = await readFile(
    path.join(mobileDir, config.updates.codeSigningCertificate),
    'utf8',
  );
  const privateKey = await readFile(signingKeyPath, 'utf8').catch(() =>
    fail(`Нет закрытого ключа подписи ${signingKeyPath} (переменная UNICORE_UPDATES_KEY)`),
  );

  console.log('Вычисляю runtime version…');
  const { runtimeVersion } = jsonOutput(
    await expoUpdates(['runtimeversion:resolve', '--platform', platform]),
  );
  console.log(`Runtime version: ${runtimeVersion}`);

  // 2. The server: the clock (createdAt decides which update is newer) and the current APK.
  if (!dryRun) {
    const health = await fetchWithTimeout(`${baseUrl}/v1/health`);
    const serverTime = Date.parse(health.headers.get('date') ?? '');
    if (Number.isNaN(serverTime)) fail('Сервер не прислал заголовок Date');
    if (Math.abs(Date.now() - serverTime) > maxClockSkewMs) {
      fail('Часы компьютера расходятся с сервером больше чем на минуту — синхронизируйте время');
    }
    const apk = (
      await ssh(`cat ${shellQuote(`${remoteDir}/android.json`)} 2>/dev/null || true`)
    ).trim();
    if (!apk) {
      console.warn('! APK ещё не выпущен (npm run release:apk): сравнить runtime version не с чем');
    } else {
      const current = androidReleaseSchema.parse(JSON.parse(apk));
      if (current.runtimeVersion !== runtimeVersion && !values.force) {
        fail(
          `Runtime version ${runtimeVersion} не совпадает с текущим APK ${current.version} (${current.runtimeVersion}).\n` +
            'Изменилась нативная часть — нужен новый APK (npm run build:apk, затем npm run release:apk).\n' +
            'Выпустить только для APK с этой runtime version: --force',
        );
      }
    }
  }

  // 3. The bundle and assets, with the EXPO_PUBLIC_* values of the preview build only.
  const work = await mkdtemp(path.join(os.tmpdir(), 'unicore-ota-'));
  const exportDir = path.join(work, 'export');
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('EXPO_PUBLIC_')),
  );
  Object.assign(env, await previewEnv(), { EXPO_NO_DOTENV: '1', NODE_ENV: 'production' });
  console.log('Собираю JS и ресурсы (expo export)…');
  await expo(['export', '--platform', platform, '--output-dir', exportDir], { env, inherit: true });
  const expoClient = jsonOutput(await expo(['config', '--type', 'public', '--json'], { env }));
  const metadata = JSON.parse(await readFile(path.join(exportDir, 'metadata.json'), 'utf8'));

  // 4. The manifest, signed and checked against the certificate the APKs carry.
  const id = randomUUID();
  const createdAt = new Date().toISOString();
  const { manifest, files } = buildManifest({
    id,
    createdAt,
    runtimeVersion,
    metadata,
    platform,
    read: (file) => readFileSync(path.join(exportDir, file)),
    assetsUrl: `${baseUrl}${releasesUrlPath}/assets`,
    expoClient,
  });
  const manifestText = JSON.stringify(manifest);
  const signature = signManifest(manifestText, privateKey);
  if (!verifyManifest(manifestText, signature, certificate)) {
    fail(
      `Ключ ${signingKeyPath} не подходит к сертификату ${config.updates.codeSigningCertificate}`,
    );
  }
  const release = otaReleaseSchema.parse({
    id,
    createdAt,
    platform,
    runtimeVersion,
    commit,
    message,
    manifest: manifestText,
    signature,
  });

  const stage = path.join(work, 'stage', id);
  await mkdir(path.join(stage, 'assets'), { recursive: true });
  let bytes = 0;
  for (const file of files) {
    await copyFile(path.join(exportDir, file.source), path.join(stage, 'assets', file.name));
    bytes += (await stat(path.join(stage, 'assets', file.name))).size;
  }
  await writeFile(path.join(stage, 'current.json'), `${JSON.stringify(release)}\n`);
  console.log(
    `\nОбновление ${id}\n  коммит ${commit.slice(0, 8)}, файлов ${files.length}, ${formatBytes(bytes)}\n  «${message}»`,
  );
  if (dryRun) {
    console.log(
      `\nПробный запуск: подпись верна, файлы — в ${stage}. На сервер ничего не загружено.`,
    );
    return;
  }

  // 5. Upload: the assets first, then current.json with one mv, so a phone that sees the new
  // manifest finds every file. A copy of each release stays in history/.
  console.log(`Загружаю на ${sshTarget}…`);
  const incoming = `${remoteDir}/.incoming`;
  await ssh(`mkdir -p ${shellQuote(incoming)}`);
  await scp([id], `${incoming}/`, path.dirname(stage));
  const folder = updatesFolder(platform, runtimeVersion);
  await ssh(`cd ${shellQuote(remoteDir)}
src=${shellQuote(`.incoming/${id}`)}
mkdir -p assets ${shellQuote(`${folder}/history`)}
for file in "$src"/assets/*; do
  [ -e "assets/\${file##*/}" ] || mv "$file" assets/
done
cp "$src/current.json" ${shellQuote(`${folder}/history/${createdAt.replace(/[:.]/g, '-')}-${id}.json`)}
mv "$src/current.json" ${shellQuote(currentUpdatePath(platform, runtimeVersion))}
rm -rf "$src"`);

  // 6. What a phone gets: the manifest through Caddy with its signature, and every file.
  console.log('Проверяю, что получит телефон…');
  const response = await fetchWithTimeout(updatesUrl, {
    headers: {
      'expo-protocol-version': '1',
      'expo-platform': platform,
      'expo-runtime-version': runtimeVersion,
      accept: 'application/expo+json',
    },
  });
  const served = await response.text();
  const { sig, keyid } = parseSignatureHeader(response.headers.get('expo-signature'));
  if (
    response.status !== 200 ||
    served !== manifestText ||
    sig !== signature ||
    keyid !== updateSigningKeyId
  ) {
    fail(`Сервер отдаёт не это обновление: HTTP ${response.status}`);
  }
  for (const asset of [manifest.launchAsset, ...manifest.assets]) {
    const file = await fetchWithTimeout(asset.url);
    const data = Buffer.from(await file.arrayBuffer());
    if (file.status !== 200 || sha256Base64Url(data) !== asset.hash) {
      fail(`Файл ${asset.url} недоступен или повреждён: HTTP ${file.status}`);
    }
  }
  await rm(work, { recursive: true, force: true });
  console.log(
    `\n✔ Выпущено обновление ${id} для runtime ${runtimeVersion.slice(0, 8)}: телефоны скачают его при следующем запуске.`,
  );
});
