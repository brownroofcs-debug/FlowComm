export interface PulseBillingInput {
  talkSeconds: number;
  ratePerMinuteInr: number | string;
  billingPulseSec?: number;
  internalCostPerMinuteInr?: number | string;
  gstPercent?: number | string;
}

export interface PulseBillingResult {
  talkSeconds: number;
  billingPulseSec: number;
  billableSec: number;
  ratePerMinuteInr: number;
  ratePerSecondInr: number;
  telephonyChargeInr: number;
  gstPercent: number;
  gstInr: number;
  totalWithGstInr: number;
  internalCostPerMinuteInr: number;
  internalCostInr: number;
  marginInr: number;
  marginPct: number;
}

function round4(n: number): number {
  return Math.round((n + Number.EPSILON) * 10000) / 10000;
}

export function calculateBillableSeconds(talkSeconds: number, billingPulseSec = 1): number {
  const sec = Math.max(0, Math.round(talkSeconds));
  if (sec === 0) return 0;
  const pulse = Math.max(1, Math.round(billingPulseSec || 1));
  if (pulse === 1) return sec;
  return Math.ceil(sec / pulse) * pulse;
}

export function calculatePulseCallBilling(input: PulseBillingInput): PulseBillingResult {
  const talkSeconds = Math.max(0, Math.round(input.talkSeconds));
  const billingPulseSec = Math.max(1, Math.round(input.billingPulseSec || 1));
  const billableSec = calculateBillableSeconds(talkSeconds, billingPulseSec);

  const ratePerMinuteInr = Number(input.ratePerMinuteInr) || 0;
  const ratePerSecondInr = round4(ratePerMinuteInr / 60);
  const telephonyChargeInr = round4(billableSec * (ratePerMinuteInr / 60));

  const gstPercent = Number(input.gstPercent ?? 18);
  const gstInr = round4(telephonyChargeInr * (gstPercent / 100));
  const totalWithGstInr = round4(telephonyChargeInr + gstInr);

  const internalCostPerMinuteInr = Number(input.internalCostPerMinuteInr ?? 0);
  const internalCostInr = round4(billableSec * (internalCostPerMinuteInr / 60));
  const marginInr = round4(telephonyChargeInr - internalCostInr);
  const marginPct =
    telephonyChargeInr > 0 ? Math.round(((marginInr / telephonyChargeInr) * 100) * 10) / 10 : 0;

  return {
    talkSeconds,
    billingPulseSec,
    billableSec,
    ratePerMinuteInr,
    ratePerSecondInr,
    telephonyChargeInr,
    gstPercent,
    gstInr,
    totalWithGstInr,
    internalCostPerMinuteInr,
    internalCostInr,
    marginInr,
    marginPct,
  };
}

export function computeNextRunAt(frequency: 'manual' | 'daily' | 'weekly' | 'monthly', from = new Date()): Date | null {
  if (frequency === 'manual') return null;
  const next = new Date(from.getTime());
  if (frequency === 'daily') {
    next.setUTCDate(next.getUTCDate() + 1);
  } else if (frequency === 'weekly') {
    next.setUTCDate(next.getUTCDate() + 7);
  } else if (frequency === 'monthly') {
    next.setUTCMonth(next.getUTCMonth() + 1);
  }
  return next;
}
