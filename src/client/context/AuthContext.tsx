import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, User as FirebaseUser } from 'firebase/auth';
import { auth, googleAuthProvider } from '../../lib/firebase.ts';
import type { PlatformPermission, TenantPermission } from '../../shared/permissions.ts';

export class ApiError extends Error {
  status: number;
  code?: string;
  data?: Record<string, unknown>;

  constructor(status: number, message: string, data?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = typeof data?.code === 'string' ? data.code : undefined;
    this.data = data;
  }
}

export interface TenantThemeConfig {
  productName: string;
  logoUrl: string;
  faviconUrl: string;
  primaryColor: string;
  accentColor: string;
  darkPrimaryColor: string;
  darkAccentColor: string;
  defaultMode: 'light' | 'dark' | string;
}

export interface AuthProviderInfo {
  code: string;
  displayName: string;
  enabled: boolean;
  mode: 'active' | 'extensible_stub';
}

export interface DomainResolution {
  loading: boolean;
  resolved: boolean;
  isDefaultPlatform: boolean;
  hostname: string;
  tenant: {
    id: number;
    slug: string;
    name: string;
    brandTitle: string;
    timezone: string;
  } | null;
  theme: TenantThemeConfig;
  needsFirstRunAdminClaim: boolean;
  authProviders: AuthProviderInfo[];
}

export interface SessionUser {
  id: number;
  email: string;
  name: string;
  systemRole: string;
  presetRole: string;
  totpEnabled: boolean;
  sessionVersion: number;
  authProvider: string;
}

export interface SessionTenant {
  id: number;
  slug: string;
  name: string;
  brandTitle: string;
  accentColor: string;
  timezone: string;
  maskPhoneByDefault: boolean;
  retentionDays: number;
  showUsageToTenant: boolean;
  ratePerMinuteInr?: string;
  billingPulseSec?: number;
  gstPercent: string;
}

export interface SessionProfile {
  user: SessionUser;
  tenant: SessionTenant;
  theme: TenantThemeConfig | null;
  sessionId: number | null;
  authProviders?: AuthProviderInfo[];
  permissions: Record<TenantPermission, boolean>;
  platformPermissions: Record<PlatformPermission, boolean>;
  impersonation: {
    active: boolean;
    sessionId?: number;
    actorUserId?: number;
    reason?: string;
  };
}

interface LoginResult {
  requires2fa: boolean;
  challengeToken?: string;
  email?: string;
}

interface AuthContextValue {
  firebaseUser: FirebaseUser | null;
  profile: SessionProfile | null;
  loading: boolean;
  authError: string | null;
  darkMode: boolean;
  toggleDarkMode: () => void;
  domainResolution: DomainResolution;
  refreshDomainResolution: (overrideHost?: string | null) => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  loginWithPassword: (email: string, password: string) => Promise<LoginResult>;
  verify2faLogin: (challengeToken: string, code: string) => Promise<void>;
  claimSuperAdmin: (email: string, password: string) => Promise<void>;
  activateInvite: (token: string, password: string) => Promise<string>;
  requestPasswordReset: (email: string) => Promise<string>;
  confirmPasswordReset: (token: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  getAuthToken: () => Promise<string>;
  apiFetch: <T = unknown>(url: string, init?: RequestInit) => Promise<T>;
  activeTenantOverrideId: number | null;
  setActiveTenantOverrideId: (id: number | null) => void;
}

const DEFAULT_THEME: TenantThemeConfig = {
  productName: 'Flow Comm',
  logoUrl: '',
  faviconUrl: '',
  primaryColor: '#3730A3',
  accentColor: '#0D9488',
  darkPrimaryColor: '#6366F1',
  darkAccentColor: '#14B8A6',
  defaultMode: 'light',
};

const AuthContext = createContext<AuthContextValue | null>(null);

function darkenHex(hex: string, factor = 0.85): string {
  const clean = hex.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return '#312E81';
  const r = Math.max(0, Math.floor(parseInt(clean.slice(0, 2), 16) * factor));
  const g = Math.max(0, Math.floor(parseInt(clean.slice(2, 4), 16) * factor));
  const b = Math.max(0, Math.floor(parseInt(clean.slice(4, 6), 16) * factor));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

export function isSafeMediaUrl(raw: string): boolean {
  if (!raw) return false;
  const trimmed = raw.trim();
  if (trimmed.startsWith('data:image/')) return true;
  try {
    const u = new URL(trimmed);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [profile, setProfile] = useState<SessionProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [darkMode, setDarkMode] = useState(false);
  const [activeTenantOverrideId, setActiveTenantOverrideId] = useState<number | null>(null);

  const [domainResolution, setDomainResolution] = useState<DomainResolution>({
    loading: true,
    resolved: true,
    isDefaultPlatform: true,
    hostname: typeof window !== 'undefined' ? window.location.hostname : 'localhost',
    tenant: null,
    theme: DEFAULT_THEME,
    needsFirstRunAdminClaim: false,
    authProviders: [],
  });

  // Hold auth tokens strictly in memory (never localStorage or sessionStorage)
  const localTokenRef = useRef<string | null>(null);
  const tokenRef = useRef<string | null>(null);

  const refreshDomainResolution = useCallback(async (overrideHost?: string | null) => {
    try {
      const params = new URLSearchParams(window.location.search);
      const hostToResolve = overrideHost !== undefined ? overrideHost : params.get('domain');
      const url = hostToResolve
        ? `/api/tenant/resolve?host=${encodeURIComponent(hostToResolve)}`
        : '/api/tenant/resolve';

      const res = await fetch(url);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.resolved === false) {
        setDomainResolution({
          loading: false,
          resolved: false,
          isDefaultPlatform: false,
          hostname: data.hostname || hostToResolve || window.location.hostname,
          tenant: null,
          theme: DEFAULT_THEME,
          needsFirstRunAdminClaim: false,
          authProviders: [],
        });
        return;
      }

      setDomainResolution({
        loading: false,
        resolved: true,
        isDefaultPlatform: Boolean(data.isDefaultPlatform),
        hostname: data.hostname || window.location.hostname,
        tenant: data.tenant || null,
        theme: data.theme || DEFAULT_THEME,
        needsFirstRunAdminClaim: Boolean(data.needsFirstRunAdminClaim),
        authProviders: data.authProviders || [],
      });

      if (data.theme?.defaultMode === 'dark') {
        setDarkMode(true);
      }
    } catch {
      setDomainResolution((prev) => ({ ...prev, loading: false }));
    }
  }, []);

  useEffect(() => {
    void refreshDomainResolution();
  }, [refreshDomainResolution]);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [darkMode]);

  // Inject tenant-scoped white-label tokens onto :root & sync favicon + title
  useEffect(() => {
    const root = document.documentElement;
    const activeTheme = profile?.theme || domainResolution.theme || DEFAULT_THEME;
    const primary = darkMode
      ? activeTheme.darkPrimaryColor || '#6366F1'
      : activeTheme.primaryColor || profile?.tenant?.accentColor || '#3730A3';
    const accent = darkMode
      ? activeTheme.darkAccentColor || '#14B8A6'
      : activeTheme.accentColor || '#0D9488';

    root.style.setProperty('--brand-primary', primary);
    root.style.setProperty('--brand-primary-hover', darkenHex(primary));
    root.style.setProperty('--brand-accent', accent);

    const titleBrand =
      profile?.tenant?.brandTitle ||
      activeTheme.productName ||
      domainResolution.tenant?.brandTitle ||
      'Flow Comm';
    if (!domainResolution.resolved) {
      document.title = 'Workspace Unavailable';
    } else if (profile) {
      document.title = `${titleBrand} — Voice Operations`;
    } else {
      document.title = `${titleBrand} — Sign In`;
    }

    if (isSafeMediaUrl(activeTheme.faviconUrl)) {
      let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
      if (!link) {
        link = document.createElement('link');
        link.rel = 'icon';
        document.head.appendChild(link);
      }
      link.href = activeTheme.faviconUrl;
    }
  }, [
    profile,
    domainResolution.theme,
    domainResolution.tenant,
    domainResolution.resolved,
    darkMode,
  ]);

  const getAuthToken = useCallback(async (userObj?: FirebaseUser | null): Promise<string> => {
    if (localTokenRef.current) {
      tokenRef.current = localTokenRef.current;
      return localTokenRef.current;
    }
    const u = userObj ?? auth.currentUser;
    if (!u) throw new Error('Not signed in');
    const tok = await u.getIdToken();
    tokenRef.current = tok;
    return tok;
  }, []);

  const loadProfile = useCallback(
    async (explicitToken?: string, u?: FirebaseUser | null) => {
      try {
        const tok = explicitToken || (await getAuthToken(u));
        const headers: Record<string, string> = { Authorization: `Bearer ${tok}` };
        if (activeTenantOverrideId) {
          headers['X-Active-Tenant-Id'] = String(activeTenantOverrideId);
        }
        const res = await fetch('/api/auth/me', { headers });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          if (res.status === 401 && localTokenRef.current) {
            localTokenRef.current = null;
            tokenRef.current = null;
            setProfile(null);
          }
          throw new Error(body.error || 'Failed to load workspace profile');
        }
        const data = (await res.json()) as SessionProfile;
        setProfile(data);
        setAuthError(null);
      } catch (err) {
        setAuthError(err instanceof Error ? err.message : 'Unable to authenticate');
      } finally {
        setLoading(false);
      }
    },
    [getAuthToken, activeTenantOverrideId]
  );

  const apiFetch = useCallback(
    async <T = unknown,>(url: string, init: RequestInit = {}): Promise<T> => {
      const tok = await getAuthToken();
      const headers = new Headers(init.headers || {});
      headers.set('Authorization', `Bearer ${tok}`);
      if (!(init.body instanceof FormData) && !headers.has('Content-Type') && init.body) {
        headers.set('Content-Type', 'application/json');
      }
      if (activeTenantOverrideId) {
        headers.set('X-Active-Tenant-Id', String(activeTenantOverrideId));
      }
      const res = await fetch(url, { ...init, headers });
      const rawText = await res.text();
      if (!res.ok) {
        if (res.status === 401 && localTokenRef.current) {
          localTokenRef.current = null;
          tokenRef.current = null;
          setProfile(null);
        }
        let parsedError: string | undefined;
        let errJson: Record<string, unknown> | undefined;
        try {
          errJson = JSON.parse(rawText) as Record<string, unknown>;
          if (typeof errJson.error === 'string') parsedError = errJson.error;
          else if (typeof errJson.message === 'string') parsedError = errJson.message;
        } catch {
          // Non-JSON response (e.g. proxy/network timeout HTML)
        }
        throw new ApiError(res.status, parsedError || `Service request failed (HTTP ${res.status}). Please retry.`, errJson);
      }
      if (!rawText) return {} as T;
      return JSON.parse(rawText) as T;
    },
    [getAuthToken, activeTenantOverrideId]
  );

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setFirebaseUser(u);
      if (localTokenRef.current) {
        void loadProfile(localTokenRef.current);
      } else if (u) {
        void loadProfile(undefined, u);
      } else {
        tokenRef.current = null;
        setProfile(null);
        setLoading(false);
      }
    });
    return () => unsub();
  }, [loadProfile]);

  const signInWithGoogle = async () => {
    setAuthError(null);
    setLoading(true);
    try {
      localTokenRef.current = null;
      await signInWithPopup(auth, googleAuthProvider);
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/unauthorized-domain') {
        setAuthError(
          `Google Sign-In requires adding "${window.location.hostname}" to Firebase Authorized Domains, or use Email & Password / First-Run Super Admin Setup below.`
        );
      } else if (code === 'auth/popup-blocked') {
        setAuthError('Sign-in popup was blocked by your browser. Please allow popups or sign in with Email & Password.');
      } else if (code === 'auth/internal-error') {
        setAuthError(
          `Google Sign-In could not initialize on "${window.location.hostname}". Ensure popups/third-party scripts are allowed and "${window.location.hostname}" is listed in Firebase Authorized Domains, or sign in using Email & Password / First-Run Super Admin Setup below.`
        );
      } else {
        setAuthError(err instanceof Error ? err.message : 'Sign in cancelled');
      }
      setLoading(false);
    }
  };

  const loginWithPassword = async (email: string, password: string): Promise<LoginResult> => {
    setAuthError(null);
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        password,
        ...(domainResolution.tenant?.id ? { tenantId: domainResolution.tenant.id } : {}),
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(body.error || 'Unable to sign in');
    }
    if (body.requires2fa) {
      return { requires2fa: true, challengeToken: body.challengeToken, email: body.email };
    }
    localTokenRef.current = body.sessionToken;
    tokenRef.current = body.sessionToken;
    await loadProfile(body.sessionToken);
    return { requires2fa: false };
  };

  const verify2faLogin = async (challengeToken: string, code: string) => {
    setAuthError(null);
    const res = await fetch('/api/auth/login/2fa', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challengeToken, code }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(body.error || 'Invalid authenticator code');
    }
    localTokenRef.current = body.sessionToken;
    tokenRef.current = body.sessionToken;
    await loadProfile(body.sessionToken);
  };

  const claimSuperAdmin = async (email: string, password: string) => {
    setAuthError(null);
    const res = await fetch('/api/auth/claim-super-admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(body.error || 'Failed to claim Super Admin password');
    }
    localTokenRef.current = body.sessionToken;
    tokenRef.current = body.sessionToken;
    await refreshDomainResolution();
    await loadProfile(body.sessionToken);
  };

  const activateInvite = async (token: string, password: string): Promise<string> => {
    const res = await fetch('/api/auth/activate-invite', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, password }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(body.error || 'Failed to activate invitation');
    }
    return body.email as string;
  };

  const requestPasswordReset = async (email: string): Promise<string> => {
    const res = await fetch('/api/auth/password-reset/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(body.error || 'Failed to submit reset request');
    }
    return body.message as string;
  };

  const confirmPasswordReset = async (token: string, password: string) => {
    const res = await fetch('/api/auth/password-reset/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, password }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(body.error || 'Failed to reset password');
    }
  };

  const logout = async () => {
    if (localTokenRef.current) {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${localTokenRef.current}` },
      }).catch(() => {});
      localTokenRef.current = null;
    }
    tokenRef.current = null;
    if (auth.currentUser) {
      await signOut(auth);
    }
    setProfile(null);
  };

  const refreshProfile = async () => {
    if (localTokenRef.current) {
      await loadProfile(localTokenRef.current);
    } else if (auth.currentUser) {
      await loadProfile(undefined, auth.currentUser);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        profile,
        loading,
        authError,
        darkMode,
        toggleDarkMode: () => setDarkMode((d) => !d),
        domainResolution,
        refreshDomainResolution,
        signInWithGoogle,
        loginWithPassword,
        verify2faLogin,
        claimSuperAdmin,
        activateInvite,
        requestPasswordReset,
        confirmPasswordReset,
        logout,
        refreshProfile,
        getAuthToken,
        apiFetch,
        activeTenantOverrideId,
        setActiveTenantOverrideId,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
