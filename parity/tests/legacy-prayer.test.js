import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { assertLegacySessionConstraints,normalizeLegacyApproval,normalizeLegacySession } from "../src/legacy-prayer.js";
import { parseDump } from "../src/sql-dump.js";

test("all 26 PHP translations normalize to current PostgreSQL constraints",async()=>{
  const tables=parseDump(await readFile("../../SQL/dump.sql","utf8"),
    ["translations","translations_blessed","prayers_category","prayers_texts"]);
  assert.equal(tables.translations.length,26);
  const prayers=new Map(tables.prayers_texts.map((row)=>[row.id,{...row,targetId:String(row.id)}]));
  const categories=new Map(tables.prayers_category.map((row)=>[row.id,{...row,targetId:String(row.id)}]));
  const blessings=new Map(tables.translations_blessed.map((row)=>[row.translation_id,row]));
  for (const row of tables.translations) {
    const session=normalizeLegacySession(row,{prayerText:prayers.get(row.prayers_texts_id),category:categories.get(row.prayers_category_id)});
    assert.deepEqual(assertLegacySessionConstraints(session),[],`translation ${row.id}`);
    const approval=normalizeLegacyApproval(row,blessings.get(row.id),"1","2");
    if (blessings.has(row.id)) {
      assert.ok(["approved","rejected"].includes(approval.status));
      assert.ok(approval.requestedAt&&approval.expiresAt&&approval.reviewedAt);
    }
  }
  const id42=normalizeLegacySession(tables.translations.find((row)=>row.id===42));
  assert.equal(id42.prayerSource,"unspecified");
  assert.equal(id42.urgency,"sos");
  assert.equal(id42.visibility,"public");
});
