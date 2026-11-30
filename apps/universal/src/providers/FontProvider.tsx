import {
  Poppins_400Regular,
  Poppins_500Medium,
  Poppins_600SemiBold,
  Poppins_700Bold,
} from '@expo-google-fonts/poppins';
import {
  Tajawal_400Regular,
  Tajawal_500Medium,
  Tajawal_700Bold,
} from '@expo-google-fonts/tajawal';
import { type FontStatus, resolveFontStatus } from '@mamoor/ui';
import { useFonts } from 'expo-font';
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useState,
} from 'react';
import { Platform } from 'react-native';

const assets = {
  Poppins_400Regular,
  Poppins_500Medium,
  Poppins_600SemiBold,
  Poppins_700Bold,
  Tajawal_400Regular,
  Tajawal_500Medium,
  Tajawal_700Bold,
};

const FontContext = createContext<FontStatus>('loading');

export function FontProvider({ children }: { children: ReactNode }) {
  const [loaded, error] = useFonts(assets);
  const [webStatus, setWebStatus] = useState<FontStatus>('loading');

  useEffect(() => {
    if (Platform.OS !== 'web' || !loaded || error) return;
    let active = true;
    // On web, an injected font-face rule alone does not prove bytes loaded.
    Promise.all(
      Object.keys(assets).map(async (family) => {
        const sample = family.startsWith('Tajawal') ? 'معمور' : 'Mamoor';
        const faces = await document.fonts.load(
          '16px "' + family + '"',
          sample,
        );
        if (!faces.length || faces.some((face) => face.status !== 'loaded')) {
          throw new Error('Font not loaded: ' + family);
        }
      }),
    )
      .then(() => {
        if (active) setWebStatus('ready');
      })
      .catch(() => {
        if (active) setWebStatus('fallback');
      });
    return () => {
      active = false;
    };
  }, [loaded, error]);

  const status =
    Platform.OS === 'web' && !error
      ? webStatus
      : resolveFontStatus(loaded, error);
  return <FontContext.Provider value={status}>{children}</FontContext.Provider>;
}

export function useFontStatus(): FontStatus {
  return useContext(FontContext);
}
