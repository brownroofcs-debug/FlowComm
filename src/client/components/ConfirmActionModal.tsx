import React, { useEffect } from 'react';
import { AlertTriangle, Archive, Loader2, Trash2, X } from 'lucide-react';

export interface DependencyConflictState {
  message: string;
  canArchive: boolean;
  allowForceDelete: boolean;
  dependencyCount?: number;
}

interface ConfirmActionModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description: string;
  confirmDeleteLabel?: string;
  archiveLabel?: string;
  canArchive?: boolean;
  allowDelete?: boolean;
  dependencyWarning?: DependencyConflictState | null;
  busyAction?: 'archive' | 'delete' | null;
  error?: string | null;
  onArchive?: () => void;
  onConfirmDelete?: () => void;
}

export const ConfirmActionModal: React.FC<ConfirmActionModalProps> = ({
  open,
  onClose,
  title,
  description,
  confirmDeleteLabel = 'Delete Permanently',
  archiveLabel = 'Archive (Preserve History)',
  canArchive = true,
  allowDelete = true,
  dependencyWarning = null,
  busyAction = null,
  error = null,
  onArchive,
  onConfirmDelete,
}) => {
  const isBusy = busyAction !== null;

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isBusy) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, isBusy, onClose]);

  if (!open) return null;

  const effectiveCanArchive = dependencyWarning ? dependencyWarning.canArchive && Boolean(onArchive) : canArchive && Boolean(onArchive);
  const effectiveAllowDelete = dependencyWarning ? dependencyWarning.allowForceDelete && Boolean(onConfirmDelete) : allowDelete && Boolean(onConfirmDelete);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="fixed inset-0 bg-slate-950/50 backdrop-blur-[1px]"
        onClick={() => {
          if (!isBusy) onClose();
        }}
      />
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        className="relative z-10 w-full max-w-md rounded-[8px] border shadow-xl overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-primary)',
        }}
      >
        <div
          className="flex items-start justify-between gap-3 px-5 py-4 border-b"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2.5">
            <div
              className="w-8 h-8 rounded-[6px] flex items-center justify-center shrink-0"
              style={{
                backgroundColor: dependencyWarning ? 'var(--status-warning-bg)' : 'var(--status-danger-bg)',
                color: dependencyWarning ? 'var(--status-warning-text)' : 'var(--status-danger-text)',
              }}
            >
              <AlertTriangle className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-[15px] font-semibold leading-snug">{title}</h3>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isBusy}
            aria-label="Close confirmation"
            className="p-1 rounded-[6px] border hover:opacity-80 disabled:opacity-50"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 py-4 space-y-3 text-[13px] leading-relaxed">
          <p style={{ color: 'var(--text-secondary)' }}>{description}</p>

          {dependencyWarning && (
            <div
              className="rounded-[6px] border px-3 py-2.5 text-[12px] space-y-1"
              style={{
                borderColor: 'var(--status-warning-text)',
                backgroundColor: 'var(--status-warning-bg)',
                color: 'var(--status-warning-text)',
              }}
            >
              <p className="font-semibold">Active References Detected</p>
              <p>{dependencyWarning.message}</p>
            </div>
          )}

          {error && (
            <div
              className="rounded-[6px] border px-3 py-2 text-[12px]"
              style={{
                borderColor: 'var(--status-danger-text)',
                backgroundColor: 'var(--status-danger-bg)',
                color: 'var(--status-danger-text)',
              }}
            >
              {error}
            </div>
          )}
        </div>

        <div
          className="flex flex-wrap items-center justify-end gap-2 px-5 py-3.5 border-t"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-subtle)' }}
        >
          <button
            type="button"
            onClick={onClose}
            disabled={isBusy}
            className="px-3 py-1.5 rounded-[6px] border text-[12px] font-medium hover:opacity-85 disabled:opacity-50"
            style={{
              borderColor: 'var(--border-subtle)',
              backgroundColor: 'var(--bg-surface)',
              color: 'var(--text-primary)',
            }}
          >
            Cancel
          </button>

          {effectiveCanArchive && onArchive && (
            <button
              type="button"
              onClick={onArchive}
              disabled={isBusy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[6px] text-[12px] font-medium text-white hover:opacity-95 disabled:opacity-50"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              {busyAction === 'archive' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Archive className="w-3.5 h-3.5" />
              )}
              {busyAction === 'archive' ? 'Archiving...' : archiveLabel}
            </button>
          )}

          {effectiveAllowDelete && onConfirmDelete && (
            <button
              type="button"
              onClick={onConfirmDelete}
              disabled={isBusy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[6px] text-[12px] font-medium text-white hover:opacity-95 disabled:opacity-50"
              style={{ backgroundColor: 'var(--status-danger-text)' }}
            >
              {busyAction === 'delete' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Trash2 className="w-3.5 h-3.5" />
              )}
              {busyAction === 'delete'
                ? 'Removing...'
                : dependencyWarning
                ? 'Force Delete Permanently'
                : confirmDeleteLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
