import { control, radii, spacing } from '@mamoor/ui';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type {
  AuthorizationContext,
  AuthorizationTransport,
} from '../../lib/auth/authorization';
import { useTheme } from '../../providers/ThemeProvider';

const copy = {
  ar: {
    heading: 'المسجد والدور',
    loading: 'جارٍ التحقق من الصلاحيات',
    empty: 'لا توجد أدوار متاحة',
    denied: 'تعذر التحقق من صلاحية الوصول',
    close: 'تغيير المسجد أو الدور',
    mosque: 'المسجد',
    halaqa: 'الحلقة',
    platform: 'المنصة',
    roles: {
      super_admin: 'مدير المنصة',
      mosque_admin: 'مدير المسجد',
      supervisor: 'مشرف',
      teacher: 'معلم',
    },
  },
  en: {
    heading: 'Mosque and role',
    loading: 'Checking access',
    empty: 'No roles available',
    denied: 'Access could not be verified',
    close: 'Change mosque or role',
    mosque: 'Mosque',
    halaqa: 'Halaqa',
    platform: 'Platform',
    roles: {
      super_admin: 'Super administrator',
      mosque_admin: 'Mosque administrator',
      supervisor: 'Supervisor',
      teacher: 'Teacher',
    },
  },
} as const;

export function AuthorizationContexts({
  language,
  transport,
  onSelection,
}: {
  language: 'ar' | 'en';
  transport: AuthorizationTransport;
  onSelection?: (context: AuthorizationContext) => void;
}) {
  const { colors } = useTheme();
  const text = copy[language];
  const [requested, setRequested] = useState<AuthorizationContext | null>(null);
  const [selected, setSelected] = useState<AuthorizationContext | null>(null);
  const [contexts, setContexts] = useState<AuthorizationContext[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'denied'>('loading');

  useEffect(() => {
    let current = true;
    async function resolve() {
      try {
        if (requested) {
          const allowed = await transport.validate(requested.id);
          if (!current) return;
          setSelected(allowed ? requested : null);
          setState(allowed ? 'ready' : 'denied');
          if (allowed) onSelection?.(requested);
        } else {
          const options = await transport.contexts();
          if (!current) return;
          setContexts(options ?? []);
          setState(options === null ? 'denied' : 'ready');
        }
      } catch {
        if (current) setState('denied');
      }
    }
    void resolve();
    return () => {
      current = false;
    };
  }, [transport, requested, onSelection]);

  function select(context: AuthorizationContext | null) {
    setState('loading');
    setSelected(null);
    setRequested(context);
  }

  function description(context: AuthorizationContext) {
    const scope = context.mosqueId
      ? [
          text.mosque + ' ' + context.mosqueId,
          context.halaqaId && text.halaqa + ' ' + context.halaqaId,
        ]
          .filter(Boolean)
          .join(' · ')
      : text.platform;
    return text.roles[context.role] + ' · ' + scope;
  }

  function button(id: string, label: string, onPress: () => void) {
    return (
      <Pressable
        key={id}
        testID={id}
        accessibilityRole="button"
        onPress={onPress}
        style={[styles.button, { borderColor: colors.action }]}
      >
        <Text
          style={{
            color: colors.text,
            textAlign: language === 'ar' ? 'right' : 'left',
          }}
        >
          {label}
        </Text>
      </Pressable>
    );
  }

  return (
    <View style={styles.panel} testID="authorization-contexts">
      <Text accessibilityRole="header" style={{ color: colors.text }}>
        {text.heading}
      </Text>
      {state === 'loading' && (
        <Text accessibilityLiveRegion="polite" style={{ color: colors.text }}>
          {text.loading}
        </Text>
      )}
      {state === 'denied' && (
        <Text
          testID="authorization-denied"
          accessibilityLiveRegion="polite"
          style={{ color: colors.text }}
        >
          {text.denied}
        </Text>
      )}
      {state === 'ready' && !requested && !contexts.length && (
        <Text testID="authorization-empty" style={{ color: colors.text }}>
          {text.empty}
        </Text>
      )}
      {state === 'ready' &&
        !requested &&
        contexts.map((context) =>
          button(
            'authorization-select-' + context.id,
            description(context),
            () => select(context),
          ),
        )}
      {state === 'ready' && selected && (
        <Text
          testID="authorization-protected-context"
          style={{ color: colors.text }}
        >
          {description(selected)}
        </Text>
      )}
      {requested &&
        state !== 'loading' &&
        button('authorization-switch', text.close, () => select(null))}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { gap: spacing[2] },
  button: {
    minHeight: control.touchTarget,
    borderRadius: radii[1],
    borderWidth: 1,
    padding: spacing[2],
    justifyContent: 'center',
  },
});
