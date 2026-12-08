import type { GamesMapCompany, JobListing } from '../types/job';

function escapeCsvCell(value: string): string {
  const cleaned = (value || '').replace(/\r?\n/g, ' ').trim();
  const safe = /^[=+\-@\t\r]/.test(cleaned) ? `'${cleaned}` : cleaned;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function formatWhereToApply(job: JobListing): string {
  const email = (job.applyEmail || '').trim();
  const link = (job.applyLink || '').trim();
  if (email && link) return `${email} | ${link}`;
  return email || link || job.website;
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function downloadJobsCsv(jobs: JobListing[]): void {
  const headers = [
    'Company Name',
    'Website',
    'Job Name',
    'Apply Email',
    'Apply Link',
    'Where to Apply (Email / Link)',
    'Location',
    'Language & Student Fit',
    'Job Details',
  ];

  const rows = jobs.map((job) =>
    [
      escapeCsvCell(job.companyName),
      escapeCsvCell(job.website),
      escapeCsvCell(job.jobName),
      escapeCsvCell(job.applyEmail),
      escapeCsvCell(job.applyLink),
      escapeCsvCell(formatWhereToApply(job)),
      escapeCsvCell(job.location),
      escapeCsvCell(job.languageFit),
      escapeCsvCell(job.jobDetails),
    ].join(',')
  );

  const csvContent = '\uFEFF' + [headers.map(escapeCsvCell).join(','), ...rows].join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  triggerBlobDownload(blob, `scoutsheet-jobs-${new Date().toISOString().slice(0, 10)}.csv`);
}

function cleanCellText(value: string): string {
  const cleaned = (value || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF]/g, ' ')
    .replace(/\r?\n/g, ' ')
    .trim();
  return /^[=+\-@\t\r]/.test(cleaned) ? `'${cleaned}` : cleaned;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colLetters(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32Bytes(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

const VALID_DOS_TIME = 0x0000;
const VALID_DOS_DATE = 0x5c21;

function createStoredZip(files: Array<{ name: string; content: string }>): Blob {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const data = encoder.encode(file.content);
    const crc = crc32Bytes(data);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, VALID_DOS_TIME, true);
    lv.setUint16(12, VALID_DOS_DATE, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, data);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, VALID_DOS_TIME, true);
    cv.setUint16(14, VALID_DOS_DATE, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + data.length;
  }

  const centralDir = concatUint8Arrays(centralParts);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralDir.length, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const bytes = concatUint8Arrays([...localParts, centralDir, eocd]);
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return new Blob([copy.buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

function buildGenericXlsxBlob(
  headers: string[],
  dataRows: string[][],
  widths: number[],
  sheetName = 'Sheet1'
): Blob {
  const rows: string[][] = [headers, ...dataRows];
  const sharedStrings: string[] = [];
  const sharedIndex = new Map<string, number>();
  let totalRefs = 0;

  const intern = (val: string): number => {
    totalRefs += 1;
    const hit = sharedIndex.get(val);
    if (hit !== undefined) return hit;
    const idx = sharedStrings.length;
    sharedStrings.push(val);
    sharedIndex.set(val, idx);
    return idx;
  };

  const colsXml = widths
    .map((w, idx) => `<col min="${idx + 1}" max="${idx + 1}" width="${w}" customWidth="1"/>`)
    .join('');

  const sheetRowsXml = rows
    .map((cells, rowIdx) => {
      const rNum = rowIdx + 1;
      const styleId = rowIdx === 0 ? '1' : '2';
      const cellsXml = cells
        .map((val, colIdx) => {
          const sIdx = intern(cleanCellText(val));
          return `<c r="${colLetters(colIdx)}${rNum}" t="s" s="${styleId}"><v>${sIdx}</v></c>`;
        })
        .join('');
      const rowAttrs = rowIdx === 0 ? `r="1" ht="24" customHeight="1"` : `r="${rNum}"`;
      return `<row ${rowAttrs}>${cellsXml}</row>`;
    })
    .join('');

  const lastRow = Math.max(1, rows.length);
  const lastCol = colLetters(Math.max(0, headers.length - 1));

  const sharedStringsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${totalRefs}" uniqueCount="${sharedStrings.length}">` +
    sharedStrings.map((s) => `<si><t xml:space="preserve">${escapeXml(s)}</t></si>`).join('') +
    `</sst>`;

  const sheetXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<dimension ref="A1:${lastCol}${lastRow}"/>` +
    `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="15"/>` +
    `<cols>${colsXml}</cols>` +
    `<sheetData>${sheetRowsXml}</sheetData>` +
    `<autoFilter ref="A1:${lastCol}${lastRow}"/>` +
    `</worksheet>`;

  const stylesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<fonts count="2">` +
    `<font><sz val="11"/><name val="Calibri"/><color rgb="FF0F172A"/></font>` +
    `<font><b/><sz val="11"/><name val="Calibri"/><color rgb="FFFFFFFF"/></font>` +
    `</fonts>` +
    `<fills count="3">` +
    `<fill><patternFill patternType="none"/></fill>` +
    `<fill><patternFill patternType="gray125"/></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="FF0F172A"/></patternFill></fill>` +
    `</fills>` +
    `<borders count="2">` +
    `<border><left/><right/><top/><bottom/><diagonal/></border>` +
    `<border><left/><right/><top/><bottom style="thin"><color rgb="FFE2E8F0"/></bottom><diagonal/></border>` +
    `</borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="3">` +
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
    `<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" horizontal="left"/></xf>` +
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>` +
    `</cellXfs>` +
    `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
    `</styleSheet>`;

  return createStoredZip([
    {
      name: '[Content_Types].xml',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Types xmlns="http://schemas.openxmlformats.org/package/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
        `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
        `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
        `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>` +
        `</Types>`,
    },
    {
      name: '_rels/.rels',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
        `</Relationships>`,
    },
    {
      name: 'xl/workbook.xml',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/relationships">` +
        `<sheets><sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
        `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
        `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>` +
        `</Relationships>`,
    },
    { name: 'xl/styles.xml', content: stylesXml },
    { name: 'xl/sharedStrings.xml', content: sharedStringsXml },
    { name: 'xl/worksheets/sheet1.xml', content: sheetXml },
  ]);
}

export function buildClientXlsxBlob(jobs: JobListing[]): Blob {
  return buildGenericXlsxBlob(
    [
      'Company Name',
      'Website',
      'Job Name',
      'Apply Email',
      'Apply Link',
      'Where to Apply (Email / Link)',
      'Location',
      'Language & Student Fit',
      'Job Details',
    ],
    jobs.map((job) => [
      job.companyName || '',
      job.website || '',
      job.jobName || '',
      job.applyEmail || '',
      job.applyLink || '',
      formatWhereToApply(job),
      job.location || '',
      job.languageFit || '',
      job.jobDetails || '',
    ]),
    [24, 28, 34, 28, 42, 46, 20, 22, 58],
    'Jobs'
  );
}

export function downloadGamesMapDirectoryXlsx(companies: GamesMapCompany[]): void {
  const blob = buildGenericXlsxBlob(
    [
      'Company Name',
      'Website',
      'Career / Job Page',
      'Scan Target URL',
      'Email',
      'City',
      'State',
      'Category',
    ],
    companies.map((c) => [
      c.name,
      c.website,
      c.careerUrl,
      c.scanUrl,
      c.email,
      c.city,
      c.state,
      c.category,
    ]),
    [28, 34, 42, 42, 28, 18, 20, 24],
    'GamesMap_Companies'
  );
  triggerBlobDownload(
    blob,
    `gamesmap-de-companies-${new Date().toISOString().slice(0, 10)}.xlsx`
  );
}

export async function downloadJobsXlsx(jobs: JobListing[]): Promise<void> {
  const filename = `scoutsheet-jobs-${new Date().toISOString().slice(0, 10)}.xlsx`;
  try {
    const response = await fetch('/api/export/xlsx', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, application/json',
      },
      body: JSON.stringify({ jobs }),
    });

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (
      response.ok &&
      (contentType.includes('spreadsheetml') || contentType.includes('octet-stream'))
    ) {
      const buf = await response.arrayBuffer();
      const bytes = new Uint8Array(buf);
      if (bytes.length > 500 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
        triggerBlobDownload(
          new Blob([bytes], {
            type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          }),
          filename
        );
        return;
      }
    }
  } catch {
    // Fall back to direct client-side OpenXML generation below
  }

  const fallbackBlob = buildClientXlsxBlob(jobs);
  triggerBlobDownload(fallbackBlob, filename);
}
