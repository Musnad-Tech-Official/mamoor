import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { FontProvider } from '../providers/FontProvider';

export default function RootLayout() {
  return (
    <FontProvider>
      <StatusBar style="auto" />
      <Stack screenOptions={{ headerShown: false }} />
    </FontProvider>
  );
}
