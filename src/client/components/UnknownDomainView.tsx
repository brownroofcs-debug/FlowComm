import React from 'react';
import { Globe, Moon, ShieldAlert, Sun } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';

export const UnknownDomainView: React.FC = () => {
  const { domainResolution, darkMode, toggleDarkMode, refreshDomainResolution } = useAuth();
  const hasQueryOverride =
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('domain');

  const returnToDefault = () => {
    const url = new URL(window.location.href);
    url.searchParams.delete('domain');
    window.history.replaceState({}, '', url.toString());
    void refreshDomainResolution(null);
  };

  return (
    <div className="min-h-screen flex flex-col justify-between bg-[var(--bg-canvas)] text-[var(--text-primary)] px-6 py-8">
      <div className="mx-auto flex w-full max-w-5xl items-center justify-between">
        <div className="flex items-center gap-2.5 text-sm font-semibold text-[var(--text-primary)]">
          <Globe className="h-4 w-4 text-[var(--text-secondary)]" />
          <span>Workspace Portal</span>
        </div>
        <button
          type="button"
          onClick={toggleDarkMode}
          className="inline-flex items-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        >
          {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          <span>{darkMode ? 'Light mode' : 'Dark mode'}</span>
        </button>
      </div>

      <main className="mx-auto my-auto w-full max-w-md rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8 text-center space-y-4">
        <div
          className="mx-auto flex h-11 w-11 items-center justify-center rounded-full"
          style={{ backgroundColor: 'var(--status-neutral-bg)', color: 'var(--status-neutral-text)' }}
        >
          <ShieldAlert className="h-5 w-5" />
        </div>
        <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
          Workspace Unavailable
        </h1>
        <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
          The address <span className="font-mono text-xs text-[var(--text-primary)]">{domainResolution.hostname}</span> is not linked to an active workspace or is temporarily unavailable.
        </p>
        <p className="text-xs text-[var(--text-secondary)]">
          Verify the custom domain spelling or contact your organization administrator for access.
        </p>

        {hasQueryOverride && (
          <button
            type="button"
            onClick={returnToDefault}
            className="mt-2 inline-flex items-center justify-center rounded-md px-4 py-2 text-xs font-medium text-white"
            style={{ backgroundColor: 'var(--brand-primary)' }}
          >
            Return to Default Platform Domain
          </button>
        )}
      </main>

      <footer className="mx-auto w-full max-w-5xl text-center text-xs text-[var(--text-secondary)]">
        Multi-Tenant Access Boundary · Security-Verified Domain Resolution
      </footer>
    </div>
  );
};
