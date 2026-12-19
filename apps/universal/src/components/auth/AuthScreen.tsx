import { APP_NAME, APP_NAME_AR } from '@mamoor/config';
import { control, fontFamily, radii, spacing, typeScale } from '@mamoor/ui';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  AppState,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type {
  createIdentityController,
  IdentityState,
} from '../../lib/auth/controller';
import { createIdentityLifecycle } from '../../lib/auth/lifecycle';
import type { AuthCallback } from '../../lib/auth/callback';
import type {
  AuthorizationContext,
  AuthorizationTransport,
} from '../../lib/auth/authorization';
import type { AdminTransport } from '../../lib/admin/contracts';
import { AuthorizationContexts } from './AuthorizationContexts';
import type {
  AuthScreenActions,
  MfaStatus,
  MfaEnrollment,
} from '../../lib/auth/actions';
import { useFontStatus } from '../../providers/FontProvider';
import { useLocale } from '../../providers/LocaleProvider';
import { useTheme } from '../../providers/ThemeProvider';

type Identity = ReturnType<typeof createIdentityController>;
type Lifecycle = ReturnType<typeof createIdentityLifecycle>;
type Mode = 'login' | 'activate' | 'forgot' | 'reset' | 'mfa' | 'contexts';

const copy = {
  ar: {
    language: 'English',
    login: 'تسجيل الدخول',
    activate: 'تفعيل الحساب',
    forgot: 'نسيت كلمة المرور؟',
    reset: 'إعادة تعيين كلمة المرور',
    mfa: 'التحقق متعدد العوامل',
    contexts: 'اختيار المسجد والدور',
    factors: 'التحقق من عوامل المصادقة',
    enroll: 'إعداد تطبيق المصادقة',
    factor: 'عامل المصادقة',
    setup: 'أدخل مفتاح الإعداد في تطبيق المصادقة ثم أدخل الرمز الناتج.',
    email: 'البريد الإلكتروني',
    password: 'كلمة المرور',
    newPassword: 'كلمة المرور الجديدة',
    token: 'رمز التفعيل أو الاستعادة',
    code: 'رمز التحقق',
    submit: 'متابعة',
    back: 'العودة إلى تسجيل الدخول',
    checking: 'جارٍ التحقق من الجلسة…',
    blocked: 'الوصول غير متاح حاليًا.',
    verified: 'تم التحقق من الهوية',
    noAccess: 'التحقق من الهوية لا يمنح صلاحية الوصول إلى بيانات المساجد.',
    logout: 'تسجيل الخروج',
    recheck: 'إعادة التحقق',
    generic: 'تعذر إتمام العملية. تحقق من البيانات وحاول مجددًا.',
    recovery: 'إذا كان الحساب مؤهلًا، فستصلك تعليمات الاستعادة.',
    updated: 'تم تحديث كلمة المرور. سجل الدخول من جديد.',
    mfaSuccess: 'تم التحقق. ما زال الوصول يتطلب الصلاحيات المعتمدة.',
    unavailable: 'هذه الخدمة غير مفعلة حاليًا.',
  },
  en: {
    language: 'العربية',
    login: 'Sign in',
    activate: 'Activate account',
    forgot: 'Forgot password?',
    reset: 'Reset password',
    mfa: 'Multi-factor verification',
    contexts: 'Choose mosque and role',
    factors: 'Check authentication factors',
    enroll: 'Set up authenticator',
    factor: 'Authenticator',
    setup:
      'Enter the setup key in your authenticator app, then enter the generated code.',
    email: 'Email address',
    password: 'Password',
    newPassword: 'New password',
    token: 'Activation or recovery token',
    code: 'Verification code',
    submit: 'Continue',
    back: 'Back to sign in',
    checking: 'Verifying session…',
    blocked: 'Access is currently unavailable.',
    verified: 'Identity verified',
    noAccess: 'Verified identity does not grant access to mosque data.',
    logout: 'Sign out',
    recheck: 'Recheck session',
    generic:
      'Could not complete the operation. Check your details and try again.',
    recovery: 'If the account is eligible, recovery instructions will be sent.',
    updated: 'Password updated. Sign in again.',
    mfaSuccess: 'Verified. Access still requires authorized permissions.',
    unavailable: 'This service is not enabled.',
  },
} as const;

type Message =
  'generic' | 'recovery' | 'updated' | 'mfaSuccess' | 'unavailable';

export function AuthScreen({
  identity,
  actions,
  initialCallback,
  authorization,
  renderAdmin,
}: {
  identity: Identity;
  actions?: AuthScreenActions;
  initialCallback?: AuthCallback | null;
  authorization?: AuthorizationTransport;
  renderAdmin?: (props: {
    context: AuthorizationContext;
    transport: AdminTransport;
    onSwitch: () => void;
    onSignOut: () => void;
    onContextsChanged: () => void;
  }) => ReactNode;
}) {
  const { colors } = useTheme();
  const fontStatus = useFontStatus();
  const { height } = useWindowDimensions();
  const compactNative = Platform.OS !== 'web' && height < 700;
  const { locale: language, setLocale: setLanguage } = useLocale();
  const [state, setState] = useState<IdentityState>({ kind: 'blocked' });
  const [adminContext, setAdminContext] = useState<AuthorizationContext | null>(
    null,
  );
  const [mode, setMode] = useState<Mode>(
    initialCallback?.purpose === 'invite'
      ? 'activate'
      : initialCallback?.purpose === 'recovery'
        ? 'reset'
        : 'login',
  );
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState(initialCallback?.tokenHash ?? '');
  const [code, setCode] = useState('');
  const [mfaStatus, setMfaStatus] = useState<MfaStatus | null>(null);
  const [enrollment, setEnrollment] = useState<MfaEnrollment | null>(null);
  const [factorId, setFactorId] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const life = useRef<Lifecycle | null>(null);
  const epoch = useRef(0);
  const working = useRef(false);
  const active = useRef(false);
  const mounted = useRef(false);
  const text = copy[language];
  const align = language === 'ar' ? 'right' : 'left';

  const invalidate = useCallback(() => {
    ++epoch.current;
    setBusy(working.current);
    setPassword('');
    setToken('');
    setCode('');
    setMfaStatus(null);
    setEnrollment(null);
    setFactorId('');
    setMessage(null);
    setAdminContext(null);
  }, []);

  const retire = useCallback(() => {
    mounted.current = false;
    active.current = false;
    ++epoch.current;
  }, []);

  useEffect(() => {
    mounted.current = true;
    const lifecycle = createIdentityLifecycle(identity, (next) => {
      setState(next);
      if (next.kind === 'signed-out')
        setMode((previous) =>
          previous === 'mfa' || previous === 'contexts' ? 'login' : previous,
        );
      if (next.kind === 'identity-verified') setToken('');
      if (next.kind === 'blocked') invalidate();
    });
    life.current = lifecycle;
    const changed = (next: string) => {
      if (next === 'active') {
        active.current = true;
        void lifecycle.foreground();
      } else {
        active.current = false;
        invalidate();
        setMode('login');
        lifecycle.background();
      }
    };
    changed(AppState.currentState ?? 'inactive');
    const listener = AppState.addEventListener('change', changed);
    return () => {
      listener.remove();
      retire();
      lifecycle.dispose();
      life.current = null;
    };
  }, [identity, invalidate, retire]);

  useEffect(() => {
    if (!adminContext || !authorization) return;
    let current = true;
    let checking = false;
    const timer = setInterval(() => {
      if (checking) return;
      checking = true;
      void authorization
        .validate(adminContext.id)
        .catch(() => false)
        .then((allowed) => {
          if (current && !allowed) setAdminContext(null);
        })
        .finally(() => {
          checking = false;
        });
    }, 30000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [adminContext, authorization]);

  function navigate(next: Mode) {
    invalidate();
    setMode(next);
  }

  async function loadMfa(enroll = false) {
    const lifecycle = life.current;
    if (
      !actions ||
      !lifecycle ||
      !active.current ||
      working.current ||
      state.kind !== 'identity-verified'
    )
      return;
    const ticket = ++epoch.current;
    working.current = true;
    setBusy(true);
    setMessage(null);
    let status: MfaStatus | null = null;
    let setup: MfaEnrollment | null = null;
    try {
      const ok = await lifecycle.runTask('identity-verified', async () => {
        if (enroll) {
          setup = await actions.enrollMfa();
          return setup !== null;
        }
        status = await actions.inspectMfa();
        return status !== null;
      });
      if (active.current && mounted.current && epoch.current === ticket) {
        if (!ok) setMessage('generic');
        else if (setup) {
          const result = setup as MfaEnrollment;
          setEnrollment(result);
          setFactorId(result.factorId);
        } else if (status) {
          const result = status as MfaStatus;
          setMfaStatus(result);
          setFactorId(result.factorIds[0] ?? '');
        }
      }
    } catch {
      if (active.current && mounted.current && epoch.current === ticket)
        setMessage('generic');
    } finally {
      working.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function submit() {
    if (!active.current || working.current) return;
    if (mode === 'mfa' && state.kind !== 'identity-verified') return;
    if (mode !== 'mfa' && state.kind !== 'signed-out') return;
    const lifecycle = life.current;
    if (!lifecycle) return;
    const currentMode = mode;
    const entered = { email, password, token, code, factorId };
    setPassword('');
    setToken('');
    setCode('');
    setMessage(null);
    const ticket = ++epoch.current;
    working.current = true;
    setBusy(true);
    let result: Message | null = null;
    let returnToLogin = false;
    try {
      if (currentMode === 'login') {
        if (!(await lifecycle.signIn(entered.email, entered.password)))
          result = 'generic';
      } else if (!actions) {
        result = 'unavailable';
      } else if (currentMode === 'forgot') {
        try {
          await lifecycle.runTask('signed-out', () =>
            actions.requestRecovery(entered.email),
          );
        } catch {
          // Keep the same public response for existing or unknown accounts.
        }
        result = 'recovery';
      } else if (currentMode === 'activate' || currentMode === 'reset') {
        const ok = await lifecycle.runTask('signed-out', () =>
          currentMode === 'activate'
            ? actions.activate(entered.token, entered.password)
            : actions.resetPassword(entered.token, entered.password),
        );
        result = ok ? 'updated' : 'generic';
        returnToLogin = ok;
      } else {
        const ok = await lifecycle.runTask('identity-verified', async () => {
          const verified = await actions.verifyMfa(
            entered.factorId,
            entered.code,
          );
          const restored = await identity.restore();
          return verified && restored;
        });
        result = ok ? 'mfaSuccess' : 'generic';
        if (
          ok &&
          active.current &&
          mounted.current &&
          epoch.current === ticket
        ) {
          setEnrollment(null);
          setMfaStatus(null);
          setFactorId('');
        }
      }
    } catch {
      result = currentMode === 'forgot' ? 'recovery' : 'generic';
    } finally {
      working.current = false;
      if (mounted.current) setBusy(false);
      if (active.current && mounted.current && epoch.current === ticket) {
        setMessage(result);
        if (returnToLogin) setMode('login');
      }
    }
  }

  function logout() {
    invalidate();
    setMode('login');
    void life.current?.signOut();
  }

  function action(
    testID: string,
    label: string,
    onPress: () => void,
    disabled = false,
  ) {
    return (
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onPress}
        style={[
          styles.button,
          { backgroundColor: colors.action, opacity: disabled ? 0.5 : 1 },
        ]}
      >
        <Text
          style={[
            styles.buttonText,
            {
              color: colors.onAction,
              fontFamily: fontFamily(language, 'body', fontStatus),
            },
          ]}
        >
          {label}
        </Text>
      </Pressable>
    );
  }

  function field(
    testID: string,
    label: string,
    value: string,
    onChangeText: (value: string) => void,
    secure = false,
    numeric = false,
  ) {
    return (
      <View style={styles.field}>
        <Text style={[styles.body, { color: colors.text, textAlign: align }]}>
          {label}
        </Text>
        <TextInput
          testID={testID}
          accessibilityLabel={label}
          value={value}
          onChangeText={onChangeText}
          editable={!busy}
          secureTextEntry={secure}
          keyboardType={numeric ? 'number-pad' : 'default'}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={numeric ? 6 : 1024}
          style={[
            styles.input,
            {
              color: colors.text,
              backgroundColor: colors.surface,
              borderColor: colors.border,
              textAlign: align,
              fontFamily: fontFamily(language, 'body', fontStatus),
            },
          ]}
        />
      </View>
    );
  }

  const verified = state.kind === 'identity-verified';
  const form = state.kind === 'signed-out' || (verified && mode === 'mfa');
  const selectingContext = verified && mode === 'contexts' && authorization;

  if (selectingContext && adminContext && authorization.admin && renderAdmin) {
    const selected = adminContext;
    const dispatch = authorization.admin;
    const clear = () =>
      setAdminContext((current) => (current === selected ? null : current));
    const recheck = async () => {
      if (!(await authorization.validate(selected.id).catch(() => false)))
        clear();
    };
    return renderAdmin({
      context: selected,
      onSwitch: clear,
      onSignOut: logout,
      onContextsChanged: () => void recheck(),
      transport: async (request) => {
        const result = await dispatch(request);
        if (
          result.kind === 'error' &&
          (result.code === 'unauthorized' ||
            (result.code === 'forbidden' &&
              !(await authorization.validate(selected.id).catch(() => false))))
        ) {
          clear();
        }
        return result;
      },
    });
  }

  const feedback = message && (
    <Text
      testID="auth-message"
      accessibilityLiveRegion="polite"
      style={[styles.body, { color: colors.text, textAlign: align }]}
    >
      {text[message]}
    </Text>
  );

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]}>
      <ScrollView
        style={styles.viewport}
        automaticallyAdjustKeyboardInsets
        keyboardDismissMode={Platform.OS === 'ios' ? 'on-drag' : 'none'}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.scroll,
          compactNative && styles.scrollCompact,
        ]}
      >
        <View
          style={[
            styles.panel,
            compactNative && styles.panelCompact,
            { backgroundColor: colors.surface },
          ]}
        >
          <Pressable
            testID="auth-language"
            accessibilityRole="button"
            onPress={() => setLanguage(language === 'ar' ? 'en' : 'ar')}
          >
            <Text style={[styles.language, { color: colors.action }]}>
              {text.language}
            </Text>
          </Pressable>
          <Text
            accessibilityRole="header"
            style={[
              styles.heading,
              {
                color: colors.text,
                fontFamily: fontFamily(language, 'heading', fontStatus),
              },
            ]}
          >
            {language === 'ar' ? APP_NAME_AR : APP_NAME}
          </Text>
          {state.kind === 'checking' && (
            <Text
              accessibilityLiveRegion="polite"
              style={{ color: colors.text }}
            >
              {text.checking}
            </Text>
          )}
          {state.kind === 'blocked' && (
            <>
              <Text
                testID="auth-blocked"
                accessibilityLiveRegion="polite"
                style={{ color: colors.text }}
              >
                {text.blocked}
              </Text>
              {action('auth-recheck', text.recheck, () => {
                if (active.current) void life.current?.foreground();
              })}
              {action('auth-logout', text.logout, logout)}
            </>
          )}
          {verified && mode !== 'mfa' && !selectingContext && (
            <>
              <Text
                testID="auth-verified"
                style={[styles.heading, { color: colors.text }]}
              >
                {text.verified}
              </Text>
              <Text
                testID="auth-no-access"
                style={[styles.body, { color: colors.secondaryText }]}
              >
                {text.noAccess}
              </Text>
              {action('auth-mfa', text.mfa, () => navigate('mfa'), !actions)}
              {action('auth-logout', text.logout, logout)}
              {authorization &&
                action('auth-contexts', text.contexts, () =>
                  navigate('contexts'),
                )}
            </>
          )}
          {selectingContext && (
            <>
              <AuthorizationContexts
                language={language}
                transport={authorization}
                onSelection={
                  authorization.admin && renderAdmin
                    ? setAdminContext
                    : undefined
                }
              />
              {action('auth-contexts-back', text.back, () => navigate('login'))}
            </>
          )}
          {form && (
            <>
              <Text
                testID="auth-heading"
                accessibilityRole="header"
                style={[styles.title, { color: colors.text, textAlign: align }]}
              >
                {text[mode]}
              </Text>
              {(mode === 'login' || mode === 'forgot') &&
                field('auth-email', text.email, email, setEmail)}
              {mode === 'login' &&
                field(
                  'auth-password',
                  text.password,
                  password,
                  setPassword,
                  true,
                )}
              {(mode === 'activate' || mode === 'reset') && (
                <>
                  {field('auth-token', text.token, token, setToken, true)}
                  {field(
                    'auth-new-password',
                    text.newPassword,
                    password,
                    setPassword,
                    true,
                  )}
                </>
              )}
              {mode === 'mfa' && (
                <>
                  {!mfaStatus &&
                    !enrollment &&
                    action(
                      'auth-factors',
                      text.factors,
                      () => void loadMfa(),
                      busy || !actions,
                    )}
                  {mfaStatus &&
                    !enrollment &&
                    mfaStatus.factorIds.map((id, index) => (
                      <View key={id}>
                        {action(
                          `auth-factor-${index + 1}`,
                          text.factor +
                            ' ' +
                            (index + 1) +
                            (factorId === id ? ' ✓' : ''),
                          () => setFactorId(id),
                          busy,
                        )}
                      </View>
                    ))}
                  {mfaStatus &&
                    !enrollment &&
                    mfaStatus.factorIds.length === 0 &&
                    mfaStatus.nextLevel === 'aal1' &&
                    action(
                      'auth-enroll',
                      text.enroll,
                      () => void loadMfa(true),
                      busy || !actions,
                    )}
                  {enrollment && (
                    <>
                      <Text
                        testID="auth-setup"
                        style={[
                          styles.body,
                          { color: colors.text, textAlign: align },
                        ]}
                      >
                        {text.setup}
                      </Text>
                      <Text
                        testID="auth-setup-key"
                        selectable
                        style={[
                          styles.body,
                          { color: colors.text, textAlign: 'center' },
                        ]}
                      >
                        {enrollment.secret}
                      </Text>
                    </>
                  )}
                  {factorId !== '' &&
                    field('auth-code', text.code, code, setCode, true, true)}
                </>
              )}
              {action(
                'auth-submit',
                mode === 'login' ? text.login : text.submit,
                () => void submit(),
                busy ||
                  (mode !== 'login' && !actions) ||
                  (mode === 'mfa' && !factorId),
              )}
              {mode === 'login' ? (
                <>
                  {feedback}
                  {action(
                    'auth-forgot',
                    text.forgot,
                    () => navigate('forgot'),
                    !actions,
                  )}
                  {action(
                    'auth-activate',
                    text.activate,
                    () => navigate('activate'),
                    !actions,
                  )}
                  {action(
                    'auth-reset',
                    text.reset,
                    () => navigate('reset'),
                    !actions,
                  )}
                </>
              ) : (
                action('auth-back', text.back, () => navigate('login'), busy)
              )}
            </>
          )}
          {!(form && mode === 'login') && feedback}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  viewport: { flex: 1, minHeight: 0 },
  scroll: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing[4],
  },
  scrollCompact: { justifyContent: 'flex-start', paddingVertical: spacing[0] },
  panel: {
    width: '100%',
    maxWidth: 480,
    borderRadius: radii[3],
    padding: spacing[4],
    gap: spacing[3],
  },
  panelCompact: { paddingVertical: spacing[0], gap: spacing[0] },
  language: {
    minHeight: control.touchTarget,
    textAlign: 'center',
    fontSize: typeScale.secondary,
  },
  heading: {
    fontSize: typeScale.heading1,
    textAlign: 'center',
  },
  title: { fontSize: typeScale.heading2 },
  body: { fontSize: typeScale.body },
  field: { gap: spacing[1] },
  input: {
    borderWidth: 1,
    borderRadius: radii[1],
    minHeight: control.height,
    padding: spacing[2],
    fontSize: typeScale.body,
  },
  button: {
    borderRadius: radii[1],
    minHeight: control.touchTarget,
    padding: spacing[2],
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonText: { fontSize: typeScale.body, textAlign: 'center' },
});
