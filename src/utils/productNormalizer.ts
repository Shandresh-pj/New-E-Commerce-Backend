import { ApiError } from "../exceptions/ApiError";

export function isBlankOrNullishToken(val: any): boolean {
  if (val === undefined || val === null) return true;
  if (typeof val === "string") {
    const trimmed = val.trim().toLowerCase();
    return trimmed === "" || trimmed === "null" || trimmed === "undefined";
  }
  return false;
}

export function isUnsetToken(val: any): boolean {
  return (
    val === undefined ||
    (typeof val === "string" && val.trim().toLowerCase() === "undefined")
  );
}

export function isExplicitNullOrEmpty(val: any): boolean {
  if (val === null) return true;
  if (typeof val === "string") {
    const trimmed = val.trim().toLowerCase();
    return trimmed === "" || trimmed === "null";
  }
  return false;
}

export function parsePositiveIntId(raw: any, label = "ID"): number {
  const str = raw !== undefined && raw !== null ? String(raw).trim() : "";
  if (!/^\d+$/.test(str)) {
    throw new ApiError(400, `Invalid ${label}`);
  }
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw new ApiError(400, `Invalid ${label}`);
  }
  return num;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

/**
 * Normalizes date strings from YYYY-MM-DD, YYYY/MM/DD, DD-MM-YYYY, DD/MM/YYYY,
 * or ISO timestamps into canonical YYYY-MM-DD for PostgreSQL/MySQL DATE columns.
 */
export function normalizeProductDate(
  raw: any,
  fieldName: string
): string | null | undefined {
  if (isUnsetToken(raw)) return undefined;
  if (isExplicitNullOrEmpty(raw)) return null;

  const s = String(raw).trim();

  // ISO datetime prefix e.g. 2026-06-12T00:00:00.000Z
  const isoPrefixMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})T/);
  if (isoPrefixMatch) {
    const [, yStr, mStr, dStr] = isoPrefixMatch;
    const y = Number(yStr);
    const m = Number(mStr);
    const d = Number(dStr);
    if (isValidCalendarDate(y, m, d)) {
      return `${yStr}-${mStr}-${dStr}`;
    }
    throw new ApiError(422, "Validation Failed", {
      [fieldName]: [`${fieldName} must be a valid calendar date`],
    });
  }

  // YYYY-MM-DD or YYYY/MM/DD
  const ymdMatch = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (ymdMatch) {
    const y = Number(ymdMatch[1]);
    const m = Number(ymdMatch[2]);
    const d = Number(ymdMatch[3]);
    if (isValidCalendarDate(y, m, d)) {
      return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    }
    throw new ApiError(422, "Validation Failed", {
      [fieldName]: [`${fieldName} must be a valid calendar date`],
    });
  }

  // DD-MM-YYYY or DD/MM/YYYY
  const dmyMatch = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (dmyMatch) {
    const d = Number(dmyMatch[1]);
    const m = Number(dmyMatch[2]);
    const y = Number(dmyMatch[3]);
    if (isValidCalendarDate(y, m, d)) {
      return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    }
    throw new ApiError(422, "Validation Failed", {
      [fieldName]: [`${fieldName} must be a valid calendar date`],
    });
  }

  throw new ApiError(422, "Validation Failed", {
    [fieldName]: [`${fieldName} must be a valid date in YYYY-MM-DD or DD-MM-YYYY format`],
  });
}

export function normalizeEnumValue<T extends string>(
  raw: any,
  enumValues: readonly T[],
  aliases?: Record<string, T>
): T | string | undefined {
  if (isBlankOrNullishToken(raw)) return undefined;
  const trimmed = String(raw).trim();
  const lower = trimmed.toLowerCase();

  if (aliases && aliases[lower] !== undefined) {
    return aliases[lower];
  }

  const matched = enumValues.find((v) => v.toLowerCase() === lower);
  return matched ?? trimmed;
}

export function normalizeUnitCategory(raw: any): string {
  if (isBlankOrNullishToken(raw)) return "COUNT";
  return String(raw).trim().toUpperCase();
}

export function parseBooleanFlag(raw: any, defaultValue: boolean): any {
  if (raw === undefined || raw === null || raw === "") return defaultValue;
  if (typeof raw === "boolean") return raw;
  if (raw === 1 || raw === "1" || String(raw).toLowerCase() === "true") return true;
  if (raw === 0 || raw === "0" || String(raw).toLowerCase() === "false") return false;
  return raw;
}

/**
 * Minimal RFC-4180 CSV parser supporting quoted fields, embedded commas, and escaped quotes.
 */
export function parseCsvRecords(csvText: string): Record<string, string>[] {
  const clean = csvText.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" && next === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i++;
    } else if (ch === "\n" || ch === "\r") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  const nonEmptyRows = rows.filter((r) => r.some((v) => v.trim() !== ""));
  if (nonEmptyRows.length < 2) return [];

  const headers = nonEmptyRows[0].map((h) =>
    h.trim().toLowerCase().replace(/\s+/g, "_")
  );

  return nonEmptyRows.slice(1).map((values) => {
    const record: Record<string, string> = {};
    headers.forEach((header, idx) => {
      if (header) {
        record[header] = (values[idx] ?? "").trim();
      }
    });
    return record;
  });
}
