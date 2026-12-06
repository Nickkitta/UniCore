import { Platform, View } from 'react-native';
import Constants from 'expo-constants';
import * as Application from 'expo-application';
import * as Updates from 'expo-updates';
import { type BuildFacts, describeBuild } from '../services/buildInfo';
import { useTheme } from '../theme';
import { Txt } from './ui';

function currentBuild(): BuildFacts {
  // app.json's version: expo-application would report Expo Go's own in development.
  const configVersion = Constants.expoConfig?.version ?? null;
  if (Platform.OS === 'web') return { kind: 'web', version: configVersion };
  // Updates are enabled only in an installed build, never in Expo Go or a development build.
  if (!Updates.isEnabled) return { kind: 'development', version: configVersion };
  return {
    kind: 'installed',
    version: Application.nativeApplicationVersion,
    versionCode: Application.nativeBuildVersion,
    update:
      Updates.isEmbeddedLaunch || !Updates.updateId
        ? null
        : { id: Updates.updateId, createdAt: Updates.createdAt },
    runtimeVersion: Updates.runtimeVersion,
  };
}

/**
 * The version at the bottom of the profile. Testers quote it in bug reports (a long press
 * selects it for copying), and it shows on the phone whether an update has arrived.
 */
export function BuildInfo() {
  const { colors } = useTheme();
  const { version, details } = describeBuild(currentBuild());
  return (
    <View style={{ alignItems: 'center', gap: 2, paddingTop: 8 }}>
      <Txt variant="small" color={colors.muted} selectable>
        {version}
      </Txt>
      {!!details && (
        <Txt variant="small" color={colors.muted} selectable style={{ textAlign: 'center' }}>
          {details}
        </Txt>
      )}
    </View>
  );
}
