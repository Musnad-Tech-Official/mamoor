import { defineConfig } from 'eslint/config';
import expoConfig from 'eslint-config-expo/flat';

export default defineConfig([
  {
    ignores: ['**/dist/**', '**/.expo/**', '**/node_modules/**', '.aces/**', '.github/**'],
  },
  expoConfig,
]);
