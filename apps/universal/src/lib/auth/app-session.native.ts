import {
  getNativeAuthActions,
  getNativeAuthorization,
  getNativeIdentityController,
} from './native-session.native';

export function getAppSession() {
  const identity = getNativeIdentityController();
  const authorization = getNativeAuthorization();
  if (!identity || !authorization) return null;
  const origin = process.env.EXPO_PUBLIC_MAMOOR_CALLBACK_ORIGIN;
  return {
    identity,
    authorization,
    actions: origin ? (getNativeAuthActions(origin) ?? undefined) : undefined,
  };
}
