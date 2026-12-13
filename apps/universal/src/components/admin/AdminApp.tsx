import { Button, Select } from '@mamoor/ui/components';
import type { ThemePreference } from '@mamoor/ui';
import type { AdminTransport } from '../../lib/admin/contracts';
import type { AuthorizationContext } from '../../lib/auth/authorization';
import { useLocale } from '../../providers/LocaleProvider';
import { useTheme } from '../../providers/ThemeProvider';
import { AdminShell } from './AdminShell';
import { MosqueAdministration } from './mosques/MosqueAdministration';

const words = {
  ar: {
    platform: 'إدارة المنصة',
    mosque: 'إدارة المسجد',
    halaqa: 'إدارة الحلقات',
    switchContext: 'تغيير المسجد أو الدور',
    signOut: 'تسجيل الخروج',
    appearance: 'المظهر',
    language: 'اللغة',
    themes: ['حسب النظام', 'فاتح', 'داكن'],
  },
  en: {
    platform: 'Platform administration',
    mosque: 'Mosque administration',
    halaqa: 'Halaqa administration',
    switchContext: 'Change mosque or role',
    signOut: 'Sign out',
    appearance: 'Appearance',
    language: 'Language',
    themes: ['System', 'Light', 'Dark'],
  },
} as const;

const themeOptions = ['system', 'light', 'dark'] as const;

export function AdminApp({
  context,
  transport,
  onSwitch,
  onSignOut,
  onContextsChanged,
}: {
  context: AuthorizationContext;
  transport: AdminTransport;
  onSwitch: () => void;
  onSignOut: () => void;
  onContextsChanged: () => void;
}) {
  const { locale, setLocale } = useLocale();
  const { preference, setPreference } = useTheme();
  const text = words[locale];
  const title =
    context.role === 'super_admin'
      ? text.platform
      : context.role === 'mosque_admin'
        ? text.mosque
        : text.halaqa;
  return (
    <AdminShell
      title={title}
      actions={
        <>
          <Select
            label={text.language}
            placeholder={text.language}
            value={locale}
            onChange={(value) => setLocale(value === 'ar' ? 'ar' : 'en')}
            options={[
              { value: 'ar', label: 'العربية' },
              { value: 'en', label: 'English' },
            ]}
          />
          <Select
            label={text.appearance}
            placeholder={text.appearance}
            value={preference}
            onChange={(value) => setPreference(value as ThemePreference)}
            options={themeOptions.map((value, index) => ({
              value,
              label: text.themes[index] ?? value,
            }))}
          />
          <Button
            label={text.switchContext}
            variant="secondary"
            onPress={onSwitch}
          />
          <Button
            label={text.signOut}
            variant="secondary"
            onPress={onSignOut}
          />
        </>
      }
    >
      {(context.role === 'super_admin' || context.role === 'mosque_admin') && (
        <MosqueAdministration
          key={context.id}
          context={context}
          transport={transport}
          onContextsChanged={onContextsChanged}
        />
      )}
    </AdminShell>
  );
}
