export type AssuranceLevel = 'aal1' | 'aal2';

export type MfaStatus = Readonly<{
  level: AssuranceLevel;
  nextLevel: AssuranceLevel;
  factorIds: readonly string[];
}>;

export type MfaEnrollment = Readonly<{
  factorId: string;
  secret: string;
}>;

/** Only presentation-safe results; no provider access or refresh token. */
export interface AuthScreenActions {
  requestRecovery(email: string): Promise<boolean>;
  activate(tokenHash: string, password: string): Promise<boolean>;
  resetPassword(tokenHash: string, password: string): Promise<boolean>;
  inspectMfa(): Promise<MfaStatus | null>;
  enrollMfa(): Promise<MfaEnrollment | null>;
  verifyMfa(factorId: string, code: string): Promise<boolean>;
}
