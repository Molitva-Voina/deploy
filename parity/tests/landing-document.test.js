import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { buildLegacyPageDocument, legacyPageSlugs } from "../src/import-content.js";
import { readDump } from "../src/sql-dump.js";

const require = createRequire(import.meta.url);
const { validateLandingDocument } = require("../src/landing-document-v1.cjs");

test("legacy page revisions satisfy the strict current landing schema",()=>{
  const document=buildLegacyPageDocument({name:"index.php",title:"Молитва Воина",description:"Описание",
    seo_text:"<p>Точный старый текст</p>",about_the_section:"О проекте"});
  const validation=validateLandingDocument(document);
  assert.deepEqual(validation.errors,[]);
});

test("all 168 dumped pages produce valid strict revisions",async()=>{
  const tables=await readDump("../../SQL/dump.sql",["pages"]);
  assert.equal(tables.pages.length,168);
  const slugs = legacyPageSlugs(tables.pages);
  assert.deepEqual(legacyPageSlugs([...tables.pages].reverse()), slugs);
  const addresses = new Set();
  for (const row of tables.pages) {
    const slug = slugs.get(row.id);
    assert.match(slug, /^[a-z0-9]+(?:[/-][a-z0-9]+)*$/);
    const address = `${row.domain_id}/${slug}`;
    assert.ok(!addresses.has(address), `duplicate ${address}`);
    addresses.add(address);
    const validation=validateLandingDocument(buildLegacyPageDocument(row));
    assert.deepEqual(validation.errors,[],`legacy page ${row.id}`);
  }
});

test("normalization preserves legacy content and rejects unpublishable documents", () => {
  const page = { id: 8, name: "article.php", title: "Заголовок", seo_text: "<p>Основной текст</p>" };
  const doc = buildLegacyPageDocument(page);
  assert.equal(doc.content.hero.title, page.title);
  assert.equal(doc.content.about.body, "Основной текст");
  assert.ok(doc.content.broadcasts && doc.content.miracles);
  assert.throws(() => buildLegacyPageDocument({ ...page, title: "ю".repeat(100001) }), /Legacy page 8 fails/);
});
