import ExcelJS from 'exceljs';
import { and, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { dncOptOuts, leadFieldDefinitions, leadImportJobs, leadLists, leads } from '../../db/schema.ts';
import { recordAuditLog } from './audit.ts';
import { encryptField, hmacPhoneHash, maskPhoneNumber, normalizePhoneE164 } from './crypto.ts';

export type FieldValidationRules = {
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  min?: number;
  max?: number;
  minDate?: string;
  maxDate?: string;
};

export interface LeadFieldDefRecord {
  id: number;
  fieldKey: string;
  label: string;
  fieldType: string;
  required: boolean;
  isAgentVar: boolean;
  optionsJson: string[];
  validationRulesJson: FieldValidationRules;
}

export interface ParsedTabularDataset {
  headers: string[];
  rows: Array<Record<string, string>>;
}

export interface LeadImportPayload {
  tenantId: number;
  actorUserId: number;
  actorRole: string;
  impersonatorUserId: number | null;
  ipAddress: string;
  userAgent: string;
  listId?: number;
  listName: string;
  filename: string;
  defaultCountryCode: string;
  columnMapping?: Record<string, string>;
  csvText?: string;
  fileBase64?: string;
  rows?: Array<{
    fullName?: string;
    phone: string;
    customData?: Record<string, unknown>;
    tags?: string[];
    dnd?: boolean;
  }>;
}

function escapeCsvCell(val: unknown): string {
  const raw = String(val ?? '');
  // Neutralize spreadsheet formula triggers other than leading '+' phone numbers
  const safe = /^[=@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[,"\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

const ALLOWED_UPLOAD_EXTENSIONS = new Set(['.csv', '.xlsx', '.xls', '.xlsm']);
const ALLOWED_UPLOAD_MIMES = new Set([
  'text/csv',
  'application/csv',
  'text/plain',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel.sheet.macroenabled.12',
  'application/octet-stream',
]);

export const MAX_LEAD_UPLOAD_BYTES = Math.max(
  1024 * 1024,
  Number(process.env.MAX_LEAD_UPLOAD_BYTES || 25 * 1024 * 1024)
);

export function validateLeadUploadPayload(params: {
  filename: string;
  mimeType?: string;
  csvText?: string;
  fileBase64?: string;
}): { ok: true } | { ok: false; reason: string } {
  const lower = (params.filename || '').trim().toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  const ext = dotIdx >= 0 ? lower.slice(dotIdx) : '';

  if (!ext || !ALLOWED_UPLOAD_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      reason: 'Unsupported file extension. Only .csv, .xlsx, .xls, or .xlsm files are accepted.',
    };
  }

  if (params.mimeType) {
    const cleanMime = params.mimeType.split(';')[0].trim().toLowerCase();
    if (!ALLOWED_UPLOAD_MIMES.has(cleanMime)) {
      return {
        ok: false,
        reason: 'Unsupported file MIME type. Please upload a valid CSV or Excel spreadsheet.',
      };
    }
  }

  if (params.csvText !== undefined) {
    const bytes = Buffer.byteLength(params.csvText, 'utf8');
    if (bytes > MAX_LEAD_UPLOAD_BYTES) {
      return {
        ok: false,
        reason: `CSV payload exceeds the ${Math.round(MAX_LEAD_UPLOAD_BYTES / (1024 * 1024))} MB upload limit.`,
      };
    }
  }

  if (params.fileBase64 !== undefined) {
    const cleanB64 = params.fileBase64.includes(',')
      ? params.fileBase64.split(',').pop()!
      : params.fileBase64;
    const buf = Buffer.from(cleanB64, 'base64');
    if (buf.length > MAX_LEAD_UPLOAD_BYTES) {
      return {
        ok: false,
        reason: `Uploaded file exceeds the ${Math.round(MAX_LEAD_UPLOAD_BYTES / (1024 * 1024))} MB upload limit.`,
      };
    }
    if ((ext === '.xlsx' || ext === '.xlsm') && (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b)) {
      return {
        ok: false,
        reason: 'Uploaded Excel file failed binary header verification.',
      };
    }
  }

  return { ok: true };
}

/**
 * High-speed RFC-4180 CSV parser capable of 1,00,000+ rows without excessive memory bloat.
 */
export function parseCsvText(input: string): ParsedTabularDataset {
  const text = input.replace(/^\uFEFF/, '');
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) records.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) records.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) records.push(row);
  }

  if (records.length === 0) {
    return { headers: [], rows: [] };
  }

  const headers = records[0].map((h, idx) => h || `column_${idx + 1}`);
  const rows: Array<Record<string, string>> = new Array(Math.max(0, records.length - 1));
  for (let r = 1; r < records.length; r++) {
    const cols = records[r];
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = cols[c] ?? '';
    }
    rows[r - 1] = obj;
  }

  return { headers, rows };
}

function excelCellToString(val: ExcelJS.CellValue): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  if (typeof val === 'object') {
    if ('result' in val && val.result !== undefined) return String(val.result).trim();
    if ('text' in val && typeof val.text === 'string') return val.text.trim();
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((part) => part.text).join('').trim();
    }
    if ('hyperlink' in val && typeof val.hyperlink === 'string') {
      return ('text' in val && val.text ? String(val.text) : val.hyperlink).trim();
    }
  }
  return String(val).trim();
}

export async function parseSpreadsheetBuffer(
  filename: string,
  buffer: Buffer
): Promise<ParsedTabularDataset> {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.xlsx') || lower.endsWith('.xlsm')) {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const sheet = workbook.worksheets[0];
    if (!sheet || sheet.rowCount < 1) {
      return { headers: [], rows: [] };
    }
    const headerRow = sheet.getRow(1);
    const headers: string[] = [];
    headerRow.eachCell({ includeEmpty: false }, (cell, colNum) => {
      headers[colNum - 1] = excelCellToString(cell.value) || `column_${colNum}`;
    });
    const normalizedHeaders = headers.map((h, i) => h || `column_${i + 1}`);
    const rows: Array<Record<string, string>> = [];
    for (let r = 2; r <= sheet.rowCount; r++) {
      const sheetRow = sheet.getRow(r);
      const record: Record<string, string> = {};
      let hasAny = false;
      for (let c = 0; c < normalizedHeaders.length; c++) {
        const val = excelCellToString(sheetRow.getCell(c + 1).value);
        if (val) hasAny = true;
        record[normalizedHeaders[c]] = val;
      }
      if (hasAny) rows.push(record);
    }
    return { headers: normalizedHeaders, rows };
  }

  return parseCsvText(buffer.toString('utf8'));
}

export function autoMatchColumns(
  headers: string[],
  customFields: LeadFieldDefRecord[]
): Record<string, string> {
  const mapping: Record<string, string> = {};
  const usedTargets = new Set<string>();

  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

  for (const h of headers) {
    const n = norm(h);
    if (!usedTargets.has('phone') && ['phone', 'phonenumber', 'mobile', 'mobilenumber', 'contact', 'contactnumber', 'tel', 'whatsapp'].includes(n)) {
      mapping[h] = 'phone';
      usedTargets.add('phone');
      continue;
    }
    if (!usedTargets.has('full_name') && ['fullname', 'name', 'leadname', 'customername', 'candidatename', 'prospect'].includes(n)) {
      mapping[h] = 'full_name';
      usedTargets.add('full_name');
      continue;
    }
    if (!usedTargets.has('tags') && ['tags', 'tag', 'segment', 'labels'].includes(n)) {
      mapping[h] = 'tags';
      usedTargets.add('tags');
      continue;
    }
    if (!usedTargets.has('dnd') && ['dnd', 'donotcall', 'optout', 'suppressed'].includes(n)) {
      mapping[h] = 'dnd';
      usedTargets.add('dnd');
      continue;
    }

    const matchedField = customFields.find(
      (f) => norm(f.fieldKey) === n || norm(f.label) === n
    );
    if (matchedField && !usedTargets.has(matchedField.fieldKey)) {
      mapping[h] = matchedField.fieldKey;
      usedTargets.add(matchedField.fieldKey);
    }
  }

  return mapping;
}

export function validateAndCoerceCustomField(
  def: LeadFieldDefRecord,
  rawVal: unknown
): { ok: true; value: unknown } | { ok: false; category: 'missing_required' | 'invalid_type'; reason: string } {
  const isEmpty =
    rawVal === undefined ||
    rawVal === null ||
    (typeof rawVal === 'string' && rawVal.trim() === '');

  if (isEmpty) {
    if (def.required) {
      return {
        ok: false,
        category: 'missing_required',
        reason: `Missing required field: ${def.label}`,
      };
    }
    return { ok: true, value: undefined };
  }

  const rules = def.validationRulesJson || {};
  const strVal = typeof rawVal === 'string' ? rawVal.trim() : String(rawVal);

  switch (def.fieldType) {
    case 'number': {
      const cleanedNum = strVal.replace(/[,₹$\s]/g, '');
      const num = Number(cleanedNum);
      if (!Number.isFinite(num) || cleanedNum === '') {
        return {
          ok: false,
          category: 'invalid_type',
          reason: `Field '${def.label}' expects a valid number (got '${strVal}')`,
        };
      }
      if (typeof rules.min === 'number' && num < rules.min) {
        return {
          ok: false,
          category: 'invalid_type',
          reason: `Field '${def.label}' must be >= ${rules.min}`,
        };
      }
      if (typeof rules.max === 'number' && num > rules.max) {
        return {
          ok: false,
          category: 'invalid_type',
          reason: `Field '${def.label}' must be <= ${rules.max}`,
        };
      }
      return { ok: true, value: num };
    }

    case 'boolean': {
      if (typeof rawVal === 'boolean') return { ok: true, value: rawVal };
      const low = strVal.toLowerCase();
      if (['true', 'yes', '1', 'y'].includes(low)) return { ok: true, value: true };
      if (['false', 'no', '0', 'n'].includes(low)) return { ok: true, value: false };
      return {
        ok: false,
        category: 'invalid_type',
        reason: `Field '${def.label}' expects boolean yes/no/true/false (got '${strVal}')`,
      };
    }

    case 'date': {
      let isoDate = '';
      if (/^\d{4}-\d{2}-\d{2}$/.test(strVal)) {
        isoDate = strVal;
      } else if (/^(\d{2})[/-](\d{2})[/-](\d{4})$/.test(strVal)) {
        const [, dd, mm, yyyy] = strVal.match(/^(\d{2})[/-](\d{2})[/-](\d{4})$/)!;
        isoDate = `${yyyy}-${mm}-${dd}`;
      } else {
        const parsed = new Date(strVal);
        if (!Number.isNaN(parsed.getTime())) {
          isoDate = parsed.toISOString().slice(0, 10);
        }
      }
      if (!isoDate || Number.isNaN(Date.parse(isoDate))) {
        return {
          ok: false,
          category: 'invalid_type',
          reason: `Field '${def.label}' expects a valid date (YYYY-MM-DD or DD/MM/YYYY)`,
        };
      }
      if (rules.minDate && isoDate < rules.minDate) {
        return {
          ok: false,
          category: 'invalid_type',
          reason: `Field '${def.label}' must be on or after ${rules.minDate}`,
        };
      }
      if (rules.maxDate && isoDate > rules.maxDate) {
        return {
          ok: false,
          category: 'invalid_type',
          reason: `Field '${def.label}' must be on or before ${rules.maxDate}`,
        };
      }
      return { ok: true, value: isoDate };
    }

    case 'choice': {
      const options = def.optionsJson || [];
      if (options.length > 0) {
        const match = options.find((opt) => opt.trim().toLowerCase() === strVal.toLowerCase());
        if (!match) {
          return {
            ok: false,
            category: 'invalid_type',
            reason: `Field '${def.label}' must match allowed choices (${options.join(', ')})`,
          };
        }
        return { ok: true, value: match };
      }
      return { ok: true, value: strVal };
    }

    case 'text':
    default: {
      if (typeof rules.minLength === 'number' && strVal.length < rules.minLength) {
        return {
          ok: false,
          category: 'invalid_type',
          reason: `Field '${def.label}' must be at least ${rules.minLength} characters`,
        };
      }
      if (typeof rules.maxLength === 'number' && strVal.length > rules.maxLength) {
        return {
          ok: false,
          category: 'invalid_type',
          reason: `Field '${def.label}' exceeds max length ${rules.maxLength}`,
        };
      }
      if (rules.pattern && rules.pattern.length <= 120) {
        try {
          const rx = new RegExp(rules.pattern);
          if (!rx.test(strVal)) {
            return {
              ok: false,
              category: 'invalid_type',
              reason: `Field '${def.label}' failed pattern validation`,
            };
          }
        } catch {
          // Ignore malformed regex pattern
        }
      }
      return { ok: true, value: strVal };
    }
  }
}

export async function inspectLeadFile(params: {
  tenantId: number;
  filename: string;
  csvText?: string;
  fileBase64?: string;
}) {
  const fieldDefs = await db
    .select()
    .from(leadFieldDefinitions)
    .where(eq(leadFieldDefinitions.tenantId, params.tenantId));

  let parsed: ParsedTabularDataset;
  if (params.fileBase64) {
    const cleanB64 = params.fileBase64.includes(',') ? params.fileBase64.split(',').pop()! : params.fileBase64;
    const buf = Buffer.from(cleanB64, 'base64');
    parsed = await parseSpreadsheetBuffer(params.filename, buf);
  } else if (params.csvText) {
    parsed = parseCsvText(params.csvText);
  } else {
    parsed = { headers: [], rows: [] };
  }

  const autoMapping = autoMatchColumns(parsed.headers, fieldDefs);
  return {
    headers: parsed.headers,
    totalRows: parsed.rows.length,
    sampleRows: parsed.rows.slice(0, 5),
    autoMapping,
    fields: fieldDefs,
  };
}

function parseBoolTruthy(val: unknown): boolean {
  if (typeof val === 'boolean') return val;
  const low = String(val ?? '').trim().toLowerCase();
  return low === 'true' || low === '1' || low === 'yes' || low === 'y' || low === 'dnd';
}

function parseTagsValue(val: unknown): string[] {
  if (Array.isArray(val)) {
    return Array.from(new Set(val.map((t) => String(t).trim()).filter(Boolean)));
  }
  const str = String(val ?? '').trim();
  if (!str) return [];
  return Array.from(new Set(str.split(/[|;,]/).map((t) => t.trim()).filter(Boolean))).slice(0, 15);
}

const activeQueuePromises = new Map<number, Promise<void>>();

export async function enqueueLeadImportJob(payload: LeadImportPayload) {
  let estimatedTotal = payload.rows?.length || 0;
  let resolvedHeaders: string[] = [];
  let parsedRowsFromFile: Array<Record<string, string>> | null = null;

  if (!payload.rows) {
    if (payload.fileBase64) {
      const cleanB64 = payload.fileBase64.includes(',')
        ? payload.fileBase64.split(',').pop()!
        : payload.fileBase64;
      const parsed = await parseSpreadsheetBuffer(payload.filename, Buffer.from(cleanB64, 'base64'));
      resolvedHeaders = parsed.headers;
      parsedRowsFromFile = parsed.rows;
      estimatedTotal = parsed.rows.length;
    } else if (payload.csvText) {
      const parsed = parseCsvText(payload.csvText);
      resolvedHeaders = parsed.headers;
      parsedRowsFromFile = parsed.rows;
      estimatedTotal = parsed.rows.length;
    }
  }

  const fieldDefs = await db
    .select()
    .from(leadFieldDefinitions)
    .where(eq(leadFieldDefinitions.tenantId, payload.tenantId));

  const effectiveMapping =
    payload.columnMapping && Object.keys(payload.columnMapping).length > 0
      ? payload.columnMapping
      : autoMatchColumns(resolvedHeaders, fieldDefs);

  let targetList;
  if (payload.listId) {
    const [existingList] = await db
      .select()
      .from(leadLists)
      .where(and(eq(leadLists.id, payload.listId), eq(leadLists.tenantId, payload.tenantId)))
      .limit(1);
    targetList = existingList;
  }

  if (!targetList) {
    const [createdList] = await db
      .insert(leadLists)
      .values({
        tenantId: payload.tenantId,
        name: payload.listName,
        sourceFilename: payload.filename,
        totalRows: estimatedTotal,
        status: 'processing',
        createdByUserId: payload.actorUserId,
      })
      .returning();
    targetList = createdList;
  }

  const [job] = await db
    .insert(leadImportJobs)
    .values({
      tenantId: payload.tenantId,
      listId: targetList.id,
      filename: payload.filename,
      totalRows: estimatedTotal,
      processedRows: 0,
      columnMappingJson: effectiveMapping,
      status: 'queued',
    })
    .returning();

  const workPromise = runLeadImportWorker(job.id, targetList.id, {
    ...payload,
    columnMapping: effectiveMapping,
    parsedRowsFromFile,
    fieldDefs,
  });
  activeQueuePromises.set(job.id, workPromise);
  workPromise.finally(() => activeQueuePromises.delete(job.id));

  return { list: targetList, importJob: job };
}

export async function waitForImportJob(jobId: number): Promise<void> {
  const p = activeQueuePromises.get(jobId);
  if (p) await p;
}

async function runLeadImportWorker(
  jobId: number,
  listId: number,
  ctx: LeadImportPayload & {
    parsedRowsFromFile: Array<Record<string, string>> | null;
    fieldDefs: LeadFieldDefRecord[];
  }
): Promise<void> {
  try {
    await db
      .update(leadImportJobs)
      .set({ status: 'processing', startedAt: new Date() })
      .where(eq(leadImportJobs.id, jobId));

    const existingDnc = await db
      .select({ phoneHash: dncOptOuts.phoneHash })
      .from(dncOptOuts)
      .where(eq(dncOptOuts.tenantId, ctx.tenantId));
    const dncSet = new Set(existingDnc.map((d) => d.phoneHash));

    // Also include existing phone hashes within the same list for idempotent list deduplication
    const existingListLeads = await db
      .select({ phoneHash: leads.phoneHash })
      .from(leads)
      .where(and(eq(leads.tenantId, ctx.tenantId), eq(leads.listId, listId)));
    const seenHashes = new Set<string>(existingListLeads.map((l) => l.phoneHash));

    const fieldDefMap = new Map(ctx.fieldDefs.map((f) => [f.fieldKey, f]));

    const sourceRows: Array<{
      fullName: string;
      phone: string;
      customData: Record<string, unknown>;
      tags: string[];
      dnd: boolean;
    }> = [];

    if (ctx.rows) {
      for (const r of ctx.rows) {
        sourceRows.push({
          fullName: r.fullName || '',
          phone: r.phone || '',
          customData: r.customData || {},
          tags: r.tags || [],
          dnd: Boolean(r.dnd),
        });
      }
    } else if (ctx.parsedRowsFromFile) {
      const mapping = ctx.columnMapping || {};
      const reverseMap = new Map<string, string[]>();
      for (const [csvCol, targetKey] of Object.entries(mapping)) {
        if (!targetKey || targetKey === '__ignore__') continue;
        const arr = reverseMap.get(targetKey) || [];
        arr.push(csvCol);
        reverseMap.set(targetKey, arr);
      }

      const pickFirst = (rec: Record<string, string>, keys: string[]): string => {
        for (const k of keys) {
          if (rec[k] !== undefined && rec[k] !== '') return rec[k];
        }
        return '';
      };

      for (const rec of ctx.parsedRowsFromFile) {
        const mappedPhoneCols = reverseMap.get('phone') || ['phone', 'mobile', 'Phone', 'Mobile', 'contact'];
        const mappedNameCols = reverseMap.get('full_name') || ['full_name', 'name', 'Name', 'fullName'];
        const mappedTagsCols = reverseMap.get('tags') || ['tags', 'Tags'];
        const mappedDndCols = reverseMap.get('dnd') || ['dnd', 'DND', 'opt_out'];

        const phone = pickFirst(rec, mappedPhoneCols);
        const fullName = pickFirst(rec, mappedNameCols);
        const tags = parseTagsValue(pickFirst(rec, mappedTagsCols));
        const dnd = parseBoolTruthy(pickFirst(rec, mappedDndCols));

        const customData: Record<string, unknown> = {};
        if (Object.keys(mapping).length > 0) {
          for (const [csvCol, targetKey] of Object.entries(mapping)) {
            if (!targetKey || ['__ignore__', 'phone', 'full_name', 'tags', 'dnd'].includes(targetKey)) {
              continue;
            }
            if (rec[csvCol] !== undefined && rec[csvCol] !== '') {
              customData[targetKey] = rec[csvCol];
            }
          }
        } else {
          for (const [k, v] of Object.entries(rec)) {
            if (!['full_name', 'name', 'Name', 'phone', 'mobile', 'Phone', 'tags', 'dnd'].includes(k) && v !== '') {
              customData[k] = v;
            }
          }
        }

        sourceRows.push({ fullName, phone, customData, tags, dnd });
      }
    }

    const totalRows = sourceRows.length;
    const errorLines: string[] = ['row_number,raw_phone,category,reason'];
    const MAX_STORED_ERROR_LINES = 25000;

    let validRows = 0;
    let duplicateRows = 0;
    let dndSuppressedRows = 0;
    let invalidPhoneRows = 0;
    let missingRequiredRows = 0;
    let invalidTypeRows = 0;
    let errorRows = 0;
    let processedRows = 0;

    const BATCH_SIZE = 1000;
    let insertBuffer: Array<typeof leads.$inferInsert> = [];

    for (let i = 0; i < totalRows; i++) {
      const row = sourceRows[i];
      const rowNum = i + 1;
      processedRows++;

      const e164 = normalizePhoneE164(row.phone, ctx.defaultCountryCode || '+91');
      if (!e164) {
        invalidPhoneRows++;
        errorRows++;
        if (errorLines.length < MAX_STORED_ERROR_LINES) {
          errorLines.push(
            `${rowNum},${escapeCsvCell(row.phone)},invalid_phone,${escapeCsvCell('Invalid E.164 or domestic phone format')}`
          );
        }
        continue;
      }

      // Validate defined custom fields (required + types + constraints)
      let rowFieldError: { category: 'missing_required' | 'invalid_type'; reason: string } | null = null;
      const sanitizedCustomData: Record<string, unknown> = { ...row.customData };

      for (const def of ctx.fieldDefs) {
        const res = validateAndCoerceCustomField(def, row.customData?.[def.fieldKey]);
        if (!res.ok) {
          rowFieldError = { category: res.category, reason: res.reason };
          break;
        }
        if (res.value !== undefined) {
          sanitizedCustomData[def.fieldKey] = res.value;
        }
      }

      if (!rowFieldError) {
        for (const [k, v] of Object.entries(sanitizedCustomData)) {
          const def = fieldDefMap.get(k);
          if (!def && typeof v === 'string') {
            sanitizedCustomData[k] = v.trim();
          }
        }
      }

      if (rowFieldError) {
        if (rowFieldError.category === 'missing_required') missingRequiredRows++;
        else invalidTypeRows++;
        errorRows++;
        if (errorLines.length < MAX_STORED_ERROR_LINES) {
          errorLines.push(
            `${rowNum},${escapeCsvCell(row.phone)},${rowFieldError.category},${escapeCsvCell(rowFieldError.reason)}`
          );
        }
        continue;
      }

      const pHash = hmacPhoneHash(e164);
      if (seenHashes.has(pHash)) {
        duplicateRows++;
        errorRows++;
        if (errorLines.length < MAX_STORED_ERROR_LINES) {
          errorLines.push(
            `${rowNum},${escapeCsvCell(row.phone)},duplicate,${escapeCsvCell('Duplicate phone number in batch or list')}`
          );
        }
        continue;
      }
      seenHashes.add(pHash);

      const isDnc = Boolean(row.dnd) || dncSet.has(pHash);
      if (isDnc) dndSuppressedRows++;
      validRows++;

      insertBuffer.push({
        tenantId: ctx.tenantId,
        listId,
        fullName: row.fullName.trim() || 'Prospect',
        phoneE164Enc: encryptField(e164),
        phoneMasked: maskPhoneNumber(e164),
        phoneHash: pHash,
        customDataJson: sanitizedCustomData,
        tagsJson: row.tags,
        dndFlag: isDnc,
        optOutFlag: false,
        status: isDnc ? 'suppressed' : 'pending',
      });

      if (insertBuffer.length >= BATCH_SIZE) {
        await db.insert(leads).values(insertBuffer);
        insertBuffer = [];
        await db
          .update(leadImportJobs)
          .set({
            totalRows,
            processedRows,
            validRows,
            duplicateRows,
            dndSuppressedRows,
            invalidPhoneRows,
            missingRequiredRows,
            invalidTypeRows,
            errorRows,
          })
          .where(eq(leadImportJobs.id, jobId));
        // Yield event loop so HTTP server stays responsive during 1L+ imports
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }

    if (insertBuffer.length > 0) {
      await db.insert(leads).values(insertBuffer);
      insertBuffer = [];
    }

    const [currentList] = await db
      .select({ validRows: leadLists.validRows, errorRows: leadLists.errorRows, totalRows: leadLists.totalRows })
      .from(leadLists)
      .where(eq(leadLists.id, listId))
      .limit(1);

    const prevValid = ctx.listId ? currentList?.validRows || 0 : 0;
    const prevError = ctx.listId ? currentList?.errorRows || 0 : 0;
    const prevTotal = ctx.listId ? currentList?.totalRows || 0 : 0;

    await db
      .update(leadLists)
      .set({
        totalRows: prevTotal + totalRows,
        validRows: prevValid + validRows,
        errorRows: prevError + errorRows,
        status: 'ready',
      })
      .where(eq(leadLists.id, listId));

    await db
      .update(leadImportJobs)
      .set({
        totalRows,
        processedRows,
        validRows,
        duplicateRows,
        dndSuppressedRows,
        invalidPhoneRows,
        missingRequiredRows,
        invalidTypeRows,
        errorRows,
        status: 'completed',
        errorReportCsv: errorRows > 0 ? errorLines.join('\n') : null,
        completedAt: new Date(),
      })
      .where(eq(leadImportJobs.id, jobId));

    await recordAuditLog({
      actorUserId: ctx.actorUserId,
      actorRole: ctx.actorRole,
      impersonatorUserId: ctx.impersonatorUserId,
      tenantId: ctx.tenantId,
      action: 'LEADS_BATCH_IMPORTED',
      resourceType: 'lead_list',
      resourceId: listId,
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
      before: null,
      after: {
        jobId,
        listId,
        totalRows,
        validRows,
        duplicateRows,
        dndSuppressedRows,
        invalidPhoneRows,
        missingRequiredRows,
        invalidTypeRows,
        errorRows,
      },
      metadata: { filename: ctx.filename },
    });
  } catch (err) {
    console.error('Lead import worker error:', err);
    await db
      .update(leadImportJobs)
      .set({
        status: 'failed',
        errorMessage: 'Import processing encountered an error.',
        completedAt: new Date(),
      })
      .where(eq(leadImportJobs.id, jobId));
    await db.update(leadLists).set({ status: 'failed' }).where(eq(leadLists.id, listId));
  }
}
