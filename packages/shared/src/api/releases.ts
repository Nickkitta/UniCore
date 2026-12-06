import { z } from 'zod';

// App releases (task 8.12): over-the-air updates (the Expo Updates protocol) and APK builds.
// The release scripts on the owner's machine write the files of RELEASES_DIR, the server reads
// them, Caddy serves the asset and APK files; these schemas and paths are shared by all three.

/** Platforms of the Expo Updates protocol; only Android builds are made so far. */
export const updatePlatforms = ['android', 'ios'] as const;
export type UpdatePlatform = (typeof updatePlatforms)[number];

/**
 * A runtime version: the fingerprint hash (40 hex digits) or a plain version. It becomes a
 * folder name in RELEASES_DIR, so dots and slashes that would leave the folder are refused.
 */
export const runtimeVersionSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);

/**
 * The headers of GET /v1/updates/manifest the server reads (protocol v1, lower-cased by Node).
 * expo-updates also sends the embedded update id, the install id and others: they are ignored.
 */
export const updateRequestHeadersSchema = z.object({
  'expo-protocol-version': z.literal('1'),
  'expo-platform': z.enum(updatePlatforms),
  'expo-runtime-version': runtimeVersionSchema,
  /** The update the app runs now; missing on the first launch of some versions. */
  'expo-current-update-id': z.string().optional(),
});
export type UpdateRequestHeaders = z.infer<typeof updateRequestHeadersSchema>;

/**
 * The current over-the-air update of a platform and runtime version, `currentUpdatePath()`.
 * The manifest is kept as the string that was signed: the server sends it byte for byte, and
 * the app checks `signature` against the certificate built into the APK.
 */
export const otaReleaseSchema = z.object({
  id: z.uuid(),
  createdAt: z.iso.datetime(),
  platform: z.enum(updatePlatforms),
  runtimeVersion: runtimeVersionSchema,
  /** The git commit the update was exported from. */
  commit: z.string(),
  message: z.string(),
  manifest: z.string().min(1),
  /** RSA-SHA256 of `manifest`, base64. */
  signature: z.string().min(1),
});
export type OtaRelease = z.infer<typeof otaReleaseSchema>;

/** A file name of `apk/`: no folders, no leading dot. */
export const apkFileSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*\.apk$/);

/** The current APK, `androidReleasePath`. */
export const androidReleaseSchema = z
  .object({
    /** android.versionCode of the build; EAS raises it with every build (`autoIncrement`). */
    versionCode: z.number().int().positive(),
    /** The version shown to people, `version` of app.json. */
    version: z.string().min(1),
    /** Builds below it get the blocking "Обновите приложение" screen. */
    minVersionCode: z.number().int().positive(),
    /** The runtime version of the build: over-the-air updates for it go to its folder. */
    runtimeVersion: runtimeVersionSchema,
    /** What changed, one item per line of the dialog. */
    changes: z.array(z.string().trim().min(1)),
    file: apkFileSchema,
    commit: z.string(),
    publishedAt: z.iso.datetime(),
  })
  .refine((release) => release.minVersionCode <= release.versionCode, {
    path: ['minVersionCode'],
    message: 'must not exceed versionCode: every installed build would be locked out',
  });
export type AndroidRelease = z.infer<typeof androidReleaseSchema>;

/**
 * GET /v1/app/version (open): the current APK, or `android: null` before the first one is
 * published. The app compares its own versionCode with `versionCode` and `minVersionCode`.
 */
export const appVersionResponseSchema = z.object({
  android: z
    .object({
      versionCode: z.number().int().positive(),
      version: z.string(),
      minVersionCode: z.number().int().positive(),
      changes: z.array(z.string()),
      apkUrl: z.url(),
    })
    .nullable(),
});
export type AppVersionResponse = z.infer<typeof appVersionResponseSchema>;

/**
 * The `keyid` of the update signature: `updates.codeSigningMetadata.keyid` in app.json, the
 * `expo-signature` header of the server.
 */
export const updateSigningKeyId = 'main';

/** The URL path under which Caddy serves `assets/` and `apk/` of RELEASES_DIR. */
export const releasesUrlPath = '/releases';

/** Paths inside RELEASES_DIR, with forward slashes. */
export const androidReleasePath = 'android.json';
export const assetPath = (file: string) => `assets/${file}`;
export const apkPath = (file: string) => `apk/${file}`;
export const updatesFolder = (platform: UpdatePlatform, runtimeVersion: string) =>
  `updates/${platform}/${runtimeVersion}`;
export const currentUpdatePath = (platform: UpdatePlatform, runtimeVersion: string) =>
  `${updatesFolder(platform, runtimeVersion)}/current.json`;
