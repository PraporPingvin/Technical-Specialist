import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parse } from "csv-parse/sync";
import pg from "pg";
import { loadCompanies, type Company } from "./import-companies.ts";

const { Client } = pg;

const EXPECTED_COLUMNS = [
  "id",
  "name",
  "category",
  "city",
  "address",
  "rating",
  "reviews_count",
  "site",
  "phone",
] as const;

type RawReviewRow = Record<(typeof EXPECTED_COLUMNS)[number], string>;

export type ReviewIssue = {
  code: string;
  severity: "warning" | "error";
  message: string;
};

export type AnalysedReviewRow = {
  rowNumber: number;
  raw: RawReviewRow;
  company: Company | null;
  issues: ReviewIssue[];
  status: "accepted" | "duplicate" | "empty" | "rejected";
  alreadyInBase: boolean;
};

export type ReviewAnalysis = {
  rows: AnalysedReviewRow[];
  acceptedCompanies: Company[];
  stats: {
    rowsRead: number;
    emptyRows: number;
    duplicateRows: number;
    uniqueNonEmptyIds: number;
    rejectedRows: number;
    acceptedRows: number;
    alreadyInBase: number;
    newCompanies: number;
  };
  issueCounts: Record<string, number>;
};

const CITY_ALIASES = new Map<string, string>([
  ["Moscow", "Москва"],
  ["москва", "Москва"],
  ["Санкат-Петербург", "Санкт-Петербург"],
  ["РњРѕСЃРєРІР°", "Москва"],
  ["РЎР°РЅРєС‚-РџРµС‚РµСЂР±СѓСЂРі", "Санкт-Петербург"],
]);

function addIssue(
  issues: ReviewIssue[],
  code: string,
  severity: ReviewIssue["severity"],
  message: string,
): void {
  issues.push({ code, severity, message });
}

function isEmptyRow(row: RawReviewRow): boolean {
  return EXPECTED_COLUMNS.every((column) => row[column].trim() === "");
}

function normalizeRequired(
  value: string,
  field: string,
  issues: ReviewIssue[],
): string {
  const normalized = value.trim();
  if (!normalized) {
    addIssue(issues, `missing_${field}`, "error", `Поле ${field} обязательно.`);
  }
  return normalized;
}

function normalizeCity(value: string, issues: ReviewIssue[]): string {
  const trimmed = value.trim();
  const mapped = CITY_ALIASES.get(trimmed) ?? trimmed;
  if (mapped !== value) {
    addIssue(issues, "city_normalized", "warning", `Город «${value}» нормализован до «${mapped}».`);
  }
  return mapped;
}

function normalizeRating(value: string, issues: ReviewIssue[]): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.toUpperCase() === "N/A") {
    addIssue(issues, "rating_na", "warning", "Рейтинг N/A заменён на NULL.");
    return null;
  }

  const normalized = trimmed.replace(",", ".");
  if (normalized !== trimmed) {
    addIssue(issues, "rating_decimal_comma", "warning", `Рейтинг ${trimmed} преобразован в ${normalized}.`);
  }
  const rating = Number(normalized);
  if (!Number.isFinite(rating) || rating < 0 || rating > 5) {
    addIssue(issues, "invalid_rating", "error", `Недопустимый рейтинг: «${value}».`);
    return null;
  }
  return rating;
}

function normalizeReviewsCount(value: string, issues: ReviewIssue[]): number {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    addIssue(issues, "invalid_reviews_count", "error", `Недопустимое число отзывов: «${value}».`);
    return 0;
  }
  return Number(trimmed);
}

function normalizeSite(value: string, issues: ReviewIssue[]): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.toLowerCase() === "нет сайта") {
    addIssue(issues, "site_text_null", "warning", "Значение «нет сайта» заменено на NULL.");
    return null;
  }

  const normalized = trimmed.startsWith("htp://") ? `http://${trimmed.slice(6)}` : trimmed;
  if (normalized !== trimmed) {
    addIssue(issues, "site_scheme_fixed", "warning", `Схема сайта исправлена: «${trimmed}» → «${normalized}».`);
  }
  try {
    const url = new URL(normalized);
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("unsupported protocol");
    return url.href.replace(/\/$/, "");
  } catch {
    addIssue(issues, "invalid_site", "warning", `Некорректный сайт «${value}» заменён на NULL.`);
    return null;
  }
}

function normalizePhone(value: string, issues: ReviewIssue[]): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!/^\+7 \(\d{3}\) \d{3}-\d{2}-\d{2}$/.test(trimmed)) {
    addIssue(issues, "invalid_phone", "warning", `Некорректный телефон «${value}» заменён на NULL.`);
    return null;
  }
  return trimmed;
}

function companySignature(company: Company): string {
  return JSON.stringify(company);
}

function parseRows(csvText: string): RawReviewRow[] {
  const rows = parse(csvText, {
    bom: true,
    columns: true,
    skip_empty_lines: false,
    relax_column_count: false,
  }) as RawReviewRow[];

  if (rows.length === 0) throw new Error("review.csv не содержит строк данных.");
  const columns = Object.keys(rows[0]);
  if (columns.length !== EXPECTED_COLUMNS.length ||
      EXPECTED_COLUMNS.some((column, index) => columns[index] !== column)) {
    throw new Error(`Неожиданные колонки CSV: ${columns.join(", ")}`);
  }
  return rows;
}

export function analyseReviewCsv(csvText: string, baseCompanies: Company[]): ReviewAnalysis {
  const rawRows = parseRows(csvText);
  const baseById = new Map(baseCompanies.map((company) => [company.id, company]));
  const seenById = new Map<string, string>();
  const rows: AnalysedReviewRow[] = [];

  for (const [index, raw] of rawRows.entries()) {
    const rowNumber = index + 2;
    const issues: ReviewIssue[] = [];

    if (isEmptyRow(raw)) {
      rows.push({ rowNumber, raw, company: null, issues, status: "empty", alreadyInBase: false });
      continue;
    }

    const id = normalizeRequired(raw.id, "id", issues);
    if (id && !/^c_\d{6}$/.test(id)) {
      addIssue(issues, "invalid_id", "error", `ID «${id}» не соответствует формату c_XXXXXX.`);
    }
    if (/^c_900\d{3}$/.test(id)) {
      addIssue(issues, "unexpected_id_range", "warning", `ID «${id}» находится вне основной последовательности выгрузки.`);
    }

    const rawSignature = JSON.stringify(raw);
    const seenSignature = seenById.get(id);
    if (seenSignature !== undefined) {
      if (seenSignature !== rawSignature) {
        addIssue(issues, "conflicting_duplicate", "error", `Повторный ID «${id}» содержит другие данные.`);
        rows.push({ rowNumber, raw, company: null, issues, status: "rejected", alreadyInBase: baseById.has(id) });
      } else {
        addIssue(issues, "exact_duplicate", "warning", `Точный дубль ID «${id}» пропущен.`);
        rows.push({ rowNumber, raw, company: null, issues, status: "duplicate", alreadyInBase: baseById.has(id) });
      }
      continue;
    }
    seenById.set(id, rawSignature);

    const shiftedColumns = raw.address.trim() === "" &&
      /^((ул\.|пр\.|просп\.)\s)/i.test(raw.city.trim());
    if (shiftedColumns) {
      addIssue(issues, "shifted_columns", "error", "Колонки category/city/address сдвинуты; исходную категорию восстановить нельзя.");
    }

    const company: Company = {
      id,
      name: normalizeRequired(raw.name, "name", issues),
      category: normalizeRequired(raw.category, "category", issues),
      city: normalizeRequired(normalizeCity(raw.city, issues), "city", issues),
      address: normalizeRequired(raw.address, "address", issues),
      rating: normalizeRating(raw.rating, issues),
      reviewsCount: normalizeReviewsCount(raw.reviews_count, issues),
      site: normalizeSite(raw.site, issues),
      phone: normalizePhone(raw.phone, issues),
    };

    const alreadyInBase = baseById.has(id);
    const baseCompany = baseById.get(id);
    if (baseCompany && companySignature(baseCompany) === companySignature(company)) {
      addIssue(issues, "already_in_base", "warning", `Компания «${id}» уже присутствует в JSON без изменений.`);
    }

    const status = issues.some(({ severity }) => severity === "error") ? "rejected" : "accepted";
    rows.push({ rowNumber, raw, company: status === "accepted" ? company : null, issues, status, alreadyInBase });
  }

  const acceptedRows = rows.filter(({ status }) => status === "accepted");
  const acceptedCompanies = acceptedRows.flatMap(({ company }) => company ? [company] : []);
  const uniqueNonEmptyIds = new Set(rows.filter(({ status }) => status !== "empty").map(({ raw }) => raw.id)).size;
  const issueCounts: Record<string, number> = {};
  for (const row of rows) {
    for (const issue of row.issues) issueCounts[issue.code] = (issueCounts[issue.code] ?? 0) + 1;
  }

  const alreadyInBase = acceptedRows.filter((row) => row.alreadyInBase).length;
  return {
    rows,
    acceptedCompanies,
    stats: {
      rowsRead: rows.length,
      emptyRows: rows.filter(({ status }) => status === "empty").length,
      duplicateRows: rows.filter(({ status }) => status === "duplicate").length,
      uniqueNonEmptyIds,
      rejectedRows: rows.filter(({ status }) => status === "rejected").length,
      acceptedRows: acceptedRows.length,
      alreadyInBase,
      newCompanies: acceptedRows.length - alreadyInBase,
    },
    issueCounts,
  };
}

async function importCompanies(companies: Company[], databaseUrl: string): Promise<{ before: number; after: number }> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const beforeResult = await client.query<{ count: string }>("SELECT COUNT(*) AS count FROM companies");
    await client.query("BEGIN");
    const sql = `
      INSERT INTO companies (
        id, name, category, city, address, rating, reviews_count, site, phone
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        category = EXCLUDED.category,
        city = EXCLUDED.city,
        address = EXCLUDED.address,
        rating = EXCLUDED.rating,
        reviews_count = EXCLUDED.reviews_count,
        site = EXCLUDED.site,
        phone = EXCLUDED.phone,
        updated_at = now()
    `;
    for (const company of companies) {
      await client.query(sql, [
        company.id,
        company.name,
        company.category,
        company.city,
        company.address,
        company.rating,
        company.reviewsCount,
        company.site,
        company.phone,
      ]);
    }
    await client.query("COMMIT");
    const afterResult = await client.query<{ count: string }>("SELECT COUNT(*) AS count FROM companies");
    return {
      before: Number(beforeResult.rows[0]?.count ?? 0),
      after: Number(afterResult.rows[0]?.count ?? 0),
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

async function main(): Promise<void> {
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const dataDirectory = path.resolve(process.env.DATA_DIR ?? path.join(projectRoot, "data", "raw"));
  const csvPath = path.resolve(process.env.REVIEW_CSV ?? path.join(dataDirectory, "review.csv"));
  const base = await loadCompanies(dataDirectory);
  const analysis = analyseReviewCsv(await readFile(csvPath, "utf8"), base.companies);
  const { stats } = analysis;

  console.log(`Read ${stats.rowsRead} CSV rows.`);
  console.log(`Accepted ${stats.acceptedRows}: ${stats.newCompanies} new and ${stats.alreadyInBase} already in the JSON base.`);
  console.log(`Skipped ${stats.emptyRows} empty rows and ${stats.duplicateRows} exact duplicates.`);
  console.log(`Rejected ${stats.rejectedRows} rows with critical errors.`);

  if (process.argv.includes("--dry-run")) {
    console.log("Dry run complete; the database was not changed.");
    return;
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required for review.csv import.");
  const result = await importCompanies(analysis.acceptedCompanies, databaseUrl);
  console.log(`Companies in PostgreSQL: ${result.before} before, ${result.after} after.`);
}

const isEntryPoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntryPoint) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
