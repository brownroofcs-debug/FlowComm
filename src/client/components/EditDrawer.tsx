import React, { useEffect } from 'react';
import { Loader2, X } from 'lucide-react';

interface EditDrawerProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  submitLabel?: string;
  cancelLabel?: string;
  onSubmit?: (e: React.FormEvent) => void;
  saving?: boolean;
  error?: string | null;
  widthClass?: string;
  extraFooterLeft?: React.ReactNode;
  hideFooter?: boolean;
  children: React.ReactNode;
}

export const EditDrawer: React.FC<EditDrawerProps> = ({
  open,
  onClose,
  title,
  subtitle,
  submitLabel = 'Save Changes',
  cancelLabel = 'Cancel',
  onSubmit,
  saving = false,
  error = null,
  widthClass = 'max-w-xl',
  extraFooterLeft,
  hideFooter = false,
  children,
}) => {
  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, saving, onClose]);

  if (!open) return null;

  const content = (
    <div className="flex flex-col h-full">
      <div
        className="flex items-start justify-between gap-4 px-5 py-4 border-b shrink-0"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-surface)' }}
      >
        <div className="min-w-0">
          <h3 className="text-[16px] font-semibold leading-snug truncate">{title}</h3>
          {subtitle && (
            <p className="text-[12px] mt-0.5 leading-snug" style={{ color: 'var(--text-secondary)' }}>
              {subtitle}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={saving}
          aria-label="Close drawer"
          className="p-1.5 rounded-[6px] border hover:opacity-80 transition shrink-0 disabled:opacity-50"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
        {error && (
          <div
            className="rounded-[6px] border px-3 py-2.5 text-[12px] leading-relaxed"
            style={{
              borderColor: 'var(--status-danger-text)',
              backgroundColor: 'var(--status-danger-bg)',
              color: 'var(--status-danger-text)',
            }}
          >
            {error}
          </div>
        )}
        {children}
      </div>

      {!hideFooter && (
        <div
          className="flex items-center justify-between gap-3 px-5 py-3.5 border-t shrink-0"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-subtle)' }}
        >
          <div className="flex items-center gap-2">{extraFooterLeft}</div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="px-3.5 py-2 rounded-[6px] border text-[13px] font-medium hover:opacity-85 transition disabled:opacity-50"
              style={{
                borderColor: 'var(--border-subtle)',
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--text-primary)',
              }}
            >
              {cancelLabel}
            </button>
            {onSubmit && (
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-[6px] text-[13px] font-medium text-white hover:opacity-95 transition disabled:opacity-50"
                style={{ backgroundColor: 'var(--brand-primary)' }}
              >
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {saving ? 'Saving...' : submitLabel}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="fixed inset-0 bg-slate-950/45 backdrop-blur-[1px]"
        onClick={() => {
          if (!saving) onClose();
        }}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`relative z-10 w-full ${widthClass} h-full border-l shadow-xl flex flex-col`}
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-primary)',
        }}
      >
        {onSubmit ? (
          <form onSubmit={onSubmit} className="flex flex-col h-full">
            {content}
          </form>
        ) : (
          content
        )}
      </div>
    </div>
  );
};
