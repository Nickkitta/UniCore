// The runtime version of the app is its fingerprint (app.json, "policy": "fingerprint"): an
// over-the-air update reaches only the APKs with the same one. This file changes what the
// fingerprint hashes, so editing it needs a new APK, like any change of the native side.
//
// The list is the default `balanced` preset of @expo/fingerprint with one change: npm scripts
// are skipped entirely, not only the android/ios ones. They never reach the APK, and hashing
// them would cut every installed build off from updates after an edit of `lint` or `test`.
// A file of its own replaces the preset's list, so the preset's skips are repeated here.
/** @type {import('expo/fingerprint').Config} */
const config = {
  sourceSkips: [
    'ExpoConfigVersions',
    'ExpoConfigRuntimeVersionIfString',
    'EasJson',
    'Easignore',
    'AutolinkingConfigPaths',
    'PackageJsonScriptsAll',
  ],
};

module.exports = config;
