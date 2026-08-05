import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadCompanies } from "../scripts/import-companies.ts";
import { analyseReviewCsv } from "../scripts/import-review.ts";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function analyseFixture() {
  const dataDirectory = path.join(projectRoot, "data", "raw");
  const base = await loadCompanies(dataDirectory);
  const csv = await readFile(path.join(dataDirectory, "review.csv"), "utf8");
  return analyseReviewCsv(csv, base.companies);
}

test("classifies review.csv rows deterministically", async () => {
  const analysis = await analyseFixture();
  assert.deepEqual(analysis.stats, {
    rowsRead: 207,
    emptyRows: 2,
    duplicateRows: 3,
    uniqueNonEmptyIds: 202,
    rejectedRows: 6,
    acceptedRows: 196,
    alreadyInBase: 6,
    newCompanies: 190,
  });
});

test("normalizes recoverable values", async () => {
  const analysis = await analyseFixture();
  const decimalComma = analysis.acceptedCompanies.find(({ id }) => id === "c_001010");
  const mojibakeMoscow = analysis.acceptedCompanies.find(({ id }) => id === "c_001008");
  const mojibakePetersburg = analysis.acceptedCompanies.find(({ id }) => id === "c_001128");
  const noSite = analysis.acceptedCompanies.find(({ id }) => id === "c_001064");

  assert.equal(decimalComma?.rating, 4.5);
  assert.equal(mojibakeMoscow?.city, "Москва");
  assert.equal(mojibakePetersburg?.city, "Санкт-Петербург");
  assert.equal(noSite?.site, null);
  assert.ok(analysis.issueCounts.city_normalized >= 6);
});

test("rejects critical numeric and shifted-column errors", async () => {
  const analysis = await analyseFixture();
  assert.equal(analysis.issueCounts.invalid_rating, 2);
  assert.equal(analysis.issueCounts.invalid_reviews_count, 3);
  assert.equal(analysis.issueCounts.shifted_columns, 1);
  assert.equal(analysis.rows.find(({ rowNumber }) => rowNumber === 37)?.status, "rejected");
});
