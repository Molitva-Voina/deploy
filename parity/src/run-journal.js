import { readdir, readFile } from "node:fs/promises";
import { canonicalJson, sha256 } from "./snapshot.js";

export async function importerRevision() {
  const root = new URL("../", import.meta.url);
  const sources = await readdir(new URL("src/", root), { recursive: true });
  const names = sources
    .filter((name) => /\.(?:[cm]?js|json)$/.test(name))
    .map((name) => "src/" + name);
  const files = {};
  for (const name of ["package.json", "pnpm-lock.yaml", ...names.sort()]) {
    files[name] = sha256(await readFile(new URL(name, root)));
  }
  const { version } = JSON.parse(
    await readFile(new URL("package.json", root), "utf8"),
  );
  return { version, sha256: sha256(canonicalJson(files)), files };
}

export async function beginRun(pools, report) {
  const result = await pools.content.query(
    `INSERT INTO content.legacy_migration_runs
      (source_system,source_filename,source_checksum,uploads_checksum,importer_version,mode,status,manifest,report)
     VALUES ('php',$1,$2,$3,$4,'apply','running',$5::jsonb,$6::jsonb)
     RETURNING id::text`,
    [
      report.plan.source.filename,
      report.plan.source.checksumSha256,
      report.plan.uploads.checksumSha256,
      report.importer.version,
      JSON.stringify(report.plan),
      JSON.stringify({ importer: report.importer }),
    ],
  );
  return result.rows[0].id;
}

// Stage boundaries describe a single attempt. A retry rechecks the input and
// existing targets using the mapping registry, never a previous success flag.
export async function runStages(pools, report, steps) {
  report.stages = {};
  report.lastCompletedStage = null;
  const checkpoint = async () => {
    const saved = await pools.content.query(
      "UPDATE content.legacy_migration_runs SET report=$2::jsonb WHERE id=$1 AND status='running'",
      [report.runId, JSON.stringify(report)],
    );
    if (saved.rowCount !== 1)
      throw new Error("Cannot persist migration checkpoint");
  };
  for (const { name, run, validate } of steps) {
    report.activeStage = name;
    await checkpoint();
    const result = await run();
    if (name === "reconciliation") report.reconciliation = result;
    else report.stages[name] = result;
    validate?.(result);
    report.lastCompletedStage = name;
    report.activeStage = null;
    await checkpoint();
  }
}
