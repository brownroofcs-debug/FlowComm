/**
 * Formats INR values using traditional Indian lakh/crore grouping.
 * Standard display: "Rs 1,25,000" (or fractional when legally/billing required).
 */
export function formatInr(amount: number | string, includeDecimals = false): string {
  const num = typeof amount === 'string' ? parseFloat(amount) : amount;
  if (!Number.isFinite(num)) return 'Rs 0';
  const formatted = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: includeDecimals ? 2 : 0,
    maximumFractionDigits: includeDecimals ? 2 : 0,
  }).format(includeDecimals ? num : Math.round(num));
  return `Rs ${formatted}`;
}

/**
 * Formats dates strictly as "DD MMM YYYY" in the tenant's timezone (default Asia/Kolkata).
 */
export function formatDateDdMmmYyyy(
  value: string | Date | number,
  timeZone = 'Asia/Kolkata'
): string {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  const parts = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone,
  }).formatToParts(d);
  const day = parts.find((p) => p.type === 'day')?.value || '01';
  const month = parts.find((p) => p.type === 'month')?.value || 'Jan';
  const year = parts.find((p) => p.type === 'year')?.value || '2026';
  return `${day} ${month} ${year}`;
}

export function formatTimeIst(
  value: string | Date | number,
  timeZone = 'Asia/Kolkata'
): string {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone,
  }).format(d);
}

export function formatDateTimeIst(
  value: string | Date | number,
  timeZone = 'Asia/Kolkata'
): string {
  return `${formatDateDdMmmYyyy(value, timeZone)}, ${formatTimeIst(value, timeZone)}`;
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function formatDurationHuman(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${m}m ${rem}s`;
  if (m > 0) return `${m}m ${rem}s`;
  return `${rem}s`;
}

export function formatInrLakhSummary(amount: number | string): string {
  const num = typeof amount === 'string' ? parseFloat(amount) : amount;
  if (!Number.isFinite(num)) return 'Rs 0';
  const abs = Math.abs(num);
  const sign = num < 0 ? '-' : '';
  if (abs >= 10000000) {
    return `${sign}Rs ${(abs / 10000000).toFixed(2)} Cr`;
  }
  if (abs >= 100000) {
    return `${sign}Rs ${(abs / 100000).toFixed(2)} L`;
  }
  return formatInr(num, true);
}

