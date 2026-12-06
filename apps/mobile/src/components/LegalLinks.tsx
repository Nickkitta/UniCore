import { Linking, Pressable, View } from 'react-native';
import type { LegalDocument } from '@unicore/shared';
import { legalDocumentUrl } from '../services/legal';
import { useTheme } from '../theme';
import { Icon, Txt } from './ui';

function open(document: LegalDocument) {
  const url = legalDocumentUrl(document);
  if (url) void Linking.openURL(url).catch(() => {});
}

function DocumentLink({ document, children }: { document: LegalDocument; children: string }) {
  const { colors } = useTheme();
  return (
    <Txt role="link" color={colors.accent} onPress={() => open(document)}>
      {children}
    </Txt>
  );
}

/**
 * The consent to the processing of personal data at sign-up (152-FZ): unchecked by default,
 * and the form doesn't go without it. Only the box toggles; the words in it open the texts.
 */
export function ConsentCheckbox({
  checked,
  onChange,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
      {/* aria-* rather than accessibilityState: react-native-web maps only these to the DOM */}
      <Pressable
        role="checkbox"
        aria-label="Согласие на обработку персональных данных"
        aria-checked={checked}
        aria-disabled={disabled}
        disabled={disabled}
        hitSlop={8}
        onPress={() => onChange(!checked)}
      >
        <Icon
          name={checked ? 'checkbox' : 'square-outline'}
          color={checked ? colors.accent : colors.muted}
          size={24}
        />
      </Pressable>
      <Txt style={{ flex: 1 }}>
        Даю{' '}
        <DocumentLink document="consent">согласие на обработку персональных данных</DocumentLink> и
        знакомлюсь с <DocumentLink document="privacy">политикой их обработки</DocumentLink>
      </Txt>
    </View>
  );
}

/** The documents at the bottom of the profile. */
export function LegalLinks() {
  return (
    <View style={{ alignItems: 'center', gap: 6, paddingTop: 8 }}>
      <Txt variant="small">
        <DocumentLink document="privacy">Политика обработки персональных данных</DocumentLink>
      </Txt>
      <Txt variant="small">
        <DocumentLink document="consent">Согласие на обработку персональных данных</DocumentLink>
      </Txt>
    </View>
  );
}
