export const EXPECTED_HEADER = "customer_name,order_date,product_name,quantity";
export const MAX_CSV_BYTES = 65_536;
export const MAX_CSV_ROWS = 200;
export const IMPORT_BATCH_SIZE = 50;

export type CsvRow = {
  rowNumber: number;
  customer_name: string;
  order_date: string;
  product_name: string;
  quantity: string;
};

export type ParsedCsv =
  | { ok: true; rows: CsvRow[] }
  | { ok: false; error: string };

function parseLine(line: string): string[] {
  const out: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === ",") {
      out.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  out.push(current);
  return out.map((cell) => cell.trim());
}

export function parseOrderImportCsv(text: string): ParsedCsv {
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > MAX_CSV_BYTES) {
    return { ok: false, error: `CSV is too large (${bytes} bytes). The limit is ${MAX_CSV_BYTES} bytes.` };
  }
  const normalized = text.replace(/^\uFEFF/, "").trim();
  if (!normalized) return { ok: false, error: "CSV is empty." };
  const lines = normalized.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) return { ok: false, error: "CSV is empty." };
  const header = lines[0].replace(/^\uFEFF/, "").trim();
  if (header !== EXPECTED_HEADER) {
    return {
      ok: false,
      error: `CSV header must be exactly: ${EXPECTED_HEADER}`,
    };
  }
  const dataLines = lines.slice(1);
  if (dataLines.length > MAX_CSV_ROWS) {
    return { ok: false, error: `CSV has too many rows (${dataLines.length}). The limit is ${MAX_CSV_ROWS} data rows.` };
  }
  const rows: CsvRow[] = [];
  for (let index = 0; index < dataLines.length; index++) {
    const cells = parseLine(dataLines[index]);
    if (cells.length !== 4) {
      return { ok: false, error: `Row ${index + 2} does not have four columns.` };
    }
    rows.push({
      rowNumber: index + 2,
      customer_name: cells[0],
      order_date: cells[1],
      product_name: cells[2],
      quantity: cells[3],
    });
  }
  return { ok: true, rows };
}

export function chunkRows<T>(rows: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < rows.length; i += size) chunks.push(rows.slice(i, i + size));
  return chunks;
}