import pg from "pg";
import { rowsChecksum } from "./snapshot.js";

const { Pool } = pg;

export function createPools(environment = process.env) {
  const urls = {
    identity: environment.IDENTITY_DATABASE_URL,
    community: environment.COMMUNITY_DATABASE_URL,
    prayer: environment.PRAYER_DATABASE_URL,
    content: environment.CONTENT_DATABASE_URL,
  };
  const missing = Object.entries(urls)
    .filter(([, value]) => !value)
    .map(([name]) => `${name.toUpperCase()}_DATABASE_URL`);
  if (missing.length > 0) throw new Error(`Missing database URLs: ${missing.join(", ")}`);
  return Object.fromEntries(
    Object.entries(urls).map(([name, connectionString]) => [
      name,
      new Pool({ connectionString, max: 4, application_name: "molitva-legacy-import" }),
    ]),
  );
}

export async function closePools(pools) {
  await Promise.all(Object.values(pools).map((pool) => pool.end()));
}

export async function transaction(pool, callback) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await callback(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export class MappingRegistry {
  constructor(pools) {
    this.pools = pools;
  }

  async find(sourceEntity, legacyId, targetService) {
    const result = await this.pools.content.query(
      `SELECT target_id, source_checksum, metadata
         FROM content.legacy_id_mappings
        WHERE source_system = 'php'
          AND source_entity = $1
          AND legacy_id = $2
          AND target_service = $3`,
      [sourceEntity, String(legacyId), targetService],
    );
    return result.rows[0] ?? null;
  }

  async targetId(sourceEntity, legacyId, targetService) {
    const mapping = await this.find(sourceEntity, legacyId, targetService);
    return mapping?.target_id ?? null;
  }

  async reserve({ sourceEntity, legacyId, targetService, targetEntity, targetTable, row, existingId }) {
    const checksum = rowsChecksum([row]);
    const current = await this.find(sourceEntity, legacyId, targetService);
    if (current) {
      if (!/^[a-z_]+\.[a-z_]+$/.test(targetTable)) throw new Error(`Unsafe target table: ${targetTable}`);
      const target = await this.pools[targetService].query(`SELECT 1 FROM ${targetTable} WHERE id=$1`,[current.target_id]);
      return {
        targetId: current.target_id,
        checksum,
        unchanged: current.source_checksum === checksum && current.metadata?.state === "imported" && target.rowCount === 1,
      };
    }

    let targetId = existingId ? String(existingId) : null;
    if (!targetId) {
      const sequence = await this.pools[targetService].query(
        "SELECT nextval(pg_get_serial_sequence($1, 'id'))::text AS id",
        [targetTable],
      );
      targetId = sequence.rows[0].id;
    }
    await this.pools.content.query(
      `INSERT INTO content.legacy_id_mappings (
         source_system, source_entity, legacy_id, target_service, target_entity,
         target_id, source_checksum, metadata
       ) VALUES ('php', $1, $2, $3, $4, $5, $6, $7::jsonb)
       ON CONFLICT (source_system, source_entity, legacy_id, target_service) DO NOTHING`,
      [
        sourceEntity,
        String(legacyId),
        targetService,
        targetEntity,
        targetId,
        checksum,
        JSON.stringify({ state: "reserved" }),
      ],
    );
    const reserved = await this.find(sourceEntity, legacyId, targetService);
    return { targetId: reserved.target_id, checksum, unchanged: false };
  }

  async complete({ sourceEntity, legacyId, targetService, checksum, metadata = {} }, client = this.pools.content) {
    const updated = await client.query(
      `UPDATE content.legacy_id_mappings
          SET source_checksum = $4,
              metadata = $5::jsonb,
              updated_at = CURRENT_TIMESTAMP
        WHERE source_system = 'php'
          AND source_entity = $1
          AND legacy_id = $2
          AND target_service = $3`,
      [sourceEntity, String(legacyId), targetService, checksum, JSON.stringify({ ...metadata, state: "imported" })],
    );
    if (updated.rowCount !== 1) throw new Error(`Missing mapping reservation for ${sourceEntity} in ${targetService}`);
  }

  async bindComposite({ sourceEntity, legacyId, targetService, targetEntity, targetId, row }) {
    const checksum = rowsChecksum([row]);
    await this.pools.content.query(
      `INSERT INTO content.legacy_id_mappings (
         source_system, source_entity, legacy_id, target_service, target_entity,
         target_id, source_checksum, metadata
       ) VALUES ('php', $1, $2, $3, $4, $5, $6, '{"state":"imported"}'::jsonb)
       ON CONFLICT (source_system, source_entity, legacy_id, target_service)
       DO UPDATE SET target_id = EXCLUDED.target_id,
                     source_checksum = EXCLUDED.source_checksum,
                     metadata = EXCLUDED.metadata,
                     updated_at = CURRENT_TIMESTAMP`,
      [sourceEntity, String(legacyId), targetService, targetEntity, String(targetId), checksum],
    );
  }
}

export async function assertSchemas(pools) {
  const expected = {
    identity: ["identity.users", "identity.user_profiles", "identity.dioceses"],
    community: ["community.groups", "community.posts", "community.conversations"],
    prayer: ["prayer.prayer_sessions", "prayer.session_members"],
    content: ["content.legacy_id_mappings", "content.legacy_migration_runs", "content.pages"],
  };
  for (const [service, tables] of Object.entries(expected)) {
    for (const table of tables) {
      const result = await pools[service].query("SELECT to_regclass($1) IS NOT NULL AS present", [table]);
      if (!result.rows[0].present) throw new Error(`${service} is missing migration/table ${table}`);
    }
  }
}
