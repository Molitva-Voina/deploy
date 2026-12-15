#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  closePools,
  createPools,
  assertSchemas,
  MappingRegistry,
} from "./database.js";
import { importCommunity } from "./import-community.js";
import { importContent } from "./import-content.js";
import { importIdentity } from "./import-identity.js";
import { importPrayer } from "./import-prayer.js";
import { IMPORT_TABLES, buildPlan } from "./plan.js";
import { importerRevision, beginRun, runStages } from "./run-journal.js";
import { renderMarkdown } from "./report.js";
import { reconcileImport } from "./reconcile.js";
import { checksumFile, inventoryUploads } from "./snapshot.js";
import { listSchemaTables, parseDump } from "./sql-dump.js";
import { transferUploads } from "./uploads.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const backendRoot = path.resolve(here, "../..");
const projectRoot = path.resolve(backendRoot, "..");

function argumentsFrom(argv) {
  const args = {
    mode: argv.includes("--apply") ? "apply" : "dry-run",
    skipUploadTransfer: argv.includes("--skip-upload-transfer"),
  };
  const value = (flag, fallback) => {
    const index = argv.indexOf(flag);
    return index >= 0 ? argv[index + 1] : fallback;
  };
  args.dump = path.resolve(
    value("--dump", path.join(projectRoot, "SQL/dump.sql")),
  );
  args.uploads = path.resolve(
    value("--uploads", path.join(projectRoot, "SITE/uploads")),
  );
  args.output = path.resolve(
    value("--output", path.join(backendRoot, "parity/artifacts")),
  );
  return args;
}

async function writeReport(output, report) {
  await mkdir(output, { recursive: true });
  const stem = `legacy-import-${report.mode}-${report.runId}`;
  const json = path.join(output, `${stem}.json`);
  const markdown = path.join(output, `${stem}.md`);
  await writeFile(json, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  await writeFile(markdown, renderMarkdown(report), "utf8");
  return { json, markdown };
}

async function finishRun(pools, runId, report, failure = null) {
  await pools.content.query(
    `UPDATE content.legacy_migration_runs SET status=$2,report=$3::jsonb,failure=$4::jsonb,completed_at=CURRENT_TIMESTAMP WHERE id=$1`,
    [
      runId,
      report.status,
      JSON.stringify(report),
      failure ? JSON.stringify(failure) : null,
    ],
  );
}

async function main() {
  const args = argumentsFrom(process.argv.slice(2));
  if (process.argv.includes("--dry-run") && process.argv.includes("--apply"))
    throw new Error("Choose either --dry-run or --apply");
  const [sql, uploads, sourceChecksum] = await Promise.all([
    readFile(args.dump, "utf8"),
    inventoryUploads(args.uploads),
    checksumFile(args.dump),
  ]);
  const schemaTables = listSchemaTables(sql);
  const tables = parseDump(sql, IMPORT_TABLES);
  const plan = buildPlan({
    tables,
    schemaTables,
    uploads,
    source: { filename: args.dump, checksumSha256: sourceChecksum },
  });
  const report = {
    importer: await importerRevision(),
    runId: randomUUID(),
    mode: args.mode,
    status: "running",
    startedAt: new Date().toISOString(),
    completedAt: null,
    plan,
  };

  if (args.mode === "dry-run") {
    report.status = plan.blockers.length
      ? "completed_with_warnings"
      : "completed";
    report.completedAt = new Date().toISOString();
    const files = await writeReport(args.output, report);
    process.stdout.write(
      `${JSON.stringify({ status: report.status, ...files, totals: plan.totals, blockers: plan.blockers }, null, 2)}\n`,
    );
    return;
  }

  const unresolved = plan.blockers;
  if (unresolved.length)
    throw new Error(
      `Apply blocked: ${unresolved.map((item) => item.code).join(", ")}`,
    );
  const pools = createPools();
  let databaseRunId = null;
  try {
    await assertSchemas(pools);
    await Promise.all(
      Object.values(pools).map((pool) =>
        pool.query("SET TIME ZONE 'Europe/Moscow'"),
      ),
    );
    databaseRunId = await beginRun(pools, report);
    report.runId = databaseRunId;
    const registry = new MappingRegistry(pools);
    const excludedPaths = new Set(plan.uploadOrphans.map((item) => item.path));
    const context = { pools, registry, tables, uploads };
    await runStages(pools, report, [
      {
        name: "uploads",
        run: () =>
          args.skipUploadTransfer
            ? { skipped: true, reason: "explicit --skip-upload-transfer" }
            : transferUploads({ uploads, excludedPaths }),
      },
      {
        name: "identity",
        run: () =>
          importIdentity({
            ...context,
            uploadPaths: new Set(uploads.files.map((file) => file.path)),
          }),
      },
      {
        name: "content",
        run: () => importContent(context),
        validate: ({ pageConflicts }) => {
          if (pageConflicts.length)
            throw new Error(
              `Content has ${pageConflicts.length} page conflicts. See stages.content.pageConflicts.`,
            );
        },
      },
      { name: "community", run: () => importCommunity(context) },
      { name: "prayer", run: () => importPrayer(context) },
      {
        name: "reconciliation",
        run: () =>
          reconcileImport({
            pools,
            tables,
            plan,
            uploads,
            uploadStage: report.stages.uploads,
          }),
        validate: (result) => {
          if (result.status !== "passed")
            throw new Error(
              `Reconciliation found ${result.mismatchCount} target mismatches`,
            );
        },
      },
    ]);
    report.status =
      plan.blockers.length ||
      plan.relationalOrphans.length ||
      plan.uploadOrphans.length
        ? "completed_with_warnings"
        : "completed";
    report.completedAt = new Date().toISOString();
    await finishRun(pools, databaseRunId, report);
    const files = await writeReport(args.output, report);
    process.stdout.write(
      `${JSON.stringify({ status: report.status, ...files, stages: report.stages }, null, 2)}\n`,
    );
  } catch (error) {
    report.status = "failed";
    report.completedAt = new Date().toISOString();
    report.failure = { name: error.name, message: error.message };
    if (databaseRunId)
      await finishRun(pools, databaseRunId, report, report.failure).catch(
        () => {},
      );
    await writeReport(args.output, report);
    throw error;
  } finally {
    await closePools(pools);
  }
}

main().catch((error) => {
  process.stderr.write(`${error.stack ?? error.message}\n`);
  process.exitCode = 1;
});
