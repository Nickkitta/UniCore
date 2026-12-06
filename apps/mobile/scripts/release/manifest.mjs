// The manifest of an over-the-air update (Expo Updates protocol v1) from the output of
// `expo export`, and its signature. No I/O here: release-ota.mjs reads the files, the tests
// call these functions directly.
import { createHash, createSign, createVerify, X509Certificate } from 'node:crypto';
import path from 'node:path';

/** base64url SHA-256: the `hash` expo-updates checks after downloading a file. */
export function sha256Base64Url(data) {
  return createHash('sha256').update(data).digest('base64url');
}

/**
 * MD5 hex: the `key` of a file. It must equal the hash Metro gives the asset (`fileHashes`),
 * which is also its file name in the export: expo-asset finds the downloaded file by it.
 */
export function md5Hex(data) {
  return createHash('md5').update(data).digest('hex');
}

const contentTypes = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  ttf: 'font/ttf',
  otf: 'font/otf',
  woff: 'font/woff',
  woff2: 'font/woff2',
  json: 'application/json',
  html: 'text/html',
  js: 'application/javascript',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  mp4: 'video/mp4',
};

export function contentTypeOf(ext) {
  return contentTypes[ext.toLowerCase()] ?? 'application/octet-stream';
}

/** `expo export` on Windows writes `assets\<md5>` into metadata.json. */
const posix = (file) => file.replaceAll('\\', '/');

/**
 * The files of one platform in metadata.json of `expo export`: the bundle (Hermes bytecode,
 * `.hbc`) and the assets, with paths relative to the export folder.
 */
export function exportedFiles(metadata, platform) {
  const files = metadata?.fileMetadata?.[platform];
  if (!files?.bundle) throw new Error(`metadata.json has no ${platform} bundle`);
  const bundle = posix(files.bundle);
  return {
    bundle: { path: bundle, ext: path.posix.extname(bundle).slice(1) },
    assets: (files.assets ?? []).map((asset) => ({ path: posix(asset.path), ext: asset.ext })),
  };
}

/**
 * The manifest and the files to upload. `read(path)` returns the bytes of an exported file;
 * each file is uploaded as `<hash>.<ext>` and served at `${assetsUrl}/<hash>.<ext>`, so an
 * unchanged file keeps its URL and the phone doesn't download it again.
 * `expoClient` is the public app config (`expo config --type public --json`): without it
 * Constants.expoConfig is null while an update runs, and expo-router reads it.
 */
export function buildManifest({
  id,
  createdAt,
  runtimeVersion,
  metadata,
  platform,
  read,
  assetsUrl,
  expoClient,
}) {
  const { bundle, assets } = exportedFiles(metadata, platform);
  const files = new Map();
  const describe = (file, isLaunchAsset) => {
    const data = read(file.path);
    const hash = sha256Base64Url(data);
    const name = `${hash}.${file.ext}`;
    files.set(name, file.path);
    return {
      hash,
      key: md5Hex(data),
      // As eas update and Expo's reference server label them; the client ignores both here.
      contentType: isLaunchAsset ? 'application/javascript' : contentTypeOf(file.ext),
      fileExtension: isLaunchAsset ? '.bundle' : `.${file.ext}`,
      url: `${assetsUrl}/${name}`,
    };
  };
  const manifest = {
    id,
    createdAt,
    runtimeVersion,
    launchAsset: describe(bundle, true),
    assets: assets.map((asset) => describe(asset, false)),
    metadata: {},
    extra: { expoClient },
  };
  return {
    manifest,
    files: [...files].map(([name, source]) => ({ name, source })),
  };
}

/** RSA-SHA256 of the exact manifest text, base64: `sig` of the expo-signature header. */
export function signManifest(text, privateKeyPem) {
  return createSign('RSA-SHA256').update(text, 'utf8').sign(privateKeyPem, 'base64');
}

/** Whether the signature matches the certificate built into the APK. */
export function verifyManifest(text, signature, certificatePem) {
  const { publicKey } = new X509Certificate(certificatePem);
  return createVerify('RSA-SHA256').update(text, 'utf8').verify(publicKey, signature, 'base64');
}

/** `sig` and `keyid` of an expo-signature header: `sig="…", keyid="main"`. */
export function parseSignatureHeader(value) {
  const field = (name) => new RegExp(`${name}="([^"]*)"`).exec(value ?? '')?.[1];
  return { sig: field('sig'), keyid: field('keyid') };
}
