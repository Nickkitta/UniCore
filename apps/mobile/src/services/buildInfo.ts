/** What the profile says about the running app; read by BuildInfo from expo-application and expo-updates. */
export type BuildFacts =
  /** An installed build (the APK): its own version and versionCode, and the code it runs. */
  | {
      kind: 'installed';
      version: string | null;
      versionCode: string | null;
      /** The over-the-air update it runs; null for the code built into the APK. */
      update: { id: string; createdAt: Date | null } | null;
      runtimeVersion: string | null;
    }
  /** Expo Go or a development build, and the web version: only the version of app.json. */
  | { kind: 'development' | 'web'; version: string | null };

const pad = (value: number) => String(value).padStart(2, '0');

/** dd.mm.yyyy in the phone's time zone; no Intl, so it reads the same everywhere. */
export function formatDate(date: Date) {
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()}`;
}

/**
 * The lines at the bottom of the profile: the version people can read, then the details a
 * bug report needs (the update and the runtime version, shortened: enough to tell them apart).
 */
export function describeBuild(facts: BuildFacts): { version: string; details: string | null } {
  if (facts.kind !== 'installed') {
    return {
      version: `UniCore ${facts.version ?? ''}`.trim(),
      details: facts.kind === 'web' ? 'веб-версия' : 'разработка',
    };
  }
  const update = facts.update
    ? `обновление ${facts.update.id.slice(0, 8)}${facts.update.createdAt ? ` от ${formatDate(facts.update.createdAt)}` : ''}`
    : 'без обновлений';
  const runtime = facts.runtimeVersion ? `среда ${facts.runtimeVersion.slice(0, 8)}` : null;
  return {
    version: `UniCore ${facts.version ?? '?'} (сборка ${facts.versionCode ?? '?'})`,
    details: [update, runtime].filter(Boolean).join(' · '),
  };
}
