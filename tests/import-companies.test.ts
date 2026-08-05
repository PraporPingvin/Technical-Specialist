import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadCompanies } from "../scripts/import-companies.ts";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("loads all API pages and removes duplicate ids", async () => {
  const result = await loadCompanies(path.join(projectRoot, "data", "raw"));

  assert.equal(result.filesRead, 20);
  assert.equal(result.recordsRead, 1000);
  assert.equal(result.duplicatesRemoved, 6);
  assert.equal(result.companies.length, 994);
  assert.equal(new Set(result.companies.map(({ id }) => id)).size, 994);
});

test("normalizes optional empty strings to null", async () => {
  const result = await loadCompanies(path.join(projectRoot, "data", "raw"));
  const companyWithoutSite = result.companies.find(({ site }) => site === null);
  const companiesWithoutRating = result.companies.filter(({ rating }) => rating === null);

  assert.ok(companyWithoutSite);
  assert.equal(companiesWithoutRating.length, 79);
});
