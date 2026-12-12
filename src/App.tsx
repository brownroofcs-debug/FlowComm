import React, { useState } from 'react';
import {
  BarChart3,
  Bot,
  ChevronRight,
  LayoutDashboard,
  LogOut,
  Megaphone,
  Moon,
  PanelLeft,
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
import { PublicVoiceTestView } from './client/features/PublicVoiceTestView.tsx';

function getShareTokenFromLocation(): string | null {
  if (typeof window === 'undefined') return null;
  const match = window.location.pathname.match(/^\/test\/([^/?#]+)\/?$/);
  return match ? decodeURIComponent(match[1]) : null;
}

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

interface NavGroupItem {
  key: NavKey;
  label: string;
  section: string;
  icon: React.ComponentType<{ className?: string }>;
}

const PRIMARY_NAV_ITEMS: NavGroupItem[] = [
  { key: 'overview', label: 'Overview', section: 'Workspace', icon: LayoutDashboard },
  { key: 'calls', label: 'Call Records', section: 'Workspace', icon: PhoneCall },
  { key: 'reports', label: 'Reports & Billing', section: 'Workspace', icon: BarChart3 },
];

const NAV_GROUPS: Array<{ section: string; items: NavGroupItem[] }> = [
  {
    section: 'Build',
    items: [
      { key: 'agents', label: 'Voice Agents', section: 'Build', icon: Bot },
    ],
  },
  {
    section: 'Deploy',
    items: [
      { key: 'campaigns', label: 'Campaigns', section: 'Deploy', icon: Megaphone },
      { key: 'leads', label: 'Leads & DND', section: 'Deploy', icon: Users },
      { key: 'inbound', label: 'Inbound Flows', section: 'Deploy', icon: PhoneIncoming },
    ],
  },
  {
    section: 'Configure',
    items: [
      { key: 'team', label: 'Team & Security', section: 'Configure', icon: ShieldAlert },
    ],
  },
];

const FLAT_NAV_ITEMS = [...PRIMARY_NAV_ITEMS, ...NAV_GROUPS.flatMap((g) => g.items)];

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
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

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

  const currentNav = FLAT_NAV_ITEMS.find((n) => n.key === activeTab);
  const activeSection = activeTab === 'admin' ? 'Platform' : currentNav?.section || 'Workspace';
  const activeLabel = activeTab === 'admin' ? 'Platform Admin' : currentNav?.label || 'Overview';

  const exitImpersonation = async () => {
    await apiFetch('/api/admin/impersonate/end', { method: 'POST' });
    await refreshProfile();
  };

  const brandTitle = profile.theme?.productName || profile.tenant.brandTitle || 'Flow Comm';
  const safeLogoUrl = isSafeMediaUrl(profile.theme?.logoUrl || '') ? profile.theme?.logoUrl : '';

  return (
    <div className="min-h-screen flex bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Sidebar */}
      <aside
        className={`hidden md:flex shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] transition-[width] duration-200 ${
          sidebarCollapsed ? 'w-[68px]' : 'w-[236px]'
        }`}
      >
        <div className={`px-4 py-3.5 border-b border-[var(--border-subtle)] ${sidebarCollapsed ? 'flex justify-center px-2' : ''}`}>
          {safeLogoUrl ? (
            <div className="flex items-center gap-2.5 min-w-0">
              <img src={safeLogoUrl} alt={brandTitle} className="h-7 w-7 rounded object-contain shrink-0" />
              {!sidebarCollapsed && (
                <span className="truncate text-sm font-semibold text-[var(--text-primary)]">{brandTitle}</span>
              )}
            </div>
          ) : (
            <BrandMark title={sidebarCollapsed ? '' : brandTitle} />
          )}
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
          <div className="space-y-1">
            {PRIMARY_NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  title={sidebarCollapsed ? item.label : undefined}
                  onClick={() => setActiveTab(item.key)}
                  className={`w-full flex items-center gap-2.5 rounded-lg border py-2 text-[13px] transition-all whitespace-nowrap ${
                    sidebarCollapsed ? 'justify-center px-2' : 'px-3'
                  } ${
                    active
                      ? 'font-semibold shadow-xs'
                      : 'font-medium border-transparent hover:bg-[var(--bg-subtle)]/70 hover:text-[var(--text-primary)]'
                  }`}
                  style={
                    active
                      ? {
                          background:
                            'linear-gradient(90deg, color-mix(in srgb, var(--brand-primary) 15%, var(--bg-surface)) 0%, color-mix(in srgb, var(--brand-primary) 7%, var(--bg-surface)) 100%)',
                          borderColor: 'color-mix(in srgb, var(--brand-primary) 26%, transparent)',
                          color: 'var(--brand-primary)',
                        }
                      : { color: 'var(--text-secondary)' }
                  }
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
                </button>
              );
            })}
          </div>

          {NAV_GROUPS.map((group) => (
            <div key={group.section} className="space-y-1">
              {!sidebarCollapsed && (
                <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--text-secondary)]/80">
                  {group.section}
                </div>
              )}
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    title={sidebarCollapsed ? item.label : undefined}
                    onClick={() => setActiveTab(item.key)}
                    className={`w-full flex items-center gap-2.5 rounded-lg border py-2 text-[13px] transition-all whitespace-nowrap ${
                      sidebarCollapsed ? 'justify-center px-2' : 'px-3'
                    } ${
                      active
                        ? 'font-semibold shadow-xs'
                        : 'font-medium border-transparent hover:bg-[var(--bg-subtle)]/70 hover:text-[var(--text-primary)]'
                    }`}
                    style={
                      active
                        ? {
                            background:
                              'linear-gradient(90deg, color-mix(in srgb, var(--brand-primary) 15%, var(--bg-surface)) 0%, color-mix(in srgb, var(--brand-primary) 7%, var(--bg-surface)) 100%)',
                            borderColor: 'color-mix(in srgb, var(--brand-primary) 26%, transparent)',
                            color: 'var(--brand-primary)',
                          }
                        : { color: 'var(--text-secondary)' }
                    }
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
                  </button>
                );
              })}
            </div>
          ))}

          {isPlatformOwner && (
            <div className="pt-3 border-t border-[var(--border-subtle)] space-y-1">
              {!sidebarCollapsed && (
                <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--text-secondary)]/80">
                  Platform
                </div>
              )}
              <button
                type="button"
                title={sidebarCollapsed ? 'Platform Admin' : undefined}
                onClick={() => setActiveTab('admin')}
                className={`w-full flex items-center gap-2.5 rounded-lg border py-2 text-[13px] transition-all whitespace-nowrap ${
                  sidebarCollapsed ? 'justify-center px-2' : 'px-3'
                } ${
                  activeTab === 'admin'
                    ? 'font-semibold shadow-xs'
                    : 'font-medium border-transparent hover:bg-[var(--bg-subtle)]/70 hover:text-[var(--text-primary)]'
                }`}
                style={
                  activeTab === 'admin'
                    ? {
                        background:
                          'linear-gradient(90deg, color-mix(in srgb, var(--brand-primary) 15%, var(--bg-surface)) 0%, color-mix(in srgb, var(--brand-primary) 7%, var(--bg-surface)) 100%)',
                        borderColor: 'color-mix(in srgb, var(--brand-primary) 26%, transparent)',
                        color: 'var(--brand-primary)',
                      }
                    : { color: 'var(--text-secondary)' }
                }
              >
                <ShieldAlert className="h-4 w-4 shrink-0" />
                {!sidebarCollapsed && <span className="truncate">Platform Admin</span>}
              </button>
            </div>
          )}
        </nav>

        <div className="border-t border-[var(--border-subtle)] p-3.5 space-y-2">
          {!sidebarCollapsed ? (
            <>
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
            </>
          ) : (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={() => void logout()}
                title="Sign out"
                className="p-1.5 rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          )}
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
          <div className="flex items-center gap-3 text-xs min-w-0">
            <button
              type="button"
              onClick={() => setSidebarCollapsed((c) => !c)}
              aria-label="Toggle sidebar navigation"
              className="hidden md:inline-flex items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <PanelLeft className="h-3.5 w-3.5" />
            </button>
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-[var(--text-secondary)] whitespace-nowrap">{activeSection}</span>
              <ChevronRight className="h-3.5 w-3.5 text-[var(--text-secondary)] shrink-0" />
              <span className="truncate font-semibold text-[var(--text-primary)]">{activeLabel}</span>
            </div>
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
          {FLAT_NAV_ITEMS.map((item) => (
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

        <main className="flex-1 p-5 lg:p-6 mx-auto w-full max-w-[1440px]">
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
  const shareToken = getShareTokenFromLocation();
  if (shareToken) {
    return <PublicVoiceTestView shareToken={shareToken} />;
  }

  return (
    <AuthProvider>
      <WorkspaceShell />
    </AuthProvider>
  );
}
