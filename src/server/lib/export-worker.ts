import { and, desc, eq, gte, lt, lte } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  agents,
  callLogs,
  campaigns,
  exportJobs,
  leadFieldDefinitions,
  leads,
  tenants,
} from '../../db/schema.ts';
import { decryptField } from './crypto.ts';
import {
  type ExportCallRow,
  generateBrandedCsvString,
  generateBrandedPdfBuffer,
  generateStreamedBrandedExcelBuffer,
  resolveExportColumns,
} from './exports.ts';
import { archiveExportArtifact } from './media-storage.ts';
import { getTenantThemeColors, type ReportFilterConfig } from './reporting.ts';

const MAX_EXPORT_ROWS = 150_000;
const DB_BATCH_SIZE = 2_500;

export async function collectTenantExportRows(params: {
  tenantId: number;
  canUnmask: boolean;
  showUsageToTenant: boolean;
  filters?: ReportFilterConfig;
  maxRows?: number;
  onBatch?: (countSoFar: number) => void | Promise<void>;
}): Promise<{
  rows: ExportCallRow[];
  customFields: Array<{ fieldKey: string; label: string }>;
}> {
  const filters = params.filters || {};
  const maxRows = Math.min(MAX_EXPORT_ROWS, params.maxRows || MAX_EXPORT_ROWS);

  const [tenantCampaigns, tenantAgents, customFieldDefs] = await Promise.all([
    db.select().from(campaigns).where(eq(campaigns.tenantId, params.tenantId)),
    db.select().from(agents).where(eq(agents.tenantId, params.tenantId)),
    db
      .select()
      .from(leadFieldDefinitions)
      .where(eq(leadFieldDefinitions.tenantId, params.tenantId))
      .orderBy(leadFieldDefinitions.sortOrder),
  ]);

  const campMap = new Map(tenantCampaigns.map((c) => [c.id, c.name]));
  const agentMap = new Map(tenantAgents.map((a) => [a.id, a.name]));

  const rows: ExportCallRow[] = [];
  let cursorId: number | null = null;

  while (rows.length < maxRows) {
    const conds = [eq(callLogs.tenantId, params.tenantId)];
    if (!filters.includeTests) conds.push(eq(callLogs.isTestCall, false));
    if (filters.dateFrom) {
      const dFrom = new Date(`${filters.dateFrom}T00:00:00.000+05:30`);
      if (!Number.isNaN(dFrom.getTime())) conds.push(gte(callLogs.startedAt, dFrom));
    }
    if (filters.dateTo) {
      const dTo = new Date(`${filters.dateTo}T23:59:59.999+05:30`);
      if (!Number.isNaN(dTo.getTime())) conds.push(lte(callLogs.startedAt, dTo));
    }
    if (filters.campaignId) conds.push(eq(callLogs.campaignId, filters.campaignId));
    if (filters.agentId) conds.push(eq(callLogs.agentId, filters.agentId));
    if (filters.disposition) conds.push(eq(callLogs.disposition, filters.disposition));
    if (filters.status) conds.push(eq(callLogs.status, filters.status));
    if (filters.direction) conds.push(eq(callLogs.direction, filters.direction));
    if (cursorId !== null) conds.push(lt(callLogs.id, cursorId));

    const batchSize = Math.min(DB_BATCH_SIZE, maxRows - rows.length);
    const batch = await db
      .select()
      .from(callLogs)
      .where(and(...conds))
      .orderBy(desc(callLogs.id))
      .limit(batchSize);

    if (batch.length === 0) break;

    const leadIds = Array.from(new Set(batch.map((c) => c.leadId).filter((v): v is number => typeof v === 'number')));
    const leadCustomMap = new Map<number, Record<string, unknown>>();
    if (leadIds.length > 0 && customFieldDefs.length > 0) {
      const leadRows = await db
        .select({ id: leads.id, customDataJson: leads.customDataJson })
        .from(leads)
        .where(eq(leads.tenantId, params.tenantId));
      for (const lr of leadRows) {
        leadCustomMap.set(lr.id, lr.customDataJson || {});
      }
    }

    for (const c of batch) {
      rows.push({
        id: c.id,
        startedAt: c.startedAt,
        direction: c.direction,
        leadName: c.leadName,
        phoneDisplay: params.canUnmask ? decryptField(c.phoneE164Enc) : c.phoneMasked,
        campaignName: c.campaignId ? campMap.get(c.campaignId) || `Campaign #${c.campaignId}` : 'Inbound / Direct',
        agentName: agentMap.get(c.agentId) || 'Voice Agent',
        status: c.status,
        disposition: c.disposition,
        dispositionReason: c.dispositionReason || '',
        durationSec: c.durationSec,
        billableSec: c.billableSec,
        tenantChargeInr: params.showUsageToTenant ? c.tenantChargeInr : '0.00',
        gstInr: params.showUsageToTenant ? c.gstInr : '0.00',
        extractedVars: c.extractedVarsJson || {},
        customFields: c.leadId ? leadCustomMap.get(c.leadId) || {} : {},
      });
    }

    cursorId = batch[batch.length - 1].id;
    if (params.onBatch) {
      await params.onBatch(rows.length);
    }
    if (batch.length < batchSize) break;
  }

  return {
    rows,
    customFields: customFieldDefs.map((f) => ({ fieldKey: f.fieldKey, label: f.label })),
  };
}

export async function processExportJobInBackground(params: {
  exportJobId: number;
  tenantId: number;
  format: 'xlsx' | 'csv' | 'pdf';
  filename: string;
  canUnmask: boolean;
  filters?: ReportFilterConfig;
  columns?: string[];
}) {
  try {
    await db
      .update(exportJobs)
      .set({ status: 'processing', processedRows: 0 })
      .where(eq(exportJobs.id, params.exportJobId));

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, params.tenantId)).limit(1);
    if (!tenant) throw new Error('Tenant not found for export job');

    const theme = await getTenantThemeColors(params.tenantId);

    const { rows, customFields } = await collectTenantExportRows({
      tenantId: params.tenantId,
      canUnmask: params.canUnmask,
      showUsageToTenant: tenant.showUsageToTenant,
      filters: params.filters,
      onBatch: async (countSoFar) => {
        await db
          .update(exportJobs)
          .set({ totalRows: countSoFar, processedRows: Math.floor(countSoFar * 0.5) })
          .where(eq(exportJobs.id, params.exportJobId))
          .catch(() => undefined);
      },
    });

    const cols = resolveExportColumns(params.columns, customFields);
    let buffer: Buffer;
    let mimeType = 'application/octet-stream';

    if (params.format === 'csv') {
      const csv = generateBrandedCsvString({
        timezone: tenant.timezone,
        rows,
        columns: cols,
      });
      buffer = Buffer.from(csv, 'utf8');
      mimeType = 'text/csv; charset=utf-8';
    } else if (params.format === 'pdf') {
      buffer = await generateBrandedPdfBuffer({
        brandTitle: tenant.brandTitle || theme.productName,
        timezone: tenant.timezone,
        primaryColor: theme.primaryColor,
        accentColor: theme.accentColor,
        rows,
      });
      mimeType = 'application/pdf';
    } else {
      buffer = await generateStreamedBrandedExcelBuffer({
        brandTitle: tenant.brandTitle || theme.productName,
        timezone: tenant.timezone,
        primaryColor: theme.primaryColor,
        accentColor: theme.accentColor,
        rows,
        columns: cols,
      });
      mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    }

    const archived = await archiveExportArtifact({
      tenantId: params.tenantId,
      exportJobId: params.exportJobId,
      filename: params.filename,
      buffer,
      mimeType,
    });

    await db
      .update(exportJobs)
      .set({
        status: 'completed',
        rowCount: rows.length,
        totalRows: rows.length,
        processedRows: rows.length,
        storageKey: archived.storageKey,
        completedAt: new Date(),
      })
      .where(eq(exportJobs.id, params.exportJobId));
  } catch (err) {
    await db
      .update(exportJobs)
      .set({
        status: 'failed',
        errorMessage: err instanceof Error ? err.message : 'Export worker failure',
      })
      .where(eq(exportJobs.id, params.exportJobId))
      .catch(() => undefined);
  }
}
