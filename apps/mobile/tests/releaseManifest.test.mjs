import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { beforeAll, describe, expect, it } from 'vitest';

import {
  buildManifest,
  exportedFiles,
  parseSignatureHeader,
  signManifest,
  verifyManifest,
} from '../scripts/release/manifest.mjs';

// The certificate library expo-updates' `codesigning:generate` uses, resolved through it.
const require = createRequire(import.meta.url);
const certificates = createRequire(require.resolve('expo-updates/package.json'))(
  '@expo/code-signing-certificates',
);

const bundle = Buffer.from('bytecode of the app');
const icon = Buffer.from('png bytes');
const font = Buffer.from('ttf bytes');

/** metadata.json as `expo export` writes it on Windows: backslashes in asset paths. */
const metadata = {
  version: 0,
  bundler: 'metro',
  fileMetadata: {
    android: {
      bundle: '_expo/static/js/android/entry-1a2b3c.hbc',
      assets: [
        { path: 'assets\\0a328cd9', ext: 'png' },
        { path: 'assets\\5f4dcc3b', ext: 'ttf' },
        // The same file twice (two names for one image): uploaded once.
        { path: 'assets\\0a328cd9', ext: 'png' },
      ],
    },
  },
};
const files = {
  '_expo/static/js/android/entry-1a2b3c.hbc': bundle,
  'assets/0a328cd9': icon,
  'assets/5f4dcc3b': font,
};

const sha256 = (data) => createHash('sha256').update(data).digest('base64url');
const md5 = (data) => createHash('md5').update(data).digest('hex');

function build() {
  return buildManifest({
    id: '0b7e2f57-3d4c-4b1a-9e8f-1a2b3c4d5e6f',
    createdAt: '2026-12-06T12:00:00.000Z',
    runtimeVersion: '93ea5830459096f483de7ce71ad7e729434041d7',
    metadata,
    platform: 'android',
    read: (file) => {
      if (!files[file]) throw new Error(`unexpected path ${file}`);
      return files[file];
    },
    assetsUrl: 'https://api.example.test/releases/assets',
    expoClient: { name: 'UniCore', scheme: 'unicore' },
  });
}

describe('exportedFiles', () => {
  it('turns Windows paths into URL paths and takes the bundle extension', () => {
    expect(exportedFiles(metadata, 'android')).toEqual({
      bundle: { path: '_expo/static/js/android/entry-1a2b3c.hbc', ext: 'hbc' },
      assets: [
        { path: 'assets/0a328cd9', ext: 'png' },
        { path: 'assets/5f4dcc3b', ext: 'ttf' },
        { path: 'assets/0a328cd9', ext: 'png' },
      ],
    });
  });

  it('fails without a bundle of the platform', () => {
    expect(() => exportedFiles(metadata, 'ios')).toThrow('no ios bundle');
  });
});

describe('buildManifest', () => {
  it('describes the bundle as the launch asset', () => {
    const { manifest } = build();
    expect(manifest.launchAsset).toEqual({
      hash: sha256(bundle),
      key: md5(bundle),
      contentType: 'application/javascript',
      fileExtension: '.bundle',
      url: `https://api.example.test/releases/assets/${sha256(bundle)}.hbc`,
    });
  });

  it('describes each asset: SHA-256 for the check, MD5 for expo-asset, the extension with a dot', () => {
    const { manifest } = build();
    expect(manifest.assets[0]).toEqual({
      hash: sha256(icon),
      key: md5(icon),
      contentType: 'image/png',
      fileExtension: '.png',
      url: `https://api.example.test/releases/assets/${sha256(icon)}.png`,
    });
    expect(manifest.assets[1]).toMatchObject({ contentType: 'font/ttf', fileExtension: '.ttf' });
  });

  it('carries the public app config and the fields of the protocol', () => {
    const { manifest } = build();
    expect(manifest).toMatchObject({
      id: '0b7e2f57-3d4c-4b1a-9e8f-1a2b3c4d5e6f',
      createdAt: '2026-12-06T12:00:00.000Z',
      runtimeVersion: '93ea5830459096f483de7ce71ad7e729434041d7',
      metadata: {},
      extra: { expoClient: { name: 'UniCore', scheme: 'unicore' } },
    });
  });

  it('uploads each file once under its hash', () => {
    const { files: upload } = build();
    expect(upload).toEqual([
      { name: `${sha256(bundle)}.hbc`, source: '_expo/static/js/android/entry-1a2b3c.hbc' },
      { name: `${sha256(icon)}.png`, source: 'assets/0a328cd9' },
      { name: `${sha256(font)}.ttf`, source: 'assets/5f4dcc3b' },
    ]);
  });
});

describe('the signature', () => {
  let privateKey;
  let certificate;

  beforeAll(() => {
    const keyPair = certificates.generateKeyPair();
    certificate = certificates.convertCertificateToCertificatePEM(
      certificates.generateSelfSignedCodeSigningCertificate({
        keyPair,
        validityNotBefore: new Date(),
        validityNotAfter: new Date(Date.now() + 24 * 60 * 60 * 1000),
        commonName: 'UniCore test',
      }),
    );
    privateKey = certificates.convertKeyPairToPEM(keyPair).privateKeyPEM;
  }, 30_000);

  it('matches the certificate for the exact text and nothing else', () => {
    const text = JSON.stringify(build().manifest);
    const signature = signManifest(text, privateKey);
    expect(verifyManifest(text, signature, certificate)).toBe(true);
    // Re-serialized JSON is other bytes: the server must send the text as signed.
    expect(verifyManifest(JSON.stringify(JSON.parse(text), null, 1), signature, certificate)).toBe(
      false,
    );
    expect(verifyManifest(text.replace('UniCore', 'Evil'), signature, certificate)).toBe(false);
  });

  it('is read back from the expo-signature header', () => {
    expect(parseSignatureHeader('sig="ab+/=", keyid="main"')).toEqual({
      sig: 'ab+/=',
      keyid: 'main',
    });
    expect(parseSignatureHeader(null)).toEqual({ sig: undefined, keyid: undefined });
  });
});
