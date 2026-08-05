import Link from "next/link";
import { connection } from "next/server";
import { getCompanyPage, PAGE_SIZE } from "../../lib/companies";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function firstValue(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function parsePage(value: string): number {
  const page = Number.parseInt(value, 10);
  return Number.isFinite(page) && page > 0 ? page : 1;
}

function pageHref(search: string, city: string, page: number): string {
  const params = new URLSearchParams();
  if (search) params.set("search", search);
  if (city) params.set("city", city);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return query ? `/companies?${query}` : "/companies";
}

function websiteUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

export default async function CompaniesPage({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  const params = await searchParams;
  const search = firstValue(params.search).trim().slice(0, 100);
  const city = firstValue(params.city).trim().slice(0, 100);
  const requestedPage = parsePage(firstValue(params.page));
  const result = await getCompanyPage({ search, city, page: requestedPage });
  const firstItem = result.filteredTotal === 0 ? 0 : (result.page - 1) * PAGE_SIZE + 1;
  const lastItem = Math.min(result.page * PAGE_SIZE, result.filteredTotal);

  return (
    <main className="page-shell">
      <header className="page-header">
        <div>
          <p className="eyebrow">Polza Agency</p>
          <h1>Компании</h1>
          <p className="intro">Каталог организаций из внутренней базы данных.</p>
        </div>
        <div className="database-status" aria-label="Состояние базы данных">
          <span className="status-dot" />
          PostgreSQL подключён
        </div>
      </header>

      <section className="stats" aria-label="Сводка">
        <div className="stat">
          <span>Всего в базе</span>
          <strong>{result.total.toLocaleString("ru-RU")}</strong>
        </div>
        <div className="stat">
          <span>Найдено</span>
          <strong>{result.filteredTotal.toLocaleString("ru-RU")}</strong>
        </div>
        <div className="stat">
          <span>Городов</span>
          <strong>{result.cities.length}</strong>
        </div>
      </section>

      <section className="catalog">
        <form className="filters" action="/companies" method="get">
          <label className="field search-field">
            <span>Название</span>
            <input
              type="search"
              name="search"
              defaultValue={search}
              placeholder="Например, Прайм Медиа"
              maxLength={100}
            />
          </label>
          <label className="field city-field">
            <span>Город</span>
            <select name="city" defaultValue={city}>
              <option value="">Все города</option>
              {result.cities.map((cityName) => (
                <option key={cityName} value={cityName}>{cityName}</option>
              ))}
            </select>
          </label>
          <button className="primary-button" type="submit">Найти</button>
          {(search || city) && (
            <Link className="reset-link" href="/companies">Сбросить</Link>
          )}
        </form>

        <div className="result-bar">
          <p>
            {result.filteredTotal === 0
              ? "Ничего не найдено"
              : `Показаны ${firstItem}–${lastItem} из ${result.filteredTotal}`}
          </p>
        </div>

        {result.companies.length === 0 ? (
          <div className="empty-state">
            <h2>Компании не найдены</h2>
            <p>Попробуйте изменить название или выбрать другой город.</p>
            <Link href="/companies">Очистить фильтры</Link>
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Компания</th>
                  <th>Категория</th>
                  <th>Город</th>
                  <th className="number-column">Рейтинг</th>
                  <th className="number-column">Отзывы</th>
                  <th>Контакты</th>
                </tr>
              </thead>
              <tbody>
                {result.companies.map((company) => {
                  const site = websiteUrl(company.site);
                  const phoneHref = company.phone?.replace(/[^\d+]/g, "");
                  return (
                    <tr key={company.id}>
                      <td>
                        <strong className="company-name">{company.name}</strong>
                        <span className="secondary-text">{company.address}</span>
                      </td>
                      <td><span className="category-pill">{company.category}</span></td>
                      <td>{company.city}</td>
                      <td className="number-column">
                        {company.rating === null ? (
                          <span className="muted">—</span>
                        ) : (
                          <span className="rating"><span aria-hidden="true">★</span> {company.rating.toFixed(1)}</span>
                        )}
                      </td>
                      <td className="number-column">{company.reviewsCount.toLocaleString("ru-RU")}</td>
                      <td>
                        <div className="contacts">
                          {site && <a href={site} target="_blank" rel="noreferrer">Сайт ↗</a>}
                          {company.phone && <a href={`tel:${phoneHref}`}>{company.phone}</a>}
                          {!site && !company.phone && <span className="muted">Нет данных</span>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {result.pageCount > 1 && (
          <nav className="pagination" aria-label="Навигация по страницам">
            {result.page > 1 ? (
              <Link href={pageHref(search, city, result.page - 1)}>← Назад</Link>
            ) : <span />}
            <span>Страница {result.page} из {result.pageCount}</span>
            {result.page < result.pageCount ? (
              <Link href={pageHref(search, city, result.page + 1)}>Вперёд →</Link>
            ) : <span />}
          </nav>
        )}
      </section>
    </main>
  );
}
