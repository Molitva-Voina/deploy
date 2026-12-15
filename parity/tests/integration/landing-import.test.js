import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { revisionEvidence } from "../../src/reconcile.js";
import pg from "pg";
import { MappingRegistry } from "../../src/database.js";
import { importContent } from "../../src/import-content.js";
import { readDump } from "../../src/sql-dump.js";

const require = createRequire(import.meta.url);
const { validateLandingDocument } = require("../../../content/src/services/landing-document.js");

test("pinned landing adapter matches the published Content document contract", async () => {
  const source = (relative) => readFile(new URL(relative, import.meta.url), "utf8");
  assert.ok(await source("../../src/landing-document-v1.cjs") ===
    await source("../../../content/src/services/landing-document.js"), "Review and version the landing adapter");
});

test("a repeat import preserves published pages, manual changes and an active CMS draft", async (t) => {
  const url = process.env.TEST_DATABASE_URL;
  assert.ok(url, "Provide a fresh disposable Content database in TEST_DATABASE_URL");
  process.env.DATABASE_URL = url;
  const { prisma } = require("../../../content/src/config/prisma.js");
  const cms = require("../../../content/src/services/landing-cms-service.js");
  const pools = { content: new pg.Pool({ connectionString: url }) };
  t.after(() => Promise.all([prisma.$disconnect(), pools.content.end()]));
  assert.equal(await prisma.page.count(), 0, "Integration test requires an empty catalog");
  const registry = new MappingRegistry(pools);
  const synthetic = process.env.PARITY_SYNTHETIC === "1";
  const expectedPages = synthetic ? 2 : 168;
  const tables = synthetic ? {
    seo_domains: [{ id: 1, domain_name: "pages.example.test", robots_txt_allow: false }],
    pages_types: [{ id: 1, name: "Главная" }, { id: 2, name: "Статья" }],
    pages: ["index.php", "about.php"].map((name, i) => ({
      date_add: "2026-01-01T00:00:00Z", id: i + 1, page_type_id: i + 1, domain_id: 1, name, title: "Тест " + i,
      description: "Описание", canonical_url: "https://pages.example.test/" + name, seo_text: "<p>Текст</p>",
    })),
  } : await readDump("../../SQL/dump.sql", ["pages", "pages_types", "seo_domains"]);
  Object.assign(tables, {
    users: [{ id: 1 }], prayers_category: [], prayers_texts: [], library_books: [],
    settings_contacts: [], settings_agree: [], settings_email_templates_types: [], settings_email_templates: [],
  });
  await registry.bindComposite({
    sourceEntity: "users", legacyId: 1, targetService: "identity", targetEntity: "user", targetId: 1, row: tables.users[0],
  });
  const run = () => importContent({ pools, registry, tables, uploads: { files: [] } });
  const first = await run();
  assert.deepEqual(first.pageConflicts, []);
  assert.equal(first.skipped, 0);
  const pages = await prisma.page.findMany({ include: { domain: true }, orderBy: { id: "asc" } });
  assert.equal(pages.length, expectedPages);
  const actor = { userId: 1n, permissions: new Set(["content.landing.manage"]) };
  for (const page of pages) {
    const published = await cms.resolvePublishedPage(page.domain.domainName, page.slug);
    const editor = await cms.getEditor(page.id, actor);
    assert.deepEqual(validateLandingDocument(published.document).errors, []);
    assert.equal(published.id, page.id);
    assert.equal(published.revision, editor.publishedRevision.revisionNumber);
    assert.deepEqual(published.document, editor.publishedRevision.document);
    assert.deepEqual(published.seo, editor.publishedRevision.seo);
  }
  const versions = () => prisma.pageRevision.findMany({
    select: { id: true, checksum: true, status: true }, orderBy: { id: "asc" },
  });
  const original = await versions();
  const revisions = (await pools.content.query("SELECT checksum,document,seo FROM content.page_revisions")).rows;
  assert.equal(revisions.length, expectedPages);
  for (const revision of revisions) assert.equal(revisionEvidence(revision).actualChecksum, revision.checksum);
  const tampered = (await pools.content.query(`SELECT checksum, jsonb_set(document,'{content,p2Check}','"changed"') AS document,seo
    FROM content.page_revisions LIMIT 1`)).rows[0];
  assert.notEqual(revisionEvidence(tampered).actualChecksum, tampered.checksum);
  const second = await run();
  assert.equal(second.insertedOrUpdated, 0);
  assert.deepEqual(second.pageConflicts, []);
  assert.deepEqual(await versions(), original);

  const [a, b] = pages;
  const title = "Заголовок изменён вручную";
  await prisma.page.update({ where: { id: a.id }, data: { title } });
  const draft = await cms.createDraft(b.id, actor);
  const edited = await versions();
  const third = await run();
  assert.deepEqual(third.pageConflicts.map(c => String(c.pageId)).sort(), [String(a.id), String(b.id)].sort());
  assert.equal(third.insertedOrUpdated, 0);
  assert.deepEqual(await versions(), edited);
  assert.equal((await cms.resolvePublishedPage(a.domain.domainName, a.slug)).title, title);
  const editor = await cms.getEditor(b.id, actor);
  assert.equal(editor.draftRevision.id, draft.id);
  assert.equal(editor.publishedRevision.id, b.publishedRevisionId);
});
