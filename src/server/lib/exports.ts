import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { formatDateDdMmmYyyy, formatDuration, formatInr, formatTimeIst } from '../../shared/formatters.ts';

export interface ExportCallRow {
  id: number;
  startedAt: Date;
  direction: string;
  leadName: string;
  phoneDisplay: string;
  agentName: string;
  status: string;
  disposition: string;
  durationSec: number;
  tenantChargeInr: string;
  gstInr: string;
}

export async function generateBrandedExcelBuffer(params: {
  brandTitle: string;
  timezone: string;
  rows: ExportCallRow[];
}): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = params.brandTitle;
  workbook.created = new Date();

  // Sheet 1: Executive Summary
  const summarySheet = workbook.addWorksheet('Summary');
  summarySheet.columns = [
    { header: 'Metric', key: 'metric', width: 34 },
    { header: 'Value', key: 'value', width: 28 },
  ];

  const totalCalls = params.rows.length;
  const connected = params.rows.filter((r) => r.status === 'completed').length;
  const totalSec = params.rows.reduce((acc, r) => acc + r.durationSec, 0);
  const totalCharge = params.rows.reduce((acc, r) => acc + Number(r.tenantChargeInr || 0), 0);
  const totalGst = params.rows.reduce((acc, r) => acc + Number(r.gstInr || 0), 0);

  summarySheet.addRows([
    { metric: 'Organization Workspace', value: params.brandTitle },
    { metric: 'Generated On (IST)', value: `${formatDateDdMmmYyyy(new Date(), params.timezone)} ${formatTimeIst(new Date(), params.timezone)}` },
    { metric: 'Total Calls Exported', value: totalCalls },
    { metric: 'Completed Calls', value: connected },
    { metric: 'Total Billable Duration', value: formatDuration(totalSec) },
    { metric: 'Telephony Charges (Excl. GST)', value: formatInr(totalCharge, true) },
    { metric: 'GST (18%)', value: formatInr(totalGst, true) },
    { metric: 'Total Payable (Incl. GST)', value: formatInr(totalCharge + totalGst, true) },
  ]);

  summarySheet.getRow(1).font = { bold: true };

  // Sheet 2: Call Details
  const detailSheet = workbook.addWorksheet('Call Details');
  detailSheet.columns = [
    { header: 'Call ID', key: 'id', width: 12 },
    { header: 'Date', key: 'date', width: 15 },
    { header: 'Time (IST)', key: 'time', width: 14 },
    { header: 'Direction', key: 'direction', width: 12 },
    { header: 'Lead Name', key: 'leadName', width: 24 },
    { header: 'Phone', key: 'phone', width: 18 },
    { header: 'Agent', key: 'agentName', width: 26 },
    { header: 'Status', key: 'status', width: 14 },
    { header: 'Disposition', key: 'disposition', width: 20 },
    { header: 'Duration', key: 'duration', width: 12 },
    { header: 'Charge (INR)', key: 'charge', width: 15 },
    { header: 'GST (INR)', key: 'gst', width: 14 },
  ];

  for (const r of params.rows) {
    detailSheet.addRow({
      id: `FC-${r.id}`,
      date: formatDateDdMmmYyyy(r.startedAt, params.timezone),
      time: formatTimeIst(r.startedAt, params.timezone),
      direction: r.direction,
      leadName: r.leadName,
      phone: r.phoneDisplay,
      agentName: r.agentName,
      status: r.status,
      disposition: r.disposition,
      duration: formatDuration(r.durationSec),
      charge: Number(r.tenantChargeInr || 0).toFixed(2),
      gst: Number(r.gstInr || 0).toFixed(2),
    });
  }
  detailSheet.getRow(1).font = { bold: true };

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

export function generateBrandedCsvString(params: {
  timezone: string;
  rows: ExportCallRow[];
}): string {
  const header = [
    'Call ID',
    'Date',
    'Time',
    'Direction',
    'Lead Name',
    'Phone',
    'Agent',
    'Status',
    'Disposition',
    'Duration',
    'Charge (INR)',
    'GST (INR)',
  ].join(',');

  const escapeCsv = (val: string | number) => {
    const str = String(val ?? '');
    if (/[,"\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const lines = params.rows.map((r) =>
    [
      `FC-${r.id}`,
      formatDateDdMmmYyyy(r.startedAt, params.timezone),
      formatTimeIst(r.startedAt, params.timezone),
      r.direction,
      r.leadName,
      r.phoneDisplay,
      r.agentName,
      r.status,
      r.disposition,
      formatDuration(r.durationSec),
      Number(r.tenantChargeInr || 0).toFixed(2),
      Number(r.gstInr || 0).toFixed(2),
    ]
      .map(escapeCsv)
      .join(',')
  );

  return [header, ...lines].join('\n');
}

export async function generateBrandedPdfBuffer(params: {
  brandTitle: string;
  timezone: string;
  rows: ExportCallRow[];
}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 40, size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(18).fillColor('#0F172A').text(`${params.brandTitle} — Voice Campaign Report`);
    doc
      .fontSize(10)
      .fillColor('#475569')
      .text(
        `Generated: ${formatDateDdMmmYyyy(new Date(), params.timezone)} ${formatTimeIst(new Date(), params.timezone)} (${params.timezone})`
      );
    doc.moveDown();

    const totalCharge = params.rows.reduce((a, b) => a + Number(b.tenantChargeInr || 0), 0);
    const totalGst = params.rows.reduce((a, b) => a + Number(b.gstInr || 0), 0);

    doc
      .fontSize(11)
      .fillColor('#0F172A')
      .text(`Total Calls: ${params.rows.length}   |   Telephony: ${formatInr(totalCharge, true)}   |   GST (18%): ${formatInr(totalGst, true)}`);
    doc.moveDown();

    doc.fontSize(9).fillColor('#475569').text('Recent Call Records (Top 40)');
    doc.moveDown(0.5);

    for (const r of params.rows.slice(0, 40)) {
      doc
        .fontSize(8.5)
        .fillColor('#0F172A')
        .text(
          `FC-${r.id}  |  ${formatDateDdMmmYyyy(r.startedAt, params.timezone)}  |  ${r.leadName} (${r.phoneDisplay})  |  ${r.disposition}  |  ${formatDuration(r.durationSec)}  |  Rs ${Number(r.tenantChargeInr || 0).toFixed(2)}`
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

function safeCsvCell(val: unknown): string {
  const raw = String(val ?? '');
  const guarded = /^[=@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[,"\n\r]/.test(guarded)) {
    return `"${guarded.replace(/"/g, '""')}"`;
  }
  return guarded;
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
    ...params.customFieldKeys.map((f) => f.label),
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
  const workbook = new ExcelJS.Workbook();
  workbook.creator = params.brandTitle;
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Lead Directory');
  sheet.columns = [
    { header: 'Lead ID', key: 'id', width: 12 },
    { header: 'List', key: 'listName', width: 24 },
    { header: 'Full Name', key: 'fullName', width: 22 },
    { header: 'Phone', key: 'phone', width: 18 },
    { header: 'Status', key: 'status', width: 14 },
    { header: 'DND Flag', key: 'dnd', width: 12 },
    { header: 'Opt-Out Flag', key: 'optOut', width: 12 },
    { header: 'Tags', key: 'tags', width: 22 },
    ...params.customFieldKeys.map((f) => ({ header: f.label, key: `cf_${f.fieldKey}`, width: 20 })),
    { header: 'Added On', key: 'addedOn', width: 15 },
  ];

  for (const r of params.rows) {
    const rowObj: Record<string, unknown> = {
      id: `LD-${r.id}`,
      listName: r.listName,
      fullName: r.fullName,
      phone: r.phoneDisplay,
      status: r.status,
      dnd: r.dndFlag ? 'Yes' : 'No',
      optOut: r.optOutFlag ? 'Yes' : 'No',
      tags: (r.tags || []).join(', '),
      addedOn: formatDateDdMmmYyyy(r.createdAt, params.timezone),
    };
    for (const f of params.customFieldKeys) {
      rowObj[`cf_${f.fieldKey}`] = r.customData?.[f.fieldKey] ?? '';
    }
    sheet.addRow(rowObj);
  }
  sheet.getRow(1).font = { bold: true };

  const buf = await workbook.xlsx.writeBuffer();
  return Buffer.from(buf);
}

