import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { FontProvider } from '../providers/FontProvider';
import { ThemeProvider, useTheme } from '../providers/ThemeProvider';

function ThemedStack() {
  const { colors, theme } = useTheme();
  return (
    <>
      <StatusBar style={theme === 'dark' ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.background },
        }}
      />
    </>
  );
}

export default function RootLayout() {
  return (
    <ThemeProvider>
      <FontProvider>
        <ThemedStack />
      </FontProvider>
    </ThemeProvider>
  );
}
