-- 1. Top 5 categories by number of companies.
SELECT
  category,
  COUNT(*) AS companies_count
FROM companies
GROUP BY category
ORDER BY companies_count DESC, category
LIMIT 5;

-- 2. Average rating by city for companies with at least 10 reviews.
SELECT
  city,
  ROUND(AVG(rating), 2) AS average_rating,
  COUNT(*) AS companies_count
FROM companies
WHERE reviews_count >= 10
GROUP BY city
ORDER BY average_rating DESC, city;

-- 3. Share of companies with a website in each category.
SELECT
  category,
  COUNT(*) AS companies_count,
  COUNT(*) FILTER (WHERE site IS NOT NULL) AS companies_with_site,
  ROUND(
    100.0 * COUNT(*) FILTER (WHERE site IS NOT NULL) / COUNT(*),
    2
  ) AS website_share_percent
FROM companies
GROUP BY category
ORDER BY website_share_percent DESC, category;
