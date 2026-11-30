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
import { createContext, type ReactNode, useContext } from 'react';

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
  return (
    <FontContext.Provider value={resolveFontStatus(loaded, error)}>
      {children}
    </FontContext.Provider>
  );
}

export function useFontStatus(): FontStatus {
  return useContext(FontContext);
}
