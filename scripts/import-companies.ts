import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import pg from "pg";

const { Client } = pg;

export type Company = {
  id: string;
  name: string;
  category: string;
  city: string;
  address: string;
  rating: number | null;
  reviewsCount: number;
  site: string | null;
  phone: string | null;
};

type ApiPage = {
  page: number;
  per_page: number;
  total: number;
  items: unknown[];
};

export type LoadResult = {
  companies: Company[];
  filesRead: number;
  recordsRead: number;
  duplicatesRemoved: number;
};

function assertRecord(value: unknown, context: string): asserts value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${context}: expected an object`);
  }
}

function requiredString(value: unknown, field: string, context: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${context}: ${field} must be a non-empty string`);
  }
  return value.trim();
}

function nullableString(value: unknown, field: string, context: string): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") {
    throw new Error(`${context}: ${field} must be a string or null`);
  }
  return value.trim() || null;
}

function companyFromUnknown(value: unknown, context: string): Company {
  assertRecord(value, context);

  const rating = value.rating;
  const reviewsCount = value.reviews_count;
  if (rating !== null &&
      (typeof rating !== "number" || !Number.isFinite(rating) || rating < 0 || rating > 5)) {
    throw new Error(`${context}: rating must be null or a number between 0 and 5`);
  }
  if (!Number.isInteger(reviewsCount) || (reviewsCount as number) < 0) {
    throw new Error(`${context}: reviews_count must be a non-negative integer`);
  }

  return {
    id: requiredString(value.id, "id", context),
    name: requiredString(value.name, "name", context),
    category: requiredString(value.category, "category", context),
    city: requiredString(value.city, "city", context),
    address: requiredString(value.address, "address", context),
    rating,
    reviewsCount: reviewsCount as number,
    site: nullableString(value.site, "site", context),
    phone: nullableString(value.phone, "phone", context),
  };
}

function parsePage(value: unknown, filename: string): ApiPage {
  assertRecord(value, filename);
  if (!Number.isInteger(value.page) || !Number.isInteger(value.per_page) ||
      !Number.isInteger(value.total) || !Array.isArray(value.items)) {
    throw new Error(`${filename}: invalid page metadata`);
  }
  return value as unknown as ApiPage;
}

export async function loadCompanies(dataDirectory: string): Promise<LoadResult> {
  const filenames = (await readdir(dataDirectory))
    .filter((name) => /^page_\d{3}\.json$/.test(name))
    .sort();

  if (filenames.length === 0) {
    throw new Error(`No page_NNN.json files found in ${dataDirectory}`);
  }

  const companiesById = new Map<string, Company>();
  let recordsRead = 0;
  let declaredTotal: number | undefined;

  for (const [index, filename] of filenames.entries()) {
    const filePath = path.join(dataDirectory, filename);
    const page = parsePage(JSON.parse(await readFile(filePath, "utf8")), filename);
    const expectedPage = index + 1;

    if (page.page !== expectedPage) {
      throw new Error(`${filename}: page is ${page.page}, expected ${expectedPage}`);
    }
    if (page.items.length > page.per_page) {
      throw new Error(`${filename}: contains more items than per_page allows`);
    }
    declaredTotal ??= page.total;
    if (page.total !== declaredTotal) {
      throw new Error(`${filename}: inconsistent total (${page.total} vs ${declaredTotal})`);
    }

    for (const [itemIndex, item] of page.items.entries()) {
      const company = companyFromUnknown(item, `${filename} item ${itemIndex + 1}`);
      const existing = companiesById.get(company.id);
      if (existing && JSON.stringify(existing) !== JSON.stringify(company)) {
        throw new Error(`Conflicting records found for company id ${company.id}`);
      }
      companiesById.set(company.id, company);
      recordsRead += 1;
    }
  }

  if (recordsRead !== declaredTotal) {
    throw new Error(`Read ${recordsRead} records, but API pages declare ${declaredTotal}`);
  }

  return {
    companies: [...companiesById.values()],
    filesRead: filenames.length,
    recordsRead,
    duplicatesRemoved: recordsRead - companiesById.size,
  };
}

async function importCompanies(companies: Company[], databaseUrl: string): Promise<void> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    await client.query(await readFile(path.join(projectRoot, "schema.sql"), "utf8"));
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
  const dryRun = process.argv.includes("--dry-run");
  const result = await loadCompanies(dataDirectory);

  console.log(`Read ${result.recordsRead} records from ${result.filesRead} files.`);
  console.log(`Removed ${result.duplicatesRemoved} duplicate records by id.`);
  console.log(`${result.companies.length} unique companies are ready for import.`);

  if (dryRun) {
    console.log("Dry run complete; the database was not changed.");
    return;
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required. Copy .env.example to .env and load it before running the import.");
  }

  await importCompanies(result.companies, databaseUrl);
  console.log(`Upserted ${result.companies.length} companies into PostgreSQL.`);
}

const isEntryPoint = process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntryPoint) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
