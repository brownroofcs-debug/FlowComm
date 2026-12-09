import React, { useState } from 'react';
import {
  BarChart3,
  Bot,
  LayoutDashboard,
  LogOut,
  Megaphone,
  Moon,
  PhoneCall,
  PhoneIncoming,
  ShieldAlert,
  Sun,
  Users,
} from 'lucide-react';
import { AuthProvider, isSafeMediaUrl, useAuth } from './client/context/AuthContext.tsx';
import { BrandMark } from './client/components/BrandMark.tsx';
import { SignInView } from './client/components/SignInView.tsx';
import { UnknownDomainView } from './client/components/UnknownDomainView.tsx';
import { OverviewView } from './client/features/OverviewView.tsx';
import { CampaignsView } from './client/features/CampaignsView.tsx';
import { LeadsView } from './client/features/LeadsView.tsx';
import { AgentsView } from './client/features/AgentsView.tsx';
import { InboundFollowupsView } from './client/features/InboundFollowupsView.tsx';
import { CallsDispositionsView } from './client/features/CallsDispositionsView.tsx';
import { ReportsBillingView } from './client/features/ReportsBillingView.tsx';
import { TeamSecurityView } from './client/features/TeamSecurityView.tsx';
import { AdminConsoleView } from './client/features/AdminConsoleView.tsx';

type NavKey =
  | 'overview'
  | 'campaigns'
  | 'leads'
  | 'agents'
  | 'inbound'
  | 'calls'
  | 'reports'
  | 'team'
  | 'admin';

const NAV_ITEMS: Array<{ key: NavKey; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { key: 'overview', label: 'Overview', icon: LayoutDashboard },
  { key: 'campaigns', label: 'Campaigns', icon: Megaphone },
  { key: 'leads', label: 'Leads & DND', icon: Users },
  { key: 'agents', label: 'Agents & Test Call', icon: Bot },
  { key: 'inbound', label: 'Inbound & Follow-Ups', icon: PhoneIncoming },
  { key: 'calls', label: 'Calls & Dispositions', icon: PhoneCall },
  { key: 'reports', label: 'Reports & Billing', icon: BarChart3 },
  { key: 'team', label: 'Team & Security', icon: ShieldAlert },
];

const WorkspaceShell: React.FC = () => {
  const {
    profile,
    loading,
    domainResolution,
    darkMode,
    toggleDarkMode,
    logout,
    apiFetch,
    refreshProfile,
  } = useAuth();
  const [activeTab, setActiveTab] = useState<NavKey>('overview');

  if (domainResolution.loading || loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg-canvas)] text-xs text-[var(--text-secondary)]">
        Resolving workspace domain and security context...
      </div>
    );
  }

  if (!domainResolution.resolved) {
    return <UnknownDomainView />;
  }

  if (!profile) {
    return <SignInView />;
  }

  const isPlatformOwner =
    profile.user.systemRole === 'SUPER_ADMIN' || profile.user.systemRole === 'PLATFORM_ADMIN';

  const activeLabel =
    activeTab === 'admin'
      ? 'Platform Admin'
      : NAV_ITEMS.find((n) => n.key === activeTab)?.label || 'Overview';

  const exitImpersonation = async () => {
    await apiFetch('/api/admin/impersonate/end', { method: 'POST' });
    await refreshProfile();
  };

  const brandTitle = profile.theme?.productName || profile.tenant.brandTitle || 'Flow Comm';
  const safeLogoUrl = isSafeMediaUrl(profile.theme?.logoUrl || '') ? profile.theme?.logoUrl : '';

  return (
    <div className="min-h-screen flex bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Sidebar 240px */}
      <aside className="hidden md:flex w-[240px] shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <div className="px-4 py-3.5 border-b border-[var(--border-subtle)]">
          {safeLogoUrl ? (
            <div className="flex items-center gap-2.5">
              <img src={safeLogoUrl} alt={brandTitle} className="h-7 w-7 rounded object-contain" />
              <span className="truncate text-sm font-semibold text-[var(--text-primary)]">{brandTitle}</span>
            </div>
          ) : (
            <BrandMark title={brandTitle} />
          )}
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setActiveTab(item.key)}
                className="w-full flex items-center gap-2.5 rounded-md px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap"
                style={{
                  backgroundColor: active ? 'var(--bg-subtle)' : 'transparent',
                  color: active ? 'var(--brand-primary)' : 'var(--text-secondary)',
                }}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}

          {isPlatformOwner && (
            <div className="pt-4 mt-4 border-t border-[var(--border-subtle)]">
              <button
                type="button"
                onClick={() => setActiveTab('admin')}
                className="w-full flex items-center gap-2.5 rounded-md px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap"
                style={{
                  backgroundColor: activeTab === 'admin' ? 'var(--bg-subtle)' : 'transparent',
                  color: activeTab === 'admin' ? 'var(--brand-primary)' : 'var(--text-secondary)',
                }}
              >
                <ShieldAlert className="h-4 w-4 shrink-0" />
                <span className="truncate">Platform Admin</span>
              </button>
            </div>
          )}
        </nav>

        <div className="border-t border-[var(--border-subtle)] p-4 space-y-2">
          <div className="truncate text-xs font-medium text-[var(--text-primary)]">{profile.user.name}</div>
          <div className="truncate text-[11px] text-[var(--text-secondary)]">
            {profile.user.systemRole.replace('_', ' ')} · {profile.tenant.name}
          </div>
          <button
            type="button"
            onClick={() => void logout()}
            className="mt-1 inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {profile.impersonation.active && (
          <div
            className="flex flex-wrap items-center justify-between gap-2 px-6 py-2 text-xs font-medium"
            style={{ backgroundColor: 'var(--status-warning-bg)', color: 'var(--status-warning-text)' }}
          >
            <span>
              Audited Impersonation Active: Viewing {profile.tenant.name} ({profile.impersonation.reason})
            </span>
            <button
              type="button"
              onClick={() => void exitImpersonation()}
              className="underline font-semibold whitespace-nowrap"
            >
              Exit Impersonation
            </button>
          </div>
        )}

        {/* Top Bar Contract */}
        <header className="flex items-center justify-between gap-6 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-3">
          <div className="flex items-center gap-2 text-xs min-w-0">
            <span className="font-semibold text-[var(--text-primary)] whitespace-nowrap">
              {brandTitle}
            </span>
            <span className="text-[var(--text-secondary)]">|</span>
            <span className="truncate text-[var(--text-secondary)]">{activeLabel}</span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={toggleDarkMode}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap"
              aria-label="Toggle color theme"
            >
              {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">{darkMode ? 'Light' : 'Dark'}</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('agents')}
              className="rounded-md px-3.5 py-1.5 text-xs font-medium text-white whitespace-nowrap"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              Test Voice Agent
            </button>
          </div>
        </header>

        {/* Mobile Nav Strip */}
        <div className="flex md:hidden overflow-x-auto border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2 gap-3">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setActiveTab(item.key)}
              className="text-xs font-medium whitespace-nowrap shrink-0"
              style={{
                color: activeTab === item.key ? 'var(--brand-primary)' : 'var(--text-secondary)',
              }}
            >
              {item.label}
            </button>
          ))}
          {isPlatformOwner && (
            <button
              type="button"
              onClick={() => setActiveTab('admin')}
              className="text-xs font-medium whitespace-nowrap shrink-0"
              style={{
                color: activeTab === 'admin' ? 'var(--brand-primary)' : 'var(--text-secondary)',
              }}
            >
              Platform Admin
            </button>
          )}
        </div>

        <main className="flex-1 p-6 mx-auto w-full max-w-[1360px]">
          {activeTab === 'overview' && <OverviewView onNavigate={(t) => setActiveTab(t as NavKey)} />}
          {activeTab === 'campaigns' && <CampaignsView />}
          {activeTab === 'leads' && <LeadsView />}
          {activeTab === 'agents' && <AgentsView />}
          {activeTab === 'inbound' && <InboundFollowupsView />}
          {activeTab === 'calls' && <CallsDispositionsView />}
          {activeTab === 'reports' && <ReportsBillingView />}
          {activeTab === 'team' && <TeamSecurityView />}
          {activeTab === 'admin' && isPlatformOwner && <AdminConsoleView />}
        </main>
      </div>
    </div>
  );
};

export default function App() {
  return (
    <AuthProvider>
      <WorkspaceShell />
    </AuthProvider>
  );
}
