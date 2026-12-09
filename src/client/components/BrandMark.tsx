import React from 'react';

interface BrandMarkProps {
  title: string;
  compact?: boolean;
}

export const BrandMark: React.FC<BrandMarkProps> = ({ title, compact = false }) => {
  return (
    <div className="flex h-[36px] max-w-[180px] items-center justify-start gap-2.5 overflow-hidden">
      <div
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px]"
        style={{ backgroundColor: 'var(--brand-primary)' }}
        aria-hidden="true"
      >
        <svg viewBox="0 0 24 24" className="h-4.5 w-4.5 text-white" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 12h2.5l2-5 3 10 2.5-7 2 2H20" />
        </svg>
      </div>
      {!compact && (
        <span className="truncate text-[15px] font-semibold tracking-tight text-[var(--text-primary)] whitespace-nowrap">
          {title}
        </span>
      )}
    </div>
  );
};
