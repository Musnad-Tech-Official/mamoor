import { APP_NAME, APP_NAME_AR } from '@mamoor/config';
import { fontFamily, spacing, typeScale } from '@mamoor/ui';
import { lazy, Suspense, useEffect, useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFontStatus } from '../providers/FontProvider';
import { useTheme } from '../providers/ThemeProvider';
import { AuthScreen } from '../components/auth/AuthScreen';
import { AdminApp } from '../components/admin/AdminApp';
import { getAppSession } from '../lib/auth/app-session';

const DevelopmentGallery =
  __DEV__ && process.env.EXPO_PUBLIC_MAMOOR_COMPONENT_GALLERY === '1'
    ? lazy(async () => ({
        default: (await import('../components/dev/ComponentGallery'))
          .ComponentGallery,
      }))
    : null;

export default function EntryScreen() {
  if (DevelopmentGallery)
    return (
      <Suspense fallback={<FoundationScreen />}>
        <DevelopmentGallery />
      </Suspense>
    );
  return <ApplicationEntry />;
}

function ApplicationEntry() {
  const [session, setSession] =
    useState<ReturnType<typeof getAppSession>>(null);
  useEffect(() => {
    setSession(getAppSession());
  }, []);
  return session ? (
    <AuthScreen {...session} renderAdmin={(props) => <AdminApp {...props} />} />
  ) : (
    <FoundationScreen />
  );
}

function FoundationScreen() {
  const { colors } = useTheme();
  const status = useFontStatus();
  return (
    <SafeAreaView
      testID="foundation"
      style={[styles.container, { backgroundColor: colors.background }]}
    >
      <Text
        testID="foundation-ar"
        accessibilityRole="header"
        style={[
          styles.title,
          {
            color: colors.text,
            fontFamily: fontFamily('ar', 'heading', status),
          },
        ]}
      >
        {APP_NAME_AR}
      </Text>
      <Text
        testID="foundation-en"
        style={[
          styles.subtitle,
          {
            color: colors.text,
            fontFamily: fontFamily('en', 'subheading', status),
          },
        ]}
      >
        {APP_NAME}
      </Text>
      <Text
        testID="foundation-description"
        style={[
          styles.body,
          {
            color: colors.secondaryText,
            fontFamily: fontFamily('en', 'body', status),
          },
        ]}
      >
        Application foundation
      </Text>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    flex: 1,
    gap: spacing[1],
    justifyContent: 'center',
    padding: spacing[4],
  },
  title: {
    fontSize: typeScale.heading1,
    textAlign: 'center',
  },
  subtitle: {
    fontSize: typeScale.heading3,
    textAlign: 'center',
  },
  body: {
    fontSize: typeScale.body,
    textAlign: 'center',
  },
});
