import "server-only";

import { pool } from "./db";

export const PAGE_SIZE = 50;

export type CompanyListItem = {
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

type CompanyRow = {
  id: string;
  name: string;
  category: string;
  city: string;
  address: string;
  rating: number | null;
  reviews_count: number;
  site: string | null;
  phone: string | null;
};

export type CompanyFilters = {
  search: string;
  city: string;
  page: number;
};

export type CompanyPage = {
  companies: CompanyListItem[];
  cities: string[];
  total: number;
  filteredTotal: number;
  page: number;
  pageCount: number;
};

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

export async function getCompanyPage(filters: CompanyFilters): Promise<CompanyPage> {
  const searchPattern = `%${escapeLike(filters.search)}%`;
  const city = filters.city || null;
  const where = `name ILIKE $1 ESCAPE '\\' AND ($2::text IS NULL OR city = $2)`;

  const [countsResult, citiesResult] = await Promise.all([
    pool.query<{ filtered_count: string; total_count: string }>(`
      SELECT
        COUNT(*) FILTER (WHERE ${where}) AS filtered_count,
        COUNT(*) AS total_count
      FROM companies
    `, [searchPattern, city]),
    pool.query<{ city: string }>(`
      SELECT DISTINCT city
      FROM companies
      ORDER BY city
    `),
  ]);

  const counts = countsResult.rows[0];
  const filteredTotal = Number(counts?.filtered_count ?? 0);
  const total = Number(counts?.total_count ?? 0);
  const pageCount = Math.max(1, Math.ceil(filteredTotal / PAGE_SIZE));
  const page = Math.min(Math.max(1, filters.page), pageCount);
  const offset = (page - 1) * PAGE_SIZE;

  const companiesResult = await pool.query<CompanyRow>(`
    SELECT
      id,
      name,
      category,
      city,
      address,
      rating::float8 AS rating,
      reviews_count,
      site,
      phone
    FROM companies
    WHERE ${where}
    ORDER BY lower(name), id
    LIMIT $3 OFFSET $4
  `, [searchPattern, city, PAGE_SIZE, offset]);

  return {
    companies: companiesResult.rows.map((company) => ({
      id: company.id,
      name: company.name,
      category: company.category,
      city: company.city,
      address: company.address,
      rating: company.rating,
      reviewsCount: company.reviews_count,
      site: company.site,
      phone: company.phone,
    })),
    cities: citiesResult.rows.map(({ city: cityName }) => cityName),
    total,
    filteredTotal,
    page,
    pageCount,
  };
}
