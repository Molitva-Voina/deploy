import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, IMPORT_TABLES } from "../src/plan.js";

test("buildPlan reports missing external occupations and broken relations",()=>{
  const tables = Object.fromEntries(IMPORT_TABLES.map((table)=>[table,[]]));
  tables.groups_users=[{id:1,group_id:999,user_id:777,date_add:"2026-01-01"}];
  const plan=buildPlan({ tables,schemaTables:[],source:{filename:"dump.sql",checksumSha256:"a".repeat(64)},
    uploads:{root:"uploads",count:1,totalBytes:1,checksumSha256:"b".repeat(64),files:[
      {path:"library/73.pdf",sizeBytes:1,checksumSha256:"c".repeat(64),mimeType:"application/pdf"},
    ]} });
  assert.equal(plan.totals.relationalOrphans,2);
  assert.equal(plan.totals.uploadOrphans,1);
  assert.equal(plan.blockers[0].code,"MISSING_USERS_EMPLOYMENTS_EXPORT");
});
