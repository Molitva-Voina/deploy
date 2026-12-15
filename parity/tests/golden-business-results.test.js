import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { buildLegacyPageDocument, legacyPageSlugs } from "../src/import-content.js";
import { normalizeLegacySession } from "../src/legacy-prayer.js";
import { resolveLegacySupportRoute } from "../src/legacy-support.js";
import { rowsChecksum } from "../src/snapshot.js";
import { parseDump } from "../src/sql-dump.js";

test("golden PHP business results stay byte-stable across the migration boundary", async () => {
  const dump = await readFile("../../SQL/dump.sql", "utf8");
  const tables = parseDump(dump, [
    "users", "support", "pages", "prayers_texts", "prayers_category", "translations",
  ]);
  const users = tables.users.map((row) => ({
    id: row.id,
    email: String(row.email || "").toLowerCase() || null,
    type: row.type_id,
    status: row.status_id,
    name: row.name,
  }));
  const admins = new Set(tables.users.filter((row) => Number(row.type_id) === 4).map((row) => String(row.id)));
  const support = tables.support.map((row) => ({
    id: row.id,
    ...resolveLegacySupportRoute(row, admins, [...admins][0]),
    sender: row.sender_id,
    body: row.message,
  }));
  const slugs = legacyPageSlugs(tables.pages);
  const pages = tables.pages.map((row) => ({ id: row.id, slug: slugs.get(row.id), document: buildLegacyPageDocument(row) }));
  const prayers = new Map(tables.prayers_texts.map((row) => [Number(row.id), row]));
  const categories = new Map(tables.prayers_category.map((row) => [Number(row.id), row]));
  const sessions = tables.translations.map((row) => normalizeLegacySession(row, {
    prayerText: prayers.has(Number(row.prayers_texts_id))
      ? { ...prayers.get(Number(row.prayers_texts_id)), targetId: String(row.prayers_texts_id) }
      : null,
    category: categories.has(Number(row.prayers_category_id))
      ? { ...categories.get(Number(row.prayers_category_id)), targetId: String(row.prayers_category_id) }
      : null,
  }));

  assert.equal(rowsChecksum(users), "02418adc2e0f40b3751a75f74ed42ef67e1dc67cf697baf4ebf540e9216903b9");
  assert.equal(rowsChecksum(support), "fb35e27cc9440370fb662b2750043997be8ed9fa12e63100fdf8db03a64c1ca5");
  assert.equal(rowsChecksum(pages), "146c73a348b329d38ef0942bfe6466e2d31c45c2ffc6e65fe10d9171616bd4c3");
  assert.equal(rowsChecksum(sessions), "8f0a8e678b597b3f4d30e0197de7084ca7c8228254336b55a497cbbfefbc22a7");
});
