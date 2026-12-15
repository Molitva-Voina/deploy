import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import pg from "pg";
import { MappingRegistry, closePools } from "../../src/database.js";
import {
  beginRun,
  importerRevision,
  runStages,
} from "../../src/run-journal.js";
import { inventoryUploads } from "../../src/snapshot.js";
import { transferUploads } from "../../src/uploads.js";
import { importIdentity } from "../../src/import-identity.js";

test("resume after object upload, target commit and mapping confirmation", async (t) => {
  const { TEST_DATABASE_URL, TEST_IDENTITY_DATABASE_URL, PARITY_SYNTHETIC } =
    process.env;
  assert.ok(
    TEST_DATABASE_URL && TEST_IDENTITY_DATABASE_URL && PARITY_SYNTHETIC === "1",
    "Provide disposable Content and Identity databases and set PARITY_SYNTHETIC=1",
  );
  const pools = {
    content: new pg.Pool({ connectionString: TEST_DATABASE_URL }),
    identity: new pg.Pool({ connectionString: TEST_IDENTITY_DATABASE_URL }),
  };
  const root = await mkdtemp(join(tmpdir(), "resume-"));
  t.after(async () => {
    await closePools(pools);
    await rm(root, { recursive: true });
  });
  await assert.rejects(
    new MappingRegistry(pools).complete({
      sourceEntity: "dioceses",
      targetService: "identity",
      legacyId: randomUUID(),
      checksum: "0".repeat(64),
    }),
    /Missing mapping reservation/,
  );
  await mkdir(join(root, "users"));
  await writeFile(join(root, "users/photo.jpg"), "example");
  const uploads = await inventoryUploads(root);
  const importer = await importerRevision();
  assert.equal(importer.sha256, (await importerRevision()).sha256);
  assert.match(importer.files["src/import-prayer.js"], /^[a-f0-9]{64}$/);

  for (const boundary of ["upload", "target", "mapping"]) {
    const row = { id: randomUUID(), name: "Synthetic " + randomUUID() };
    const tables = { dioceses: [row], users: [] };
    const objects = new Map();
    const createClient = () => ({
      bucket: "local",
      client: {
        async send({ input }) {
          if (input.Body)
            objects.set(input.Key, {
              bytes: await buffer(input.Body),
              metadata: input.Metadata,
            });
          const { bytes, metadata } = objects.get(input.Key);
          return {
            ContentLength: bytes.length,
            Metadata: metadata,
            Body: [bytes],
          };
        },
      },
    });
    const attempt = async (stop) => {
      const report = {
        importer,
        status: "running",
        plan: {
          source: { filename: row.id, checksumSha256: "0".repeat(64) },
          uploads,
        },
      };
      report.runId = await beginRun(pools, report);
      const registry = new MappingRegistry(pools);
      const complete = registry.complete.bind(registry);
      registry.complete = async (...args) => {
        if (stop === "target") throw new Error("interrupted");
        await complete(...args);
        if (stop === "mapping") throw new Error("interrupted");
      };
      await runStages(pools, report, [
        {
          name: "uploads",
          run: () => transferUploads({ uploads, createClient }),
        },
        {
          name: "identity",
          run: () => {
            if (stop === "upload") throw new Error("interrupted");
            return importIdentity({
              pools,
              registry,
              tables,
              uploadPaths: new Set(),
            });
          },
        },
      ]);
      return report;
    };
    await assert.rejects(attempt(boundary), /interrupted/);
    const {
      rows: [saved],
    } = await pools.content.query(
      "SELECT importer_version,report FROM content.legacy_migration_runs WHERE source_filename=$1",
      [row.id],
    );
    assert.equal(saved.importer_version, importer.version);
    assert.equal(saved.report.activeStage, "identity");
    assert.equal(saved.report.lastCompletedStage, "uploads");
    assert.equal(saved.report.stages.uploads.verified, 1);
    const mapping = () =>
      new MappingRegistry(pools).find("dioceses", row.id, "identity");
    const previous = await mapping();
    assert.equal(
      previous?.metadata.state,
      { target: "reserved", mapping: "imported" }[boundary],
    );
    const targets = async () =>
      (
        await pools.identity.query(
          "SELECT id::text FROM identity.dioceses WHERE name=$1",
          [row.name],
        )
      ).rows;
    assert.equal((await targets()).length, boundary === "upload" ? 0 : 1);
    const resumed = await attempt();
    assert.equal(
      resumed.stages.identity.unchanged,
      boundary === "mapping" ? 1 : 0,
    );
    assert.equal(resumed.lastCompletedStage, "identity");
    assert.equal((await attempt()).stages.identity.unchanged, 1);
    const final = await mapping();
    assert.equal(final.metadata.state, "imported");
    if (previous) assert.equal(final.target_id, previous.target_id);
    assert.deepEqual(await targets(), [{ id: final.target_id }]);
    assert.equal(objects.size, 1);
  }
});
