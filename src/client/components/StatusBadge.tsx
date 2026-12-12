import React from 'react';

export type SemanticTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

const TONE_MAP: Record<string, SemanticTone> = {
  completed: 'success',
  active: 'success',
  ready: 'success',
  delivered: 'success',
  sent: 'success',
  interested: 'success',
  healthy: 'success',
  live: 'success',
  paused: 'warning',
  busy: 'warning',
  'callback scheduled': 'warning',
  'follow up': 'warning',
  invited: 'warning',
  sandbox: 'warning',
  sandbox_ready: 'warning',
  open: 'warning',
  failed: 'danger',
  stopped: 'danger',
  disabled: 'danger',
  suspended: 'danger',
  'dnd / opt-out': 'danger',
  suppressed: 'danger',
  'not interested': 'danger',
  revoked: 'danger',
  expired: 'warning',
  limit_reached: 'warning',
  running: 'info',
  processing: 'info',
  inbound: 'info',
  outbound: 'info',
  replayed: 'info',
};

export function inferStatusTone(status: string): SemanticTone {
  return TONE_MAP[status.toLowerCase()] || 'neutral';
}

interface StatusBadgeProps {
  label: string;
  tone?: SemanticTone;
}

export const StatusLabel: React.FC<StatusBadgeProps> = ({ label, tone }) => {
  const resolved = tone || inferStatusTone(label);
  const styleMap: Record<SemanticTone, { color: string; backgroundColor: string }> = {
    success: { color: 'var(--status-success-text)', backgroundColor: 'var(--status-success-bg)' },
    warning: { color: 'var(--status-warning-text)', backgroundColor: 'var(--status-warning-bg)' },
    danger: { color: 'var(--status-danger-text)', backgroundColor: 'var(--status-danger-bg)' },
    info: { color: 'var(--status-info-text)', backgroundColor: 'var(--status-info-bg)' },
    neutral: { color: 'var(--status-neutral-text)', backgroundColor: 'var(--status-neutral-bg)' },
  };

  return (
    <span
      className="inline-flex items-center rounded-[4px] px-2 py-0.5 text-[12px] font-medium whitespace-nowrap"
      style={styleMap[resolved]}
    >
      {label}
    </span>
  );
};
