import { PassThrough } from 'node:stream';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { sanitizeStringForWhiteLabel } from '../../shared/error-codes.ts';
import {
  formatDateDdMmmYyyy,
  formatDuration,
  formatDurationHuman,
  formatInr,
  formatTimeIst,
} from '../../shared/formatters.ts';

function scrub(val: unknown): string {
  return sanitizeStringForWhiteLabel(String(val ?? ''));
}

function hexToArgb(hex: string | undefined, fallback = '3730A3'): string {
  const clean = (hex || '').replace('#', '').trim();
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return `FF${clean.toUpperCase()}`;
  }
  return `FF${fallback}`;
}

function safeHex(hex: string | undefined, fallback = '#3730A3'): string {
  const clean = (hex || '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(clean) ? clean : fallback;
}

function safeCsvCell(val: unknown): string {
  const raw = scrub(val);
  const guarded = /^[=@+\-\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[,"\n\r]/.test(guarded)) {
    return `"${guarded.replace(/"/g, '""')}"`;
  }
  return guarded;
}

function makeVisualBar(count: number, max: number, width = 18): string {
  if (max <= 0 || count <= 0) return '';
  const filled = Math.max(1, Math.round((count / max) * width));
  return '█'.repeat(filled);
}

export interface ExportCallRow {
  id: number;
  startedAt: Date;
  direction: string;
  leadName: string;
  phoneDisplay: string;
  campaignName?: string;
  agentName: string;
  status: string;
  disposition: string;
  dispositionReason?: string;
  durationSec: number;
  billableSec?: number;
  tenantChargeInr: string;
  gstInr: string;
  extractedVars?: Record<string, unknown>;
  customFields?: Record<string, unknown>;
}

export interface ExportColumnDef {
  key: string;
  label: string;
  width?: number;
}

const DEFAULT_EXPORT_COLUMNS: ExportColumnDef[] = [
  { key: 'call_id', label: 'Call ID', width: 12 },
  { key: 'date', label: 'Date', width: 15 },
  { key: 'time', label: 'Time (IST)', width: 13 },
  { key: 'direction', label: 'Direction', width: 12 },
  { key: 'lead_name', label: 'Lead Name', width: 24 },
  { key: 'phone', label: 'Phone', width: 18 },
  { key: 'campaign_name', label: 'Campaign', width: 24 },
  { key: 'agent_name', label: 'Voice Agent', width: 26 },
  { key: 'status', label: 'Status', width: 14 },
  { key: 'disposition', label: 'Disposition', width: 20 },
  { key: 'duration', label: 'Duration', width: 12 },
  { key: 'tenant_charge_inr', label: 'Charge (INR)', width: 15 },
  { key: 'gst_inr', label: 'GST (INR)', width: 14 },
];

export function resolveExportColumns(
  requestedKeys: string[] | undefined,
  customFields: Array<{ fieldKey: string; label: string }> = []
): ExportColumnDef[] {
  const cfMap = new Map(
    customFields.map((f) => [`cf_${f.fieldKey}`, { key: `cf_${f.fieldKey}`, label: scrub(f.label), width: 20 }])
  );
  const stdMap = new Map(DEFAULT_EXPORT_COLUMNS.map((c) => [c.key, c]));
  stdMap.set('started_at', { key: 'started_at', label: 'Date & Time (IST)', width: 22 });
  stdMap.set('duration_sec', { key: 'duration_sec', label: 'Talk Time (s)', width: 14 });
  stdMap.set('billable_sec', { key: 'billable_sec', label: 'Billable (s)', width: 14 });
  stdMap.set('disposition_reason', { key: 'disposition_reason', label: 'Reason', width: 32 });
  stdMap.set('extracted_summary', { key: 'extracted_summary', label: 'Extracted Fields', width: 34 });

  if (!requestedKeys || requestedKeys.length === 0) {
    return [
      ...DEFAULT_EXPORT_COLUMNS,
      ...Array.from(cfMap.values()),
    ];
  }

  const out: ExportColumnDef[] = [];
  for (const k of requestedKeys) {
    const found = stdMap.get(k) || cfMap.get(k);
    if (found) out.push({ ...found });
  }
  return out.length > 0 ? out : [...DEFAULT_EXPORT_COLUMNS];
}

function rowToExportMap(r: ExportCallRow, timezone: string): Record<string, string | number> {
  const mergedCustom: Record<string, unknown> = {
    ...(r.customFields || {}),
    ...(r.extractedVars || {}),
  };
  const dateStr = formatDateDdMmmYyyy(r.startedAt, timezone);
  const timeStr = formatTimeIst(r.startedAt, timezone);
  const out: Record<string, string | number> = {
    call_id: `FC-${r.id}`,
    date: dateStr,
    time: timeStr,
    started_at: `${dateStr} ${timeStr}`,
    direction: scrub(r.direction),
    lead_name: scrub(r.leadName),
    phone: scrub(r.phoneDisplay),
    campaign_name: scrub(r.campaignName || 'Inbound / Direct'),
    agent_name: scrub(r.agentName),
    status: scrub(r.status),
    disposition: scrub(r.disposition),
    disposition_reason: scrub(r.dispositionReason || ''),
    duration: formatDuration(r.durationSec),
    duration_sec: r.durationSec,
    billable_sec: r.billableSec ?? r.durationSec,
    tenant_charge_inr: Number(r.tenantChargeInr || 0).toFixed(2),
    gst_inr: Number(r.gstInr || 0).toFixed(2),
    extracted_summary: Object.entries(mergedCustom)
      .filter(([k]) => !k.toLowerCase().includes('vendor') && !k.toLowerCase().includes('provider'))
      .map(([k, v]) => `${scrub(k)}=${scrub(v)}`)
      .join('; '),
  };
  for (const [k, v] of Object.entries(mergedCustom)) {
    out[`cf_${k}`] = scrub(v);
  }
  return out;
}

export async function generateStreamedBrandedExcelBuffer(params: {
  brandTitle: string;
  timezone: string;
  primaryColor?: string;
  accentColor?: string;
  rows: ExportCallRow[];
  columns?: ExportColumnDef[];
  onProgress?: (processedRows: number) => void;
}): Promise<Buffer> {
  const safeBrand = scrub(params.brandTitle || 'Flow Comm');
  const primaryArgb = hexToArgb(params.primaryColor, '3730A3');
  const accentArgb = hexToArgb(params.accentColor, '0D9488');
  const cols = params.columns && params.columns.length > 0 ? params.columns : DEFAULT_EXPORT_COLUMNS;

  // Compute auto-sized column widths from headers + first 250 rows
  const maxWidths = cols.map((c) => Math.max(c.width || 14, c.label.length + 4));
  const sampleLimit = Math.min(params.rows.length, 250);
  for (let i = 0; i < sampleLimit; i++) {
    const mapped = rowToExportMap(params.rows[i], params.timezone);
    cols.forEach((col, idx) => {
      const len = String(mapped[col.key] ?? '').length + 3;
      if (len > maxWidths[idx]) maxWidths[idx] = Math.min(44, len);
    });
  }

  const stream = new PassThrough();
  const chunks: Buffer[] = [];
  stream.on('data', (chunk: Buffer) => chunks.push(chunk));
  const finished = new Promise<Buffer>((resolve, reject) => {
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });

  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
    stream,
    useStyles: true,
    useSharedStrings: false,
  });
  workbook.creator = safeBrand;
  workbook.created = new Date();

  // Compute summary metrics upfront
  const totalCalls = params.rows.length;
  const connected = params.rows.filter((r) => r.status === 'completed').length;
  const connectPct = totalCalls > 0 ? Math.round((connected / totalCalls) * 100) : 0;
  const totalSec = params.rows.reduce((acc, r) => acc + r.durationSec, 0);
  const totalCharge = params.rows.reduce((acc, r) => acc + Number(r.tenantChargeInr || 0), 0);
  const totalGst = params.rows.reduce((acc, r) => acc + Number(r.gstInr || 0), 0);

  const dispCounts = new Map<string, number>();
  const campCounts = new Map<string, { calls: number; connected: number; charge: number }>();
  for (const r of params.rows) {
    const d = scrub(r.disposition || 'Follow Up');
    dispCounts.set(d, (dispCounts.get(d) || 0) + 1);
    const cName = scrub(r.campaignName || 'Inbound / Direct');
    const cc = campCounts.get(cName) || { calls: 0, connected: 0, charge: 0 };
    cc.calls += 1;
    if (r.status === 'completed') cc.connected += 1;
    cc.charge += Number(r.tenantChargeInr || 0);
    campCounts.set(cName, cc);
  }

  // Sheet 1: Executive Summary (KPIs + Visual Bar Breakdown)
  const summarySheet = workbook.addWorksheet('Summary');
  summarySheet.columns = [
    { header: 'Metric / Category', key: 'metric', width: 34 },
    { header: 'Value', key: 'value', width: 26 },
    { header: 'Share / Context', key: 'context', width: 18 },
    { header: 'Visual Distribution', key: 'bar', width: 28 },
  ];

  const sumHdr = summarySheet.getRow(1);
  sumHdr.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sumHdr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: primaryArgb } };
  sumHdr.commit();

  const kpiRows = [
    {
      metric: 'Organization Workspace',
      value: safeBrand,
      context: params.timezone,
      bar: 'White-Label Branded',
    },
    {
      metric: 'Generated On (IST)',
      value: `${formatDateDdMmmYyyy(new Date(), params.timezone)} ${formatTimeIst(new Date(), params.timezone)}`,
      context: 'UTC+05:30',
      bar: '',
    },
    {
      metric: 'Total Calls Exported',
      value: totalCalls.toLocaleString('en-IN'),
      context: `${connected.toLocaleString('en-IN')} connected`,
      bar: `${connectPct}% connect rate`,
    },
    {
      metric: 'Total Talk Duration',
      value: formatDurationHuman(totalSec),
      context: formatDuration(totalSec),
      bar: '',
    },
    {
      metric: 'Telephony Charges (Excl. GST)',
      value: formatInr(totalCharge, true),
      context: 'Per-second pulse',
      bar: '',
    },
    {
      metric: 'GST (18% Itemized)',
      value: formatInr(totalGst, true),
      context: 'CGST/SGST/IGST',
      bar: '',
    },
    {
      metric: 'Total Payable (Incl. GST)',
      value: formatInr(totalCharge + totalGst, true),
      context: 'INR Lakh Format',
      bar: '',
    },
  ];
  for (const kr of kpiRows) {
    summarySheet.addRow(kr).commit();
  }

  summarySheet.addRow({ metric: '', value: '', context: '', bar: '' }).commit();
  const dispHeader = summarySheet.addRow({
    metric: 'Disposition Breakdown',
    value: 'Call Count',
    context: 'Share %',
    bar: 'Volume Bar',
  });
  dispHeader.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  dispHeader.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: accentArgb } };
  dispHeader.commit();

  const dispEntries = Array.from(dispCounts.entries()).sort((a, b) => b[1] - a[1]);
  const maxDisp = Math.max(1, ...dispEntries.map((d) => d[1]));
  for (const [label, cnt] of dispEntries) {
    const pct = totalCalls > 0 ? ((cnt / totalCalls) * 100).toFixed(1) : '0.0';
    const r = summarySheet.addRow({
      metric: label,
      value: cnt,
      context: `${pct}%`,
      bar: makeVisualBar(cnt, maxDisp, 20),
    });
    r.getCell('bar').font = { color: { argb: accentArgb }, bold: true };
    r.commit();
  }

  summarySheet.addRow({ metric: '', value: '', context: '', bar: '' }).commit();
  const campHeader = summarySheet.addRow({
    metric: 'Campaign Performance',
    value: 'Total / Connected',
    context: 'Telephony (INR)',
    bar: 'Connect Rate Bar',
  });
  campHeader.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  campHeader.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: primaryArgb } };
  campHeader.commit();

  for (const [cName, st] of Array.from(campCounts.entries()).sort((a, b) => b[1].calls - a[1].calls)) {
    const rate = st.calls > 0 ? Math.round((st.connected / st.calls) * 100) : 0;
    const r = summarySheet.addRow({
      metric: cName,
      value: `${st.calls} / ${st.connected}`,
      context: formatInr(st.charge, true),
      bar: `${makeVisualBar(rate, 100, 14)} ${rate}%`,
    });
    r.getCell('bar').font = { color: { argb: primaryArgb } };
    r.commit();
  }

  summarySheet.commit();

  // Sheet 2: Call Details (Frozen header + Auto-Filter + Auto-Sized Columns)
  const detailSheet = workbook.addWorksheet('Call Details', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  detailSheet.columns = cols.map((c, idx) => ({
    header: c.label,
    key: c.key,
    width: maxWidths[idx] || 18,
  }));
  detailSheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: cols.length },
  };

  const detailHdr = detailSheet.getRow(1);
  detailHdr.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  detailHdr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: primaryArgb } };
  detailHdr.commit();

  const BATCH_REPORT_STEP = 1000;
  for (let i = 0; i < params.rows.length; i++) {
    const mapped = rowToExportMap(params.rows[i], params.timezone);
    const rowObj: Record<string, string | number> = {};
    for (const c of cols) {
      rowObj[c.key] = mapped[c.key] ?? '';
    }
    detailSheet.addRow(rowObj).commit();

    if (params.onProgress && ((i + 1) % BATCH_REPORT_STEP === 0 || i + 1 === params.rows.length)) {
      params.onProgress(i + 1);
    }
  }

  detailSheet.commit();
  await workbook.commit();
  return finished;
}

export async function generateBrandedExcelBuffer(params: {
  brandTitle: string;
  timezone: string;
  primaryColor?: string;
  accentColor?: string;
  rows: ExportCallRow[];
  columns?: ExportColumnDef[];
}): Promise<Buffer> {
  return generateStreamedBrandedExcelBuffer(params);
}

export function generateBrandedCsvString(params: {
  timezone: string;
  rows: ExportCallRow[];
  columns?: ExportColumnDef[];
  onProgress?: (processedRows: number) => void;
}): string {
  const cols = params.columns && params.columns.length > 0 ? params.columns : DEFAULT_EXPORT_COLUMNS;
  const header = cols.map((c) => safeCsvCell(c.label)).join(',');
  const chunks: string[] = [header];

  for (let i = 0; i < params.rows.length; i++) {
    const mapped = rowToExportMap(params.rows[i], params.timezone);
    const line = cols.map((c) => safeCsvCell(mapped[c.key] ?? '')).join(',');
    chunks.push(line);
    if (params.onProgress && ((i + 1) % 2000 === 0 || i + 1 === params.rows.length)) {
      params.onProgress(i + 1);
    }
  }

  return chunks.join('\n');
}

export async function generateBrandedPdfBuffer(params: {
  brandTitle: string;
  timezone: string;
  primaryColor?: string;
  accentColor?: string;
  rows: ExportCallRow[];
  onProgress?: (processedRows: number) => void;
}): Promise<Buffer> {
  const safeBrand = scrub(params.brandTitle || 'Flow Comm');
  const primaryHex = safeHex(params.primaryColor, '#3730A3');
  const accentHex = safeHex(params.accentColor, '#0D9488');

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 40, size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => {
      if (params.onProgress) params.onProgress(params.rows.length);
      resolve(Buffer.concat(chunks));
    });
    doc.on('error', reject);

    // Top white-label brand banner
    doc.rect(0, 0, doc.page.width, 76).fill(primaryHex);
    const initials = safeBrand
      .split(/\s+/)
      .map((p) => p[0])
      .filter(Boolean)
      .slice(0, 2)
      .join('')
      .toUpperCase() || 'FC';

    doc.roundedRect(40, 18, 38, 38, 6).fill('#FFFFFF');
    doc.fillColor(primaryHex).fontSize(14).font('Helvetica-Bold').text(initials, 40, 29, {
      width: 38,
      align: 'center',
    });

    doc.fillColor('#FFFFFF').fontSize(17).font('Helvetica-Bold').text(`${safeBrand} — Voice Report`, 90, 20);
    doc
      .fillColor('#E2E8F0')
      .fontSize(9.5)
      .font('Helvetica')
      .text(
        `Generated: ${formatDateDdMmmYyyy(new Date(), params.timezone)} ${formatTimeIst(new Date(), params.timezone)} (${params.timezone})`,
        90,
        43
      );

    doc.y = 94;

    const totalCalls = params.rows.length;
    const connected = params.rows.filter((r) => r.status === 'completed').length;
    const totalSec = params.rows.reduce((a, b) => a + b.durationSec, 0);
    const totalCharge = params.rows.reduce((a, b) => a + Number(b.tenantChargeInr || 0), 0);
    const totalGst = params.rows.reduce((a, b) => a + Number(b.gstInr || 0), 0);

    // KPI Summary Strip
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(11).text('Executive Summary');
    doc.moveDown(0.35);

    const kpiBoxY = doc.y;
    const boxes = [
      { label: 'Total / Connected', val: `${totalCalls.toLocaleString('en-IN')} / ${connected}` },
      { label: 'Talk Time', val: formatDurationHuman(totalSec) },
      { label: 'Telephony (Excl. GST)', val: formatInr(totalCharge, true) },
      { label: 'GST (18%) + Total', val: `${formatInr(totalGst, true)} / ${formatInr(totalCharge + totalGst, true)}` },
    ];
    const boxW = (doc.page.width - 80 - 18) / 4;
    boxes.forEach((b, idx) => {
      const bx = 40 + idx * (boxW + 6);
      doc.roundedRect(bx, kpiBoxY, boxW, 44, 4).fill('#F8FAFC').stroke('#E2E8F0');
      doc.fillColor('#475569').font('Helvetica').fontSize(8).text(b.label, bx + 8, kpiBoxY + 8, { width: boxW - 14 });
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9.5).text(b.val, bx + 8, kpiBoxY + 22, { width: boxW - 14 });
    });

    doc.y = kpiBoxY + 58;

    // Disposition Bar Visuals
    const dispMap = new Map<string, number>();
    for (const r of params.rows) {
      const key = scrub(r.disposition || 'Follow Up');
      dispMap.set(key, (dispMap.get(key) || 0) + 1);
    }
    const dispList = Array.from(dispMap.entries()).sort((a, b) => b[1] - a[1]).slice(0, 8);
    const maxDisp = Math.max(1, ...dispList.map((d) => d[1]));

    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(11).text('Disposition Distribution');
    doc.moveDown(0.4);
    for (const [label, count] of dispList) {
      const rowY = doc.y;
      const pct = totalCalls > 0 ? Math.round((count / totalCalls) * 100) : 0;
      const barMaxW = 240;
      const barW = Math.max(4, Math.round((count / maxDisp) * barMaxW));
      doc.fillColor('#0F172A').font('Helvetica').fontSize(9).text(label, 40, rowY, { width: 150 });
      doc.rect(200, rowY + 2, barMaxW, 8).fill('#F1F5F9');
      doc.rect(200, rowY + 2, barW, 8).fill(accentHex);
      doc.fillColor('#475569').fontSize(8.5).text(`${count} (${pct}%)`, 452, rowY, { width: 95, align: 'right' });
      doc.y = rowY + 16;
    }

    doc.moveDown(0.7);
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10.5).text('Call Records Preview (Top 40)');
    doc.moveDown(0.3);

    for (const r of params.rows.slice(0, 40)) {
      if (doc.y > 760) doc.addPage();
      doc
        .font('Helvetica')
        .fontSize(8.2)
        .fillColor('#0F172A')
        .text(
          `FC-${r.id}  |  ${formatDateDdMmmYyyy(r.startedAt, params.timezone)}  |  ${scrub(r.leadName)} (${scrub(r.phoneDisplay)})  |  ${scrub(r.disposition)}  |  ${formatDuration(r.durationSec)}  |  Rs ${Number(r.tenantChargeInr || 0).toFixed(2)}`
        );
    }

    doc.end();
  });
}

export interface ExportLeadRow {
  id: number;
  listName: string;
  fullName: string;
  phoneDisplay: string;
  status: string;
  dndFlag: boolean;
  optOutFlag: boolean;
  tags: string[];
  customData: Record<string, unknown>;
  createdAt: Date;
}

export function generateBrandedLeadsCsvString(params: {
  timezone: string;
  customFieldKeys: Array<{ fieldKey: string; label: string }>;
  rows: ExportLeadRow[];
}): string {
  const header = [
    'Lead ID',
    'List',
    'Full Name',
    'Phone',
    'Status',
    'DND Flag',
    'Opt-Out Flag',
    'Tags',
    ...params.customFieldKeys.map((f) => scrub(f.label)),
    'Added On',
  ]
    .map(safeCsvCell)
    .join(',');

  const lines = params.rows.map((r) =>
    [
      `LD-${r.id}`,
      r.listName,
      r.fullName,
      r.phoneDisplay,
      r.status,
      r.dndFlag ? 'Yes' : 'No',
      r.optOutFlag ? 'Yes' : 'No',
      (r.tags || []).join('; '),
      ...params.customFieldKeys.map((f) => r.customData?.[f.fieldKey] ?? ''),
      formatDateDdMmmYyyy(r.createdAt, params.timezone),
    ]
      .map(safeCsvCell)
      .join(',')
  );

  return [header, ...lines].join('\n');
}

export async function generateBrandedLeadsExcelBuffer(params: {
  brandTitle: string;
  timezone: string;
  customFieldKeys: Array<{ fieldKey: string; label: string }>;
  rows: ExportLeadRow[];
}): Promise<Buffer> {
  const safeBrand = scrub(params.brandTitle);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = safeBrand;
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Lead Directory', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  sheet.columns = [
    { header: 'Lead ID', key: 'id', width: 12 },
    { header: 'List', key: 'listName', width: 24 },
    { header: 'Full Name', key: 'fullName', width: 22 },
    { header: 'Phone', key: 'phone', width: 18 },
    { header: 'Status', key: 'status', width: 14 },
    { header: 'DND Flag', key: 'dnd', width: 12 },
    { header: 'Opt-Out Flag', key: 'optOut', width: 12 },
    { header: 'Tags', key: 'tags', width: 22 },
    ...params.customFieldKeys.map((f) => ({ header: scrub(f.label), key: `cf_${f.fieldKey}`, width: 20 })),
    { header: 'Added On', key: 'addedOn', width: 15 },
  ];

  for (const r of params.rows) {
    const rowObj: Record<string, unknown> = {
      id: `LD-${r.id}`,
      listName: scrub(r.listName),
      fullName: scrub(r.fullName),
      phone: scrub(r.phoneDisplay),
      status: scrub(r.status),
      dnd: r.dndFlag ? 'Yes' : 'No',
      optOut: r.optOutFlag ? 'Yes' : 'No',
      tags: scrub((r.tags || []).join(', ')),
      addedOn: formatDateDdMmmYyyy(r.createdAt, params.timezone),
    };
    for (const f of params.customFieldKeys) {
      rowObj[`cf_${f.fieldKey}`] = scrub(r.customData?.[f.fieldKey] ?? '');
    }
    sheet.addRow(rowObj);
  }
  sheet.getRow(1).font = { bold: true };

  const buf = await workbook.xlsx.writeBuffer();
  return Buffer.from(buf);
}
