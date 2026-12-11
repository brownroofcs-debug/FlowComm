import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { billingStatements, callLogs, followupMessages, tenants } from '../../db/schema.ts';
import { getMonthKeyInTimezone } from './reporting.ts';

function round4(n: number): number {
  return Math.round((n + Number.EPSILON) * 10000) / 10000;
}

export interface MonthlyStatementDto {
  periodMonth: string;
  statementNumber: string;
  totalCalls: number;
  connectedCalls: number;
  totalBillableSec: number;
  ratePerMinuteInr: number;
  billingPulseSec: number;
  telephonyChargeInr: number;
  messagingChargeInr: number;
  gstPercent: number;
  gstInr: number;
  totalPayableInr: number;
  status: string;
  generatedAt: string;
  internalCostInr?: number;
  marginInr?: number;
  marginPct?: number;
}

export async function getTenantBillingAndStatements(params: {
  tenantId: number;
  includeAdminMargin: boolean;
}) {
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, params.tenantId)).limit(1);
  if (!tenant) throw new Error('Tenant not found');

  const [calls, msgs] = await Promise.all([
    db
      .select()
      .from(callLogs)
      .where(and(eq(callLogs.tenantId, params.tenantId), eq(callLogs.isTestCall, false))),
    db.select().from(followupMessages).where(eq(followupMessages.tenantId, params.tenantId)),
  ]);

  const ratePerMin = Number(tenant.ratePerMinuteInr || 3.3);
  const pulseSec = tenant.billingPulseSec || 1;
  const gstPct = Number(tenant.gstPercent || 18);
  const slugCode = tenant.slug.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 8) || 'TENANT';

  const totalSec = calls.reduce((a, b) => a + b.billableSec, 0);
  const telephonyInr = round4(calls.reduce((a, b) => a + Number(b.tenantChargeInr || 0), 0));
  const gstInr = round4(calls.reduce((a, b) => a + Number(b.gstInr || 0), 0));
  const messagingInr = round4(msgs.reduce((a, b) => a + Number(b.costInr || 0), 0));
  const internalCostInr = round4(calls.reduce((a, b) => a + Number(b.internalCostInr || 0), 0));
  const marginInr = round4(calls.reduce((a, b) => a + Number(b.marginInr || 0), 0));

  // Group into monthly billing statements in tenant timezone
  const currentMonth = getMonthKeyInTimezone(new Date(), tenant.timezone || 'Asia/Kolkata');
  const monthAgg = new Map<
    string,
    {
      totalCalls: number;
      connectedCalls: number;
      totalBillableSec: number;
      telephonyChargeInr: number;
      messagingChargeInr: number;
      gstInr: number;
      internalCostInr: number;
      marginInr: number;
    }
  >();

  const ensureBucket = (m: string) => {
    let b = monthAgg.get(m);
    if (!b) {
      b = {
        totalCalls: 0,
        connectedCalls: 0,
        totalBillableSec: 0,
        telephonyChargeInr: 0,
        messagingChargeInr: 0,
        gstInr: 0,
        internalCostInr: 0,
        marginInr: 0,
      };
      monthAgg.set(m, b);
    }
    return b;
  };

  ensureBucket(currentMonth);

  for (const c of calls) {
    const m = getMonthKeyInTimezone(c.startedAt, tenant.timezone || 'Asia/Kolkata');
    const b = ensureBucket(m);
    b.totalCalls += 1;
    if (c.status === 'completed') b.connectedCalls += 1;
    b.totalBillableSec += c.billableSec;
    b.telephonyChargeInr += Number(c.tenantChargeInr || 0);
    b.gstInr += Number(c.gstInr || 0);
    b.internalCostInr += Number(c.internalCostInr || 0);
    b.marginInr += Number(c.marginInr || 0);
  }

  for (const msg of msgs) {
    const m = getMonthKeyInTimezone(msg.createdAt, tenant.timezone || 'Asia/Kolkata');
    const b = ensureBucket(m);
    b.messagingChargeInr += Number(msg.costInr || 0);
  }

  const statements: MonthlyStatementDto[] = [];
  for (const [periodMonth, agg] of Array.from(monthAgg.entries()).sort((a, b) =>
    b[0].localeCompare(a[0])
  )) {
    const stmtNo = `FC-STMT-${slugCode}-${periodMonth.replace('-', '')}`;
    const totalPayable = round4(agg.telephonyChargeInr + agg.messagingChargeInr + agg.gstInr);
    const stmtStatus = periodMonth < currentMonth ? 'finalized' : 'open';
    const marginPct =
      agg.telephonyChargeInr > 0
        ? Math.round((agg.marginInr / agg.telephonyChargeInr) * 1000) / 10
        : 0;

    // Persist idempotently in billing_statements
    const existing = await db
      .select()
      .from(billingStatements)
      .where(
        and(eq(billingStatements.tenantId, params.tenantId), eq(billingStatements.periodMonth, periodMonth))
      )
      .limit(1);

    if (existing.length > 0) {
      await db
        .update(billingStatements)
        .set({
          totalCalls: agg.totalCalls,
          connectedCalls: agg.connectedCalls,
          totalBillableSec: agg.totalBillableSec,
          ratePerMinuteInr: ratePerMin.toFixed(4),
          billingPulseSec: pulseSec,
          telephonyChargeInr: agg.telephonyChargeInr.toFixed(4),
          messagingChargeInr: agg.messagingChargeInr.toFixed(4),
          gstPercent: gstPct.toFixed(2),
          gstInr: agg.gstInr.toFixed(4),
          totalPayableInr: totalPayable.toFixed(4),
          internalCostInr: agg.internalCostInr.toFixed(4),
          marginInr: agg.marginInr.toFixed(4),
          status: existing[0].status === 'paid' ? 'paid' : stmtStatus,
          generatedAt: new Date(),
        })
        .where(eq(billingStatements.id, existing[0].id));
    } else {
      await db
        .insert(billingStatements)
        .values({
          tenantId: params.tenantId,
          periodMonth,
          statementNumber: stmtNo,
          totalCalls: agg.totalCalls,
          connectedCalls: agg.connectedCalls,
          totalBillableSec: agg.totalBillableSec,
          ratePerMinuteInr: ratePerMin.toFixed(4),
          billingPulseSec: pulseSec,
          telephonyChargeInr: agg.telephonyChargeInr.toFixed(4),
          messagingChargeInr: agg.messagingChargeInr.toFixed(4),
          gstPercent: gstPct.toFixed(2),
          gstInr: agg.gstInr.toFixed(4),
          totalPayableInr: totalPayable.toFixed(4),
          internalCostInr: agg.internalCostInr.toFixed(4),
          marginInr: agg.marginInr.toFixed(4),
          status: stmtStatus,
        })
        .onConflictDoNothing();
    }

    statements.push({
      periodMonth,
      statementNumber: existing[0]?.statementNumber || stmtNo,
      totalCalls: agg.totalCalls,
      connectedCalls: agg.connectedCalls,
      totalBillableSec: agg.totalBillableSec,
      ratePerMinuteInr: ratePerMin,
      billingPulseSec: pulseSec,
      telephonyChargeInr: round4(agg.telephonyChargeInr),
      messagingChargeInr: round4(agg.messagingChargeInr),
      gstPercent: gstPct,
      gstInr: round4(agg.gstInr),
      totalPayableInr: totalPayable,
      status: existing[0]?.status || stmtStatus,
      generatedAt: new Date().toISOString(),
      ...(params.includeAdminMargin
        ? {
            internalCostInr: round4(agg.internalCostInr),
            marginInr: round4(agg.marginInr),
            marginPct,
          }
        : {}),
    });
  }

  return {
    ratePerMinuteInr: ratePerMin,
    ratePerSecondInr: round4(ratePerMin / 60),
    billingPulseSec: pulseSec,
    gstPercent: gstPct,
    totalCalls: calls.length,
    totalBillableSec: totalSec,
    telephonyChargeInr: telephonyInr,
    gstInr,
    messagingChargeInr: messagingInr,
    subtotalExclGstInr: round4(telephonyInr + messagingInr),
    totalPayableInr: round4(telephonyInr + gstInr + messagingInr),
    monthlyStatements: statements,
    ...(params.includeAdminMargin
      ? {
          internalCostPerMinuteInr: Number(tenant.internalCostPerMinuteInr || 0),
          internalCostInr,
          marginInr,
          marginPct: telephonyInr > 0 ? Math.round((marginInr / telephonyInr) * 1000) / 10 : 0,
        }
      : {}),
  };
}

export async function listStoredBillingStatements(tenantId: number) {
  return db
    .select()
    .from(billingStatements)
    .where(eq(billingStatements.tenantId, tenantId))
    .orderBy(desc(billingStatements.periodMonth));
}
