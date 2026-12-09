import { adminAuth } from '../../lib/firebase-admin.ts';
import { verifyPassword } from '../lib/crypto.ts';

export type AuthProviderCode = 'local' | 'firebase_google' | 'saml' | 'oidc';

export interface AuthProviderDescriptor {
  code: AuthProviderCode;
  displayName: string;
  enabled: boolean;
  mode: 'active' | 'extensible_stub';
}

export interface AuthProviderAdapter {
  code: AuthProviderCode;
  displayName: string;
  enabled: boolean;
  mode: 'active' | 'extensible_stub';
  verifyCredentials(input: Record<string, string>): Promise<{
    ok: boolean;
    subject?: string;
    email?: string;
    name?: string;
    reason?: string;
  }>;
}

export const LocalPasswordProvider: AuthProviderAdapter = {
  code: 'local',
  displayName: 'Email & Password',
  enabled: true,
  mode: 'active',
  async verifyCredentials(input) {
    const { password, storedHash } = input;
    if (!password || !storedHash) {
      return { ok: false, reason: 'Invalid email or password.' };
    }
    const valid = verifyPassword(password, storedHash);
    return valid ? { ok: true } : { ok: false, reason: 'Invalid email or password.' };
  },
};

export const FirebaseGoogleProvider: AuthProviderAdapter = {
  code: 'firebase_google',
  displayName: 'Google Workspace / SSO',
  enabled: true,
  mode: 'active',
  async verifyCredentials(input) {
    const idToken = input.idToken;
    if (!idToken) return { ok: false, reason: 'Missing identity token.' };
    try {
      const decoded = await adminAuth.verifyIdToken(idToken);
      return {
        ok: true,
        subject: decoded.uid,
        email: decoded.email?.toLowerCase(),
        name: decoded.name,
      };
    } catch {
      return { ok: false, reason: 'Unable to verify identity token.' };
    }
  },
};

export const SamlProviderStub: AuthProviderAdapter = {
  code: 'saml',
  displayName: 'Enterprise SAML 2.0',
  enabled: false,
  mode: 'extensible_stub',
  async verifyCredentials() {
    return {
      ok: false,
      reason: 'SAML 2.0 assertion endpoint is ready for enterprise IdP metadata configuration.',
    };
  },
};

export const OidcProviderStub: AuthProviderAdapter = {
  code: 'oidc',
  displayName: 'Enterprise OIDC / Okta / Azure AD',
  enabled: false,
  mode: 'extensible_stub',
  async verifyCredentials() {
    return {
      ok: false,
      reason: 'OIDC callback handler is ready for tenant IdP client credentials.',
    };
  },
};

const PROVIDERS: AuthProviderAdapter[] = [
  LocalPasswordProvider,
  FirebaseGoogleProvider,
  SamlProviderStub,
  OidcProviderStub,
];

export function listAuthProviders(): AuthProviderDescriptor[] {
  return PROVIDERS.map((p) => ({
    code: p.code,
    displayName: p.displayName,
    enabled: p.enabled,
    mode: p.mode,
  }));
}
