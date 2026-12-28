import 'server-only';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import {inflateRawSync} from 'node:zlib';
import {AppError} from './db';

export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 16 * 1024 * 1024;

export async function readWorkbookForm(request: Request): Promise<FormData> {
  const limit = MAX_IMPORT_BYTES + 16384;
  const reader = request.body?.getReader();
  if (!reader) throw new AppError(400, 'Select an Excel file.');
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel().catch(() => {});
        throw new AppError(413, 'Excel files must be 2 MB or smaller.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return await new Response(Buffer.concat(chunks), {
      headers: {'Content-Type': request.headers.get('Content-Type') || ''},
    }).formData();
  } catch {
    throw new AppError(400, 'Invalid Excel upload.');
  }
}

export async function readImportWorkbook(bytes: ArrayBuffer): Promise<ExcelJS.Workbook> {
  if (bytes.byteLength > MAX_IMPORT_BYTES) throw new AppError(413, 'Excel files must be 2 MB or smaller.');
  const zip = Buffer.from(bytes);
  const invalid = () => new AppError(400, 'Invalid or unsupported Excel file. Save it as .xlsx and try again.');

  // Validate ZIP members before ExcelJS expands the workbook. Checking actual
  // inflated lengths also prevents a forged central-directory size from bypassing the limit.
  try {
    let end = zip.length - 22;
    while (end >= Math.max(0, zip.length - 65557) &&
      (zip.readUInt32LE(end) !== 0x06054b50 || end + 22 + zip.readUInt16LE(end + 20) !== zip.length)) end--;
    if (end < 0 || end < zip.length - 65557) throw invalid();
    const count = zip.readUInt16LE(end + 10);
    let offset = zip.readUInt32LE(end + 16);
    const start = offset;
    if (zip.readUInt16LE(end + 4) || zip.readUInt16LE(end + 6) ||
        count !== zip.readUInt16LE(end + 8) || count < 1 || count > 256 ||
        start + zip.readUInt32LE(end + 12) !== end) throw invalid();
    let expanded = 0;
    const names = new Set<string>();
    for (let i = 0; i < count; i++) {
      if (offset + 46 > end || zip.readUInt32LE(offset) !== 0x02014b50) throw invalid();
      const flags = zip.readUInt16LE(offset + 8);
      const method = zip.readUInt16LE(offset + 10);
      const compressed = zip.readUInt32LE(offset + 20);
      const declared = zip.readUInt32LE(offset + 24);
      const nameLength = zip.readUInt16LE(offset + 28);
      const local = zip.readUInt32LE(offset + 42);
      const name = zip.toString('utf8', offset + 46, offset + 46 + nameLength);
      offset += 46 + nameLength + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32);
      if (offset > end || !name || name.startsWith('/') || name.includes('\\') ||
          name.split('/').includes('..') || names.has(name) || (flags & 1) ||
          (method !== 0 && method !== 8) || local + 30 > start ||
          zip.readUInt32LE(local) !== 0x04034b50) throw invalid();
      names.add(name);
      if (expanded + declared > MAX_EXPANDED_BYTES) throw new AppError(413, 'Excel file expands beyond the supported size.');
      const dataStart = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      if (dataStart + compressed > start) throw invalid();
      const data = zip.subarray(dataStart, dataStart + compressed);
      const length = method === 0 ? data.length : inflateRawSync(data, {maxOutputLength: Math.max(1, declared)}).length;
      if (length !== declared) throw invalid();
      expanded += length;
    }
    if (offset !== end || !names.has('[Content_Types].xml') || !names.has('xl/workbook.xml')) throw invalid();
    // Some valid exporters use an explicit prefix for the spreadsheet namespace.
    // ExcelJS does not recognise their root elements (for example x:workbook).
    // Normalise only these known spreadsheet parts after ZIP safety validation.
    const archive = await JSZip.loadAsync(zip);
    let normalized = false;
    for (const name of names) {
      if (!/^xl\/(?:workbook|styles|sharedStrings)\.xml$/.test(name) && !/^xl\/worksheets\/[^/]+\.xml$/.test(name)) continue;
      const entry = archive.file(name);
      if (!entry) continue;
      const xml = await entry.async('string');
      const root = xml.match(/<(\w+):(workbook|worksheet|styleSheet|sst)\b([^>]*)>/);
      if (!root || /\sxmlns\s*=/.test(root[3])) continue;
      const prefix = root[1];
      const declaration = new RegExp(`xmlns:${prefix}=(['"])http://schemas\\.openxmlformats\\.org/spreadsheetml/2006/main\\1`);
      if (!declaration.test(root[3])) continue;
      archive.file(name, xml.replace(new RegExp(`(<\\/?)${prefix}:`, 'g'), '$1')
        .replace(declaration, 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'));
      normalized = true;
    }
    const workbook = new ExcelJS.Workbook();
    const compatible = normalized ? await archive.generateAsync({type: 'nodebuffer', compression: 'DEFLATE'}) : zip;
    await workbook.xlsx.load(new Uint8Array(compatible).buffer);
    return workbook;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw invalid();
  }
}
