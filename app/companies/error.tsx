"use client";

export default function CompaniesError({ reset }: { reset: () => void }) {
  return (
    <main className="page-shell error-page">
      <p className="eyebrow">Polza Agency</p>
      <h1>Не удалось загрузить компании</h1>
      <p>Проверьте, что PostgreSQL запущен и строка подключения указана верно.</p>
      <button className="primary-button" type="button" onClick={reset}>Попробовать снова</button>
    </main>
  );
}
