import { spacing } from '@mamoor/ui';
import { Button, UiText, useUi, webDirection } from '@mamoor/ui/components';
import type { ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

export function AdminShell({
  title,
  scope,
  navigation,
  navigationLabel,
  actions,
  children,
}: {
  title: string;
  scope?: string;
  navigation?: ReactNode;
  navigationLabel?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { colors, direction, locale } = useUi();
  const { width } = useWindowDimensions();
  const compact = width >= 768;
  const sidebar = width >= 1024;
  const nav = navigation ? (
    <View
      accessibilityLabel={navigationLabel}
      role="navigation"
      style={[
        styles.navigation,
        sidebar ? styles.sidebar : styles.navigationBar,
        { backgroundColor: colors.surface, borderColor: colors.border },
        compact && !sidebar && styles.topNavigation,
        !compact && styles.bottomNavigation,
      ]}
    >
      {navigation}
    </View>
  ) : null;

  const shell = (
    <SafeAreaView
      {...webDirection(direction)}
      style={[
        styles.safeArea,
        { direction, backgroundColor: colors.background },
      ]}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={[styles.shell, sidebar && styles.wideShell]}
      >
        {compact ? nav : null}
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          keyboardDismissMode={Platform.OS === 'ios' ? 'on-drag' : 'none'}
          keyboardShouldPersistTaps="handled"
        >
          <View role="main" style={styles.body}>
            <View style={styles.heading}>
              {scope ? <UiText tone="secondaryText">{scope}</UiText> : null}
              <UiText kind="heading1" accessibilityRole="header">
                {title}
              </UiText>
              {actions ? <View style={styles.actions}>{actions}</View> : null}
            </View>
            {children}
          </View>
        </ScrollView>
        {!compact ? nav : null}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );

  if (Platform.OS !== 'web') return shell;
  return (
    <div
      lang={locale}
      dir={direction}
      style={{ display: 'flex', flex: 1, minHeight: 0, minWidth: 0 }}
    >
      {shell}
    </div>
  );
}

export function AdminSection({
  title,
  actions,
  children,
}: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <View role="region" accessibilityLabel={title} style={styles.section}>
      <View style={styles.heading}>
        <UiText kind="heading2" accessibilityRole="header">
          {title}
        </UiText>
        {actions ? <View style={styles.actions}>{actions}</View> : null}
      </View>
      {children}
    </View>
  );
}

export function AdminNavButton({
  label,
  current,
  onPress,
}: {
  label: string;
  current: boolean;
  onPress: () => void;
}) {
  return (
    <Button
      label={label}
      variant={current ? 'primary' : 'secondary'}
      currentPage={current}
      accessibilityState={{ selected: current }}
      onPress={onPress}
    />
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  shell: { flex: 1 },
  wideShell: { flexDirection: 'row' },
  navigation: { flexShrink: 0, gap: spacing[1], padding: spacing[2] },
  navigationBar: {
    alignItems: 'center',
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  sidebar: { borderEndWidth: 1, width: 224 },
  topNavigation: { borderBottomWidth: 1 },
  bottomNavigation: { borderTopWidth: 1 },
  scroll: { flex: 1, minWidth: 0 },
  scrollContent: { alignItems: 'center', padding: spacing[3] },
  body: { gap: spacing[4], maxWidth: 1120, width: '100%' },
  heading: { gap: spacing[1] },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing[1] },
  section: { gap: spacing[2] },
});
