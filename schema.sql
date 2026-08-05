CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE IF NOT EXISTS companies (
  id text PRIMARY KEY,
  name text NOT NULL CHECK (btrim(name) <> ''),
  category text NOT NULL CHECK (btrim(category) <> ''),
  city text NOT NULL CHECK (btrim(city) <> ''),
  address text NOT NULL CHECK (btrim(address) <> ''),
  rating numeric(2, 1) CHECK (rating BETWEEN 0 AND 5),
  reviews_count integer NOT NULL CHECK (reviews_count >= 0),
  site text,
  phone text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS companies_category_idx ON companies (category);
CREATE INDEX IF NOT EXISTS companies_city_idx ON companies (city);
CREATE INDEX IF NOT EXISTS companies_name_search_idx
  ON companies USING gin (lower(name) gin_trgm_ops);
