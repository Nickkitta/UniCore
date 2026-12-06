import { type ReactNode, useEffect, useRef, useState } from 'react';
import { AppState, Linking, Modal, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Application from 'expo-application';
import * as Updates from 'expo-updates';
import { changelog } from '../data/changelog';
import {
  type AndroidAppRelease,
  type AppUpdateDecision,
  decideAppUpdate,
  fetchAppRelease,
  parseVersionCode,
} from '../services/appVersion';
import {
  type ChangelogEntry,
  latestEntryId,
  readLastSeenEntry,
  storeLastSeenEntry,
  unseenEntries,
} from '../services/changelog';
import { dataMode } from '../services/dataMode';
import { useTheme } from '../theme';
import { Button, Row, Txt } from './ui';

/**
 * Only the installed APK updates itself: expo-updates is disabled in Expo Go and development
 * builds, and the APK check has no meaning on web (where `isEnabled` is true all the same).
 */
const updatesActive = Updates.isEnabled && Platform.OS === 'android';
/** The APK check asks the server: not in the mock and supabase modes. */
const versionCheckActive = updatesActive && dataMode === 'api';
/** On return from the background; the cold start is checked by expo-updates itself. */
const foregroundCheckIntervalMs = 30 * 60 * 1000;
const installedVersionCode = parseVersionCode(Application.nativeBuildVersion);

/**
 * Updates of the app, mounted once next to CampusProvider: it works before sign-in and when
 * the snapshot doesn't load. One window at a time, the most important first: the blocking
 * "Обновите приложение", "Доступна версия …", «Что нового», the "update downloaded" banner.
 */
export function AppUpdates() {
  return updatesActive ? <ActiveAppUpdates /> : null;
}

function ActiveAppUpdates() {
  const { isUpdatePending } = Updates.useUpdates();
  const [decision, setDecision] = useState<AppUpdateDecision>({ kind: 'none' });
  /** "Позже" on the dialog of this versionCode, until the next launch. */
  const [laterFor, setLaterFor] = useState<number | null>(null);
  const [news, setNews] = useState<ChangelogEntry[]>([]);
  const [bannerHidden, setBannerHidden] = useState(false);
  const lastCheck = useRef(0);

  useEffect(() => {
    let alive = true;
    const checkVersion = () => {
      lastCheck.current = Date.now();
      if (!versionCheckActive) return;
      void fetchAppRelease().then((release) => {
        // Without an answer the last decision stays: no network is no reason to hide a dialog.
        if (alive && release) setDecision(decideAppUpdate(installedVersionCode, release));
      });
    };
    checkVersion();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active' || Date.now() - lastCheck.current < foregroundCheckIntervalMs) return;
      checkVersion();
      void downloadUpdate();
    });
    return () => {
      alive = false;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const lastSeen = await readLastSeenEntry().catch(() => null);
      if (!alive) return;
      if (lastSeen === null) await storeLastSeenEntry(latestEntryId(changelog)).catch(() => {});
      else setNews(unseenEntries(changelog, lastSeen));
    })();
    return () => {
      alive = false;
    };
  }, []);

  if (decision.kind === 'required') return <RequiredUpdate release={decision.release} />;
  if (decision.kind === 'available' && laterFor !== decision.release.versionCode) {
    const { release } = decision;
    return <AvailableUpdate release={release} onLater={() => setLaterFor(release.versionCode)} />;
  }
  if (news.length) {
    return (
      <WhatsNew
        entries={news}
        onClose={() => {
          setNews([]);
          void storeLastSeenEntry(latestEntryId(changelog)).catch(() => {});
        }}
      />
    );
  }
  if (isUpdatePending && !bannerHidden) {
    return <RestartBanner onLater={() => setBannerHidden(true)} />;
  }
  return null;
}

/** Downloads a newer update in the background; the banner appears once it is ready. */
async function downloadUpdate() {
  try {
    const result = await Updates.checkForUpdateAsync();
    if (result.isAvailable) await Updates.fetchUpdateAsync();
  } catch {
    // No network, or a check already running: the next launch checks again.
  }
}

function openApk(release: AndroidAppRelease) {
  // The browser downloads the APK and Android offers to install it over this one.
  void Linking.openURL(release.apkUrl).catch(() => {});
}

function Changes({ changes }: { changes: string[] }) {
  return (
    <View style={{ gap: 6 }}>
      {changes.map((change, index) => (
        <Txt key={index}>• {change}</Txt>
      ))}
    </View>
  );
}

/** The link as text too: if no browser opens, it can be copied. */
function ApkLink({ release }: { release: AndroidAppRelease }) {
  const { colors } = useTheme();
  return (
    <Txt variant="small" color={colors.muted} selectable>
      Если браузер не открылся: {release.apkUrl}
    </Txt>
  );
}

function RequiredUpdate({ release }: { release: AndroidAppRelease }) {
  const { colors } = useTheme();
  return (
    // Back does nothing: this build no longer works with the server.
    <Modal visible animationType="fade" onRequestClose={() => {}}>
      <SafeAreaView style={[styles.screen, { backgroundColor: colors.bg }]}>
        <ScrollView contentContainerStyle={{ gap: 16, padding: 20 }}>
          <Txt variant="title">Обновите приложение</Txt>
          <Txt>
            Эта версия больше не поддерживается. Установите версию {release.version} поверх текущей:
            вход и данные сохранятся.
          </Txt>
          {release.changes.length > 0 && <Changes changes={release.changes} />}
          <Button title="Скачать" icon="download-outline" onPress={() => openApk(release)} />
          <ApkLink release={release} />
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

function Dialog({ onRequestClose, children }: { onRequestClose: () => void; children: ReactNode }) {
  const { panel } = useTheme();
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onRequestClose}>
      <View style={styles.backdrop}>
        <View style={[panel, styles.dialog]}>
          <ScrollView contentContainerStyle={{ gap: 14 }}>{children}</ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function AvailableUpdate({
  release,
  onLater,
}: {
  release: AndroidAppRelease;
  onLater: () => void;
}) {
  return (
    <Dialog onRequestClose={onLater}>
      <Txt variant="heading">Доступна версия {release.version}</Txt>
      {release.changes.length > 0 && <Changes changes={release.changes} />}
      <Txt variant="small">Устанавливается поверх текущей: вход и данные сохранятся.</Txt>
      <Button title="Скачать" icon="download-outline" onPress={() => openApk(release)} />
      <Button title="Позже" secondary onPress={onLater} />
      <ApkLink release={release} />
    </Dialog>
  );
}

function WhatsNew({ entries, onClose }: { entries: ChangelogEntry[]; onClose: () => void }) {
  const { colors } = useTheme();
  return (
    <Dialog onRequestClose={onClose}>
      <Txt variant="heading">Что нового</Txt>
      {entries.map((entry) => (
        <View key={entry.id} style={{ gap: 6 }}>
          <Txt variant="small" color={colors.muted}>
            {new Date(entry.date).toLocaleDateString('ru-RU')}
          </Txt>
          <Changes changes={entry.changes} />
        </View>
      ))}
      <Button title="Понятно" onPress={onClose} />
    </Dialog>
  );
}

function RestartBanner({ onLater }: { onLater: () => void }) {
  const { colors, panel } = useTheme();
  const insets = useSafeAreaInsets();
  const [restarting, setRestarting] = useState(false);
  return (
    <View style={[panel, styles.banner, { top: insets.top + 8 }]}>
      <Txt variant="label">Обновление загружено</Txt>
      <Txt variant="small" color={colors.muted}>
        Включится при следующем запуске или сейчас, после перезапуска.
      </Txt>
      <Row>
        <View style={{ flex: 1 }}>
          <Button
            title="Перезапустить"
            compact
            loading={restarting}
            onPress={() => {
              setRestarting(true);
              Updates.reloadAsync().catch(() => setRestarting(false));
            }}
          />
        </View>
        <View style={{ flex: 1 }}>
          <Button title="Позже" secondary compact onPress={onLater} />
        </View>
      </Row>
    </View>
  );
}

/**
 * The build and the update it runs, for the profile: testers quote it in bug reports, and it
 * shows on the phone whether an update has arrived. Nothing outside the installed APK.
 */
export function BuildInfo() {
  const { colors } = useTheme();
  if (!updatesActive) return null;
  const build = `UniCore ${Application.nativeApplicationVersion ?? '?'} (${Application.nativeBuildVersion ?? '?'})`;
  const code =
    Updates.isEmbeddedLaunch || !Updates.updateId
      ? 'код из APK'
      : `обновление ${Updates.updateId.slice(0, 8)}${Updates.createdAt ? ` от ${Updates.createdAt.toLocaleDateString('ru-RU')}` : ''}`;
  const runtime = Updates.runtimeVersion ? ` · среда ${Updates.runtimeVersion.slice(0, 8)}` : '';
  return (
    <Txt variant="small" color={colors.muted} selectable>
      {`${build} · ${code}${runtime}`}
    </Txt>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  backdrop: {
    flex: 1,
    justifyContent: 'center',
    padding: 20,
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
  },
  dialog: { maxHeight: '85%' },
  banner: { position: 'absolute', left: 16, right: 16, zIndex: 100, elevation: 8 },
});
