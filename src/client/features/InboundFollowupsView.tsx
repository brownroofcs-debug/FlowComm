import React, { useEffect, useState } from 'react';
import { MessageSquare, PhoneIncoming, Play, Plus, Trash2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { StatusLabel } from '../components/StatusBadge.tsx';

interface InboundRoute {
  id: number;
  didNumber: string;
  label: string;
  agentId: number;
  businessHoursStart: string;
  businessHoursEnd: string;
  businessDaysJson?: string[];
  timezone: string;
  fallbackAction: string;
  fallbackMessage?: string;
  active: boolean;
}

interface FollowupTemplate {
  id: number;
  channel: string;
  triggerDisposition: string;
  name: string;
  bodyTemplate: string;
  unitCostInr: string;
  active: boolean;
}

interface FollowupMessage {
  id: number;
  callId: number;
  channel: string;
  recipientMasked: string;
  renderedBody: string;
  status: string;
  costInr: string;
  errorMessage?: string | null;
}

interface FollowupSummary {
  totalMessages: number;
  queuedCount: number;
  sentCount: number;
  deliveredCount: number;
  failedCount: number;
  totalCostInr: number;
}

const WEEKDAYS = [
  { key: 'mon', label: 'Mon' },
  { key: 'tue', label: 'Tue' },
  { key: 'wed', label: 'Wed' },
  { key: 'thu', label: 'Thu' },
  { key: 'fri', label: 'Fri' },
  { key: 'sat', label: 'Sat' },
  { key: 'sun', label: 'Sun' },
] as const;

export const InboundFollowupsView: React.FC = () => {
  const { apiFetch, profile } = useAuth();
  const canEdit = Boolean(profile?.permissions.start_pause_stop_campaigns);

  const [routes, setRoutes] = useState<InboundRoute[]>([]);
  const [templates, setTemplates] = useState<FollowupTemplate[]>([]);
  const [messages, setMessages] = useState<FollowupMessage[]>([]);
  const [summary, setSummary] = useState<FollowupSummary>({
    totalMessages: 0,
    queuedCount: 0,
    sentCount: 0,
    deliveredCount: 0,
    failedCount: 0,
    totalCostInr: 0,
  });
  const [agents, setAgents] = useState<Array<{ id: number; name: string }>>([]);

  const [routeForm, setRouteForm] = useState({
    didNumber: '',
    label: '',
    agentId: 0,
    businessHoursStart: '09:00',
    businessHoursEnd: '21:00',
    businessDays: ['mon', 'tue', 'wed', 'thu', 'fri'] as string[],
    fallbackAction: 'voicemail_callback',
    fallbackMessage:
      'Thank you for calling. Our team is currently outside business hours. Please leave your query and we will call you back shortly.',
  });

  const [simForm, setSimForm] = useState({
    routeId: 0,
    callerName: 'Rohan Sharma',
    callerPhone: '+919820012345',
    callerMessage: 'Hello, I want to check my verification slot.',
    testTimeLocal: '',
    simulateFailure: false,
  });
  const [simResult, setSimResult] = useState<{
    routed: boolean;
    outcome: string;
    agentName: string;
    replyText?: string;
    fallbackAction?: string;
    fallbackMessage?: string;
    disposition?: string;
    reason?: string;
    windowStatus?: { reason: string };
  } | null>(null);

  const [tplForm, setTplForm] = useState({
    channel: 'whatsapp',
    triggerDisposition: 'Interested',
    name: '',
    bodyTemplate: 'Hello {{lead_name}}, thank you for speaking with us. Status: {{disposition}}.',
    unitCostInr: '0.4500',
  });

  const load = async () => {
    const [rRes, fRes, aRes] = await Promise.all([
      apiFetch<{ routes: InboundRoute[] }>('/api/inbound'),
      apiFetch<{ templates: FollowupTemplate[]; messages: FollowupMessage[]; summary: FollowupSummary }>('/api/followups'),
      apiFetch<{ agents: Array<{ id: number; name: string }> }>('/api/agents'),
    ]);
    setRoutes(rRes.routes);
    setTemplates(fRes.templates);
    setMessages(fRes.messages);
    if (fRes.summary) setSummary(fRes.summary);
    setAgents(aRes.agents);
    setRouteForm((prev) => ({ ...prev, agentId: prev.agentId || aRes.agents[0]?.id || 0 }));
    setSimForm((prev) => ({ ...prev, routeId: prev.routeId || rRes.routes[0]?.id || 0 }));
  };

  useEffect(() => {
    void load();
  }, [profile?.tenant.id]);

  const toggleDay = (day: string) => {
    setRouteForm((prev) => {
      const exists = prev.businessDays.includes(day);
      if (exists && prev.businessDays.length === 1) return prev;
      return {
        ...prev,
        businessDays: exists ? prev.businessDays.filter((d) => d !== day) : [...prev.businessDays, day],
      };
    });
  };

  const addRoute = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiFetch('/api/inbound', { method: 'POST', body: JSON.stringify(routeForm) });
    setRouteForm((p) => ({ ...p, didNumber: '', label: '' }));
    await load();
  };

  const toggleRouteActive = async (r: InboundRoute) => {
    await apiFetch(`/api/inbound/${r.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ active: !r.active }),
    });
    await load();
  };

  const deleteRoute = async (id: number) => {
    await apiFetch(`/api/inbound/${id}`, { method: 'DELETE' });
    await load();
  };

  const simulateInbound = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!simForm.routeId) return;
    const res = await apiFetch<typeof simResult>('/api/inbound/simulate', {
      method: 'POST',
      body: JSON.stringify({
        routeId: simForm.routeId,
        callerName: simForm.callerName,
        callerPhone: simForm.callerPhone,
        callerMessage: simForm.callerMessage,
        atTimestamp: simForm.testTimeLocal ? new Date(simForm.testTimeLocal).toISOString() : undefined,
        simulateFailure: simForm.simulateFailure,
      }),
    });
    setSimResult(res);
    await load();
  };

  const addTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiFetch('/api/followups/templates', { method: 'POST', body: JSON.stringify(tplForm) });
    setTplForm((p) => ({ ...p, name: '' }));
    await load();
  };

  const toggleTemplateActive = async (tpl: FollowupTemplate) => {
    await apiFetch(`/api/followups/templates/${tpl.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ active: !tpl.active }),
    });
    await load();
  };

  const deleteTemplate = async (id: number) => {
    await apiFetch(`/api/followups/templates/${id}`, { method: 'DELETE' });
    await load();
  };

  const updateMsgStatus = async (id: number, status: 'delivered' | 'failed') => {
    await apiFetch(`/api/followups/messages/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    await load();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
          Inbound Routing &amp; Automated Follow-Ups
        </h1>
        <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
          Map inbound DID numbers with timezone business hours, fallback announcements, and disposition-triggered messaging
        </p>
      </div>

      {/* Inbound DID Routes */}
      <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
            <PhoneIncoming className="h-4 w-4" style={{ color: 'var(--brand-primary)' }} />
            <span>Inbound DID Number Routing</span>
          </div>
          <span className="text-[11px] text-[var(--text-secondary)]">
            Timezone: {profile?.tenant.timezone || 'Asia/Kolkata'}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
              <tr>
                <th className="px-4 py-2 font-medium">DID Number</th>
                <th className="px-4 py-2 font-medium">Line Label</th>
                <th className="px-4 py-2 font-medium">Assigned Agent</th>
                <th className="px-4 py-2 font-medium">Business Window</th>
                <th className="px-4 py-2 font-medium">Fallback</th>
                <th className="px-4 py-2 font-medium">State</th>
                {canEdit && <th className="px-4 py-2 font-medium text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {routes.map((r) => (
                <tr key={r.id}>
                  <td className="px-4 py-2.5 font-mono text-[var(--text-primary)]">{r.didNumber}</td>
                  <td className="px-4 py-2.5 font-medium text-[var(--text-primary)]">{r.label}</td>
                  <td className="px-4 py-2.5 text-[var(--text-secondary)]">
                    {agents.find((a) => a.id === r.agentId)?.name || `Agent #${r.agentId}`}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-[11px] text-[var(--text-secondary)]">
                    <div>
                      {r.businessHoursStart}–{r.businessHoursEnd} ({r.timezone})
                    </div>
                    <div>{(r.businessDaysJson || ['mon', 'tue', 'wed', 'thu', 'fri']).join(',').toUpperCase()}</div>
                  </td>
                  <td className="px-4 py-2.5 text-[var(--text-secondary)] max-w-xs">
                    <div className="font-mono text-[11px] text-[var(--text-primary)]">{r.fallbackAction}</div>
                    {r.fallbackMessage && (
                      <div className="text-[11px] truncate" title={r.fallbackMessage}>
                        {r.fallbackMessage}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-2.5">
                    <StatusLabel label={r.active ? 'active' : 'paused'} />
                  </td>
                  {canEdit && (
                    <td className="px-4 py-2.5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void toggleRouteActive(r)}
                          className="rounded border border-[var(--border-subtle)] px-2 py-1 text-[11px] text-[var(--text-primary)]"
                        >
                          {r.active ? 'Pause' : 'Enable'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void deleteRoute(r.id)}
                          className="rounded border border-[var(--border-subtle)] p-1 text-[var(--status-danger-text)]"
                          title="Delete route"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {canEdit && (
          <form onSubmit={(e) => void addRoute(e)} className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
            <div className="text-xs font-semibold text-[var(--text-primary)]">Add DID Route</div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-6">
              <input
                required
                value={routeForm.didNumber}
                onChange={(e) => setRouteForm({ ...routeForm, didNumber: e.target.value })}
                placeholder="+91804568XXXX"
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
              />
              <input
                required
                value={routeForm.label}
                onChange={(e) => setRouteForm({ ...routeForm, label: e.target.value })}
                placeholder="Line label"
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              />
              <select
                value={routeForm.agentId}
                onChange={(e) => setRouteForm({ ...routeForm, agentId: Number(e.target.value) })}
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              >
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
              <input
                type="time"
                value={routeForm.businessHoursStart}
                onChange={(e) => setRouteForm({ ...routeForm, businessHoursStart: e.target.value })}
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
              />
              <input
                type="time"
                value={routeForm.businessHoursEnd}
                onChange={(e) => setRouteForm({ ...routeForm, businessHoursEnd: e.target.value })}
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
              />
              <select
                value={routeForm.fallbackAction}
                onChange={(e) => setRouteForm({ ...routeForm, fallbackAction: e.target.value })}
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              >
                <option value="voicemail_callback">voicemail_callback</option>
                <option value="play_fallback_message">play_fallback_message</option>
                <option value="transfer_queue">transfer_queue</option>
              </select>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex flex-wrap gap-1">
                {WEEKDAYS.map((d) => {
                  const active = routeForm.businessDays.includes(d.key);
                  return (
                    <button
                      key={d.key}
                      type="button"
                      onClick={() => toggleDay(d.key)}
                      className="rounded px-2 py-1 text-[11px] font-medium border"
                      style={{
                        backgroundColor: active ? 'var(--brand-primary)' : 'var(--bg-subtle)',
                        color: active ? '#FFFFFF' : 'var(--text-secondary)',
                        borderColor: active ? 'var(--brand-primary)' : 'var(--border-subtle)',
                      }}
                    >
                      {d.label}
                    </button>
                  );
                })}
              </div>
              <input
                value={routeForm.fallbackMessage}
                onChange={(e) => setRouteForm({ ...routeForm, fallbackMessage: e.target.value })}
                placeholder="Out-of-hours / failure spoken fallback message"
                className="flex-1 min-w-[240px] rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs"
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-medium text-white"
                style={{ backgroundColor: 'var(--brand-primary)' }}
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add Route</span>
              </button>
            </div>
          </form>
        )}

        {/* Inbound Routing Simulator */}
        {canEdit && routes.length > 0 && (
          <form onSubmit={(e) => void simulateInbound(e)} className="border-t border-[var(--border-subtle)] pt-4 space-y-3">
            <div className="text-xs font-semibold text-[var(--text-primary)]">
              Test Inbound Call Routing &amp; After-Hours Fallback
            </div>
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-5">
              <select
                value={simForm.routeId}
                onChange={(e) => setSimForm({ ...simForm, routeId: Number(e.target.value) })}
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs"
              >
                {routes.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.didNumber} · {r.label}
                  </option>
                ))}
              </select>
              <input
                value={simForm.callerMessage}
                onChange={(e) => setSimForm({ ...simForm, callerMessage: e.target.value })}
                placeholder="Caller utterance"
                className="md:col-span-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs"
              />
              <input
                type="datetime-local"
                value={simForm.testTimeLocal}
                onChange={(e) => setSimForm({ ...simForm, testTimeLocal: e.target.value })}
                title="Optional timestamp override to test business hours vs after-hours"
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 font-mono text-xs"
              />
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium text-white"
                style={{ backgroundColor: 'var(--brand-accent)' }}
              >
                <Play className="h-3.5 w-3.5" />
                <span>Simulate Call</span>
              </button>
            </div>
            <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer">
              <input
                type="checkbox"
                checked={simForm.simulateFailure}
                onChange={(e) => setSimForm({ ...simForm, simulateFailure: e.target.checked })}
              />
              <span>Simulate upstream routing failure (verifies fallback announcement)</span>
            </label>

            {simResult && (
              <div
                className="rounded-md p-3 text-xs space-y-1"
                style={{
                  backgroundColor: simResult.routed ? 'var(--status-success-bg)' : 'var(--status-warning-bg)',
                  color: simResult.routed ? 'var(--status-success-text)' : 'var(--status-warning-text)',
                }}
              >
                <div className="font-semibold">
                  Outcome: {simResult.routed ? `Connected to ${simResult.agentName}` : `Fallback Executed (${simResult.fallbackAction})`}
                </div>
                <div>{simResult.routed ? simResult.replyText : simResult.fallbackMessage}</div>
                <div className="text-[11px] opacity-90">
                  {simResult.windowStatus?.reason}
                  {simResult.disposition ? ` · Disposition: ${simResult.disposition}` : ''}
                </div>
              </div>
            )}
          </form>
        )}
      </section>

      {/* Automated Follow-Up Templates & Ledger */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
            <MessageSquare className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
            <span>Follow-Up Messaging Rules</span>
          </div>
          <div className="space-y-2.5">
            {templates.map((t) => (
              <div key={t.id} className="rounded-md border border-[var(--border-subtle)] p-3 text-xs space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-[var(--text-primary)]">{t.name}</span>
                    <StatusLabel label={t.active ? 'active' : 'paused'} />
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono tabular-nums text-[11px] text-[var(--text-secondary)]">
                      {t.channel.toUpperCase()} · {t.triggerDisposition} · Rs {Number(t.unitCostInr).toFixed(2)}/msg
                    </span>
                    {canEdit && (
                      <>
                        <button
                          type="button"
                          onClick={() => void toggleTemplateActive(t)}
                          className="rounded border border-[var(--border-subtle)] px-2 py-0.5 text-[11px]"
                        >
                          {t.active ? 'Pause' : 'Enable'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void deleteTemplate(t.id)}
                          className="text-[var(--status-danger-text)]"
                          title="Delete template"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
                <p className="text-[var(--text-secondary)]">{t.bodyTemplate}</p>
              </div>
            ))}
          </div>

          {canEdit && (
            <form onSubmit={(e) => void addTemplate(e)} className="space-y-2.5 border-t border-[var(--border-subtle)] pt-4">
              <div className="grid grid-cols-3 gap-2">
                <select
                  value={tplForm.channel}
                  onChange={(e) => setTplForm({ ...tplForm, channel: e.target.value })}
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                >
                  <option value="whatsapp">WhatsApp</option>
                  <option value="sms">SMS</option>
                </select>
                <input
                  required
                  value={tplForm.triggerDisposition}
                  onChange={(e) => setTplForm({ ...tplForm, triggerDisposition: e.target.value })}
                  placeholder="Trigger disposition"
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                />
                <input
                  required
                  value={tplForm.unitCostInr}
                  onChange={(e) => setTplForm({ ...tplForm, unitCostInr: e.target.value })}
                  placeholder="0.4500"
                  title="Per-message cost (INR)"
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
                />
              </div>
              <input
                required
                value={tplForm.name}
                onChange={(e) => setTplForm({ ...tplForm, name: e.target.value })}
                placeholder="Rule Name"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              />
              <textarea
                rows={2}
                required
                value={tplForm.bodyTemplate}
                onChange={(e) => setTplForm({ ...tplForm, bodyTemplate: e.target.value })}
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              />
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-[var(--text-secondary)]">
                  Supports {'{{lead_name}}'}, {'{{disposition}}'}, and custom field keys
                </span>
                <button
                  type="submit"
                  className="rounded-md px-3.5 py-1.5 text-xs font-medium text-white"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  Save Rule
                </button>
              </div>
            </form>
          )}
        </section>

        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">Dispatched Follow-Up Ledger</h2>
            <span className="font-mono tabular-nums text-[11px] text-[var(--text-secondary)]">
              Sent {summary.sentCount} · Delivered {summary.deliveredCount} · Failed {summary.failedCount} · Spend Rs {summary.totalCostInr.toFixed(2)}
            </span>
          </div>
          <div className="divide-y divide-[var(--border-subtle)] max-h-[420px] overflow-y-auto">
            {messages.length === 0 ? (
              <p className="text-xs text-[var(--text-secondary)]">No follow-ups dispatched yet.</p>
            ) : (
              messages.map((m) => (
                <div key={m.id} className="py-2.5 text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[var(--text-primary)]">
                      {m.channel.toUpperCase()} · {m.recipientMasked} · Call #{m.callId}
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="font-mono tabular-nums text-[11px] text-[var(--text-secondary)]">
                        Rs {Number(m.costInr).toFixed(2)}
                      </span>
                      <StatusLabel label={m.status} />
                    </div>
                  </div>
                  <p className="text-[11px] text-[var(--text-secondary)]">{m.renderedBody}</p>
                  {canEdit && (m.status === 'sent' || m.status === 'queued') && (
                    <div className="flex gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => void updateMsgStatus(m.id, 'delivered')}
                        className="text-[11px] font-medium hover:underline"
                        style={{ color: 'var(--status-success-text)' }}
                      >
                        Confirm Delivered
                      </button>
                      <button
                        type="button"
                        onClick={() => void updateMsgStatus(m.id, 'failed')}
                        className="text-[11px] font-medium hover:underline"
                        style={{ color: 'var(--status-danger-text)' }}
                      >
                        Mark Failed
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
