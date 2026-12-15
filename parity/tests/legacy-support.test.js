import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { resolveLegacySupportRoute } from "../src/legacy-support.js";
import { parseDump } from "../src/sql-dump.js";

test("all PHP support messages are grouped by the non-admin account, never by is_admin", async () => {
  const dump = await readFile("../../SQL/dump.sql", "utf8");
  const tables = parseDump(dump, ["users", "support"]);
  const admins = new Set(tables.users.filter((row) => Number(row.type_id) === 4).map((row) => String(row.id)));
  const routes = tables.support.map((row) => resolveLegacySupportRoute(row, admins, "31"));

  assert.equal(routes.length, 30);
  assert.ok(routes.every(Boolean));
  assert.deepEqual([...new Set(routes.map((route) => route.subjectLegacyId))].sort(), ["30", "33", "35", "48", "53"]);
  assert.equal(routes[1].subjectLegacyId, "53");
  assert.equal(routes[1].agentLegacyId, "56");
  assert.equal(routes[6].subjectLegacyId, "35");
  assert.equal(routes[6].agentLegacyId, "31");
  assert.ok(routes.every((route) => !admins.has(route.subjectLegacyId)));
  assert.ok(routes.every((route) => admins.has(route.agentLegacyId)));
});
