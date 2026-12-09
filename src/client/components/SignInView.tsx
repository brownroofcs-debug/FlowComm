import React, { useEffect, useState } from 'react';
import { ArrowLeft, KeyRound, Lock, Mail, Moon, ShieldCheck, Sun, UserCheck } from 'lucide-react';
import { isSafeMediaUrl, useAuth } from '../context/AuthContext.tsx';
import { BrandMark } from './BrandMark.tsx';

type AuthPanelMode = 'login' | '2fa' | 'claim_admin' | 'activate_invite' | 'reset_request' | 'reset_confirm';

export const SignInView: React.FC = () => {
  const {
    signInWithGoogle,
    loginWithPassword,
    verify2faLogin,
    claimSuperAdmin,
    activateInvite,
    requestPasswordReset,
    confirmPasswordReset,
    authError,
    loading,
    darkMode,
    toggleDarkMode,
    domainResolution,
  } = useAuth();

  const [mode, setMode] = useState<AuthPanelMode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [challengeToken, setChallengeToken] = useState('');
  const [tokenInput, setTokenInput] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const brandTitle = domainResolution.theme.productName || domainResolution.tenant?.brandTitle || 'Flow Comm';
  const logoUrl = isSafeMediaUrl(domainResolution.theme.logoUrl) ? domainResolution.theme.logoUrl : '';

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const inv = params.get('invite');
    const rst = params.get('reset');
    if (inv) {
      setTokenInput(inv);
      setMode('activate_invite');
    } else if (rst) {
      setTokenInput(rst);
      setMode('reset_confirm');
    }
  }, []);

  const pwChecks = [
    { label: '12+ characters', ok: password.length >= 12 },
    { label: 'Uppercase & lowercase', ok: /[A-Z]/.test(password) && /[a-z]/.test(password) },
    { label: 'Number & symbol', ok: /\d/.test(password) && /[^A-Za-z0-9]/.test(password) },
  ];

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setInfoMsg(null);
    setSubmitting(true);
    try {
      const res = await loginWithPassword(email, password);
      if (res.requires2fa && res.challengeToken) {
        setChallengeToken(res.challengeToken);
        setMode('2fa');
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Sign in failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handle2faSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setSubmitting(true);
    try {
      await verify2faLogin(challengeToken, totpCode);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Invalid 2FA code');
    } finally {
      setSubmitting(false);
    }
  };

  const handleClaimAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setSubmitting(true);
    try {
      await claimSuperAdmin(email || 'superadmin@flowcomm.in', password);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Unable to claim Super Admin');
    } finally {
      setSubmitting(false);
    }
  };

  const handleActivateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setSubmitting(true);
    try {
      const activatedEmail = await activateInvite(tokenInput, password);
      setEmail(activatedEmail);
      setPassword('');
      setInfoMsg(`Account activated for ${activatedEmail}. You can sign in now.`);
      setMode('login');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Activation failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setSubmitting(true);
    try {
      const msg = await requestPasswordReset(email);
      setInfoMsg(msg);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setSubmitting(true);
    try {
      await confirmPasswordReset(tokenInput, password);
      setPassword('');
      setInfoMsg('Password updated. Sign in with your new credentials.');
      setMode('login');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Reset failed');
    } finally {
      setSubmitting(false);
    }
  };

  const displayErr = localError || authError;

  return (
    <div className="min-h-screen flex flex-col justify-between bg-[var(--bg-canvas)] text-[var(--text-primary)] px-6 py-8">
      <div className="mx-auto flex w-full max-w-5xl items-center justify-between">
        <div className="flex items-center gap-3">
          {logoUrl ? (
            <div className="flex items-center gap-2.5">
              <img src={logoUrl} alt={brandTitle} className="h-8 w-8 rounded-md object-contain" />
              <span className="text-base font-semibold tracking-tight text-[var(--text-primary)]">{brandTitle}</span>
            </div>
          ) : (
            <BrandMark title={brandTitle} />
          )}
        </div>
        <button
          type="button"
          onClick={toggleDarkMode}
          className="inline-flex items-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors whitespace-nowrap shrink-0"
        >
          {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          <span>{darkMode ? 'Light mode' : 'Dark mode'}</span>
        </button>
      </div>

      <main className="mx-auto my-auto w-full max-w-md rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8">
        <div className="mb-5">
          <p className="text-xs font-medium text-[var(--text-secondary)]">
            {domainResolution.tenant
              ? `${domainResolution.tenant.name} · ${domainResolution.hostname}`
              : 'Enterprise Voice Automation Workspace'}
          </p>
          <h1 className="mt-1.5 text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
            {mode === '2fa'
              ? 'Two-Factor Verification'
              : mode === 'claim_admin'
                ? 'First-Run Admin Setup'
                : mode === 'activate_invite'
                  ? 'Activate Your Invitation'
                  : mode === 'reset_request' || mode === 'reset_confirm'
                    ? 'Reset Password'
                    : `Sign in to ${brandTitle}`}
          </h1>
          <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
            {mode === '2fa'
              ? `Enter the 6-digit code from your authenticator app for ${email}.`
              : mode === 'claim_admin'
                ? 'Set the initial Super Admin password to lock bootstrap access.'
                : 'Access campaigns, inbound routing, real-time transcripts, and role-governed analytics.'}
          </p>
        </div>

        {displayErr && (
          <div
            className="mb-4 rounded-md px-3.5 py-2.5 text-xs font-medium"
            style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' }}
          >
            {displayErr}
          </div>
        )}

        {infoMsg && (
          <div
            className="mb-4 rounded-md px-3.5 py-2.5 text-xs font-medium"
            style={{ backgroundColor: 'var(--status-success-bg)', color: 'var(--status-success-text)' }}
          >
            {infoMsg}
          </div>
        )}

        {mode === 'login' && (
          <div className="space-y-4">
            <form onSubmit={(e) => void handlePasswordLogin(e)} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Work Email</label>
                <div className="relative">
                  <Mail className="h-3.5 w-3.5 text-[var(--text-secondary)] absolute left-3 top-2.5" />
                  <input
                    required
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@company.in"
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] pl-9 pr-3 py-2 text-xs text-[var(--text-primary)]"
                  />
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">Password</label>
                  <button
                    type="button"
                    onClick={() => {
                      setLocalError(null);
                      setMode('reset_request');
                    }}
                    className="text-[11px] font-medium hover:underline"
                    style={{ color: 'var(--brand-primary)' }}
                  >
                    Forgot password?
                  </button>
                </div>
                <div className="relative">
                  <Lock className="h-3.5 w-3.5 text-[var(--text-secondary)] absolute left-3 top-2.5" />
                  <input
                    required
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Minimum 12 characters"
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] pl-9 pr-3 py-2 text-xs text-[var(--text-primary)]"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={submitting || loading}
                className="w-full rounded-md px-4 py-2.5 text-xs font-medium text-white transition-colors disabled:opacity-60"
                style={{ backgroundColor: 'var(--brand-primary)' }}
              >
                {submitting ? 'Verifying credentials...' : 'Sign in with Email'}
              </button>
            </form>

            <div className="relative flex items-center py-1">
              <div className="flex-grow border-t border-[var(--border-subtle)]" />
              <span className="mx-3 text-[11px] text-[var(--text-secondary)]">or</span>
              <div className="flex-grow border-t border-[var(--border-subtle)]" />
            </div>

            <button
              type="button"
              disabled={loading}
              onClick={() => void signInWithGoogle()}
              className="w-full flex items-center justify-center gap-2.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors disabled:opacity-60"
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="currentColor"
                  d="M21.35 11.1H12v2.9h5.35c-.45 2.45-2.55 4.2-5.35 4.2a6.2 6.2 0 1 1 0-12.4c1.6 0 3.05.6 4.15 1.6l2.15-2.15A9.2 9.2 0 0 0 12 2.8a9.2 9.2 0 1 0 0 18.4c5.3 0 8.85-3.7 8.85-8.95 0-.6-.05-1.1-.15-1.15Z"
                />
              </svg>
              <span>{loading ? 'Connecting workspace...' : 'Continue with Google'}</span>
            </button>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-[var(--text-secondary)]">
              <button
                type="button"
                onClick={() => {
                  setLocalError(null);
                  setMode('activate_invite');
                }}
                className="hover:underline"
              >
                Activate Invite Token
              </button>
              {domainResolution.needsFirstRunAdminClaim && (
                <button
                  type="button"
                  onClick={() => {
                    setEmail('superadmin@flowcomm.in');
                    setLocalError(null);
                    setMode('claim_admin');
                  }}
                  className="font-medium hover:underline"
                  style={{ color: 'var(--brand-accent)' }}
                >
                  First-Run Super Admin Setup
                </button>
              )}
            </div>
          </div>
        )}

        {mode === '2fa' && (
          <form onSubmit={(e) => void handle2faSubmit(e)} className="space-y-4">
            <div className="flex items-center gap-2 rounded-md bg-[var(--bg-subtle)] px-3 py-2.5 text-xs text-[var(--text-secondary)]">
              <KeyRound className="h-4 w-4 shrink-0" style={{ color: 'var(--brand-primary)' }} />
              <span>RFC 6238 Authenticator App Verification</span>
            </div>
            <input
              required
              maxLength={6}
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ''))}
              placeholder="000000"
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2.5 text-center font-mono text-lg tracking-widest text-[var(--text-primary)]"
            />
            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-md px-4 py-2.5 text-xs font-medium text-white disabled:opacity-60"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              {submitting ? 'Checking code...' : 'Verify & Enter Workspace'}
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setTotpCode('');
              }}
              className="inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Back to sign in</span>
            </button>
          </form>
        )}

        {(mode === 'claim_admin' || mode === 'activate_invite' || mode === 'reset_confirm') && (
          <form
            onSubmit={(e) =>
              void (mode === 'claim_admin'
                ? handleClaimAdmin(e)
                : mode === 'activate_invite'
                  ? handleActivateInvite(e)
                  : handleResetConfirm(e))
            }
            className="space-y-3"
          >
            {mode === 'claim_admin' ? (
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Super Admin Email</label>
                <input
                  required
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                />
              </div>
            ) : (
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  {mode === 'activate_invite' ? 'Invitation Token' : 'Reset Token'}
                </label>
                <input
                  required
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  placeholder="Paste one-time token"
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">New Strong Password</label>
              <input
                required
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="12+ chars, upper/lower, number, symbol"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              />
              <div className="mt-2 flex flex-wrap gap-2">
                {pwChecks.map((c) => (
                  <span
                    key={c.label}
                    className="rounded px-2 py-0.5 text-[10px] font-medium"
                    style={{
                      backgroundColor: c.ok ? 'var(--status-success-bg)' : 'var(--bg-subtle)',
                      color: c.ok ? 'var(--status-success-text)' : 'var(--text-secondary)',
                    }}
                  >
                    {c.label}
                  </span>
                ))}
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full inline-flex items-center justify-center gap-2 rounded-md px-4 py-2.5 text-xs font-medium text-white disabled:opacity-60"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              <UserCheck className="h-3.5 w-3.5" />
              <span>
                {submitting
                  ? 'Saving...'
                  : mode === 'claim_admin'
                    ? 'Claim Super Admin & Sign In'
                    : mode === 'activate_invite'
                      ? 'Set Password & Activate'
                      : 'Update Password'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setLocalError(null);
              }}
              className="inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Back to sign in</span>
            </button>
          </form>
        )}

        {mode === 'reset_request' && (
          <form onSubmit={(e) => void handleResetRequest(e)} className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Account Email</label>
              <input
                required
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@company.in"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              />
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-md px-4 py-2.5 text-xs font-medium text-white disabled:opacity-60"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              {submitting ? 'Submitting...' : 'Request Password Reset'}
            </button>
            <div className="flex items-center justify-between text-xs pt-1">
              <button
                type="button"
                onClick={() => setMode('login')}
                className="inline-flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Back</span>
              </button>
              <button
                type="button"
                onClick={() => setMode('reset_confirm')}
                className="hover:underline"
                style={{ color: 'var(--brand-primary)' }}
              >
                Already have a reset token?
              </button>
            </div>
          </form>
        )}

        <div className="mt-6 border-t border-[var(--border-subtle)] pt-4 flex items-start gap-2.5 text-xs text-[var(--text-secondary)]">
          <ShieldCheck className="h-4 w-4 shrink-0 mt-0.5" style={{ color: 'var(--brand-accent)' }} />
          <span>
            Protected by tenant domain isolation, 5-attempt lockout, idle &amp; absolute session expiry, TOTP 2FA, and audit logging.
          </span>
        </div>
      </main>

      <footer className="mx-auto w-full max-w-5xl flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
        <span>
          {brandTitle} · {domainResolution.tenant?.timezone || 'Asia/Kolkata'}
        </span>
        <span>Extensible Auth Ready (Email, Google, SAML/OIDC)</span>
      </footer>
    </div>
  );
};
