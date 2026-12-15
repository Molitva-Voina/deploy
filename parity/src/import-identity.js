const statusMap = new Map([
  [1, "pending"],
  [2, "active"],
  [3, "blocked"],
  [4, "deleted"],
  [5, "pending"],
]);

const accountKindMap = new Map([
  [1, "layperson"],
  [2, "clergy"],
  [3, "church"],
  [4, "layperson"],
]);

const nullable = (value) => (value === "" || value === 0 || value === null ? null : value);
const phone = (value) => (nullable(value) === null ? null : String(value));
const passwordHash = (value) => nullable(value)?.replace(/^\$2y\$/, "$2b$") ?? null;

async function existingId(pool, sql, values) {
  const result = await pool.query(sql, values);
  return result.rows[0]?.id ?? null;
}

export async function importIdentity({ pools, registry, tables, uploadPaths }) {
  const stats = { insertedOrUpdated: 0, unchanged: 0, skipped: 0 };
  for (const row of tables.dioceses) {
    const existing = await existingId(
      pools.identity,
      "SELECT id::text FROM identity.dioceses WHERE lower(name) = lower($1)",
      [row.name],
    );
    const reservation = await registry.reserve({
      sourceEntity: "dioceses",
      legacyId: row.id,
      targetService: "identity",
      targetEntity: "diocese",
      targetTable: "identity.dioceses",
      row,
      existingId: existing,
    });
    if (reservation.unchanged) stats.unchanged += 1;
    else {
      await pools.identity.query(
        `INSERT INTO identity.dioceses (id, name, is_active, created_at, updated_at)
         VALUES ($1, $2, TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, is_active = TRUE, updated_at = CURRENT_TIMESTAMP`,
        [reservation.targetId, row.name],
      );
      await registry.complete({
        sourceEntity: "dioceses",
        legacyId: row.id,
        targetService: "identity",
        checksum: reservation.checksum,
      });
      stats.insertedOrUpdated += 1;
    }
  }

  const knownUsers=new Set(tables.users.map((row)=>Number(row.id)));
  const referenced=[];
  for (const [table,columns] of Object.entries({
    groups:["owner_id"],groups_users:["user_id"],groups_posts:["user_id"],groups_posts_comments:["user_id"],
    messenger:["sender_id","recipient_id"],support:["sender_id","recipient_id"],
    translations:["owner_id","bless_user_id"],translations_blessed:["bless_user_id"],
    translations_chats:["user_id"],translations_users:["user_id"],translations_users_likes:["user_id"],
  })) for (const row of tables[table]??[]) for (const column of columns) {
    if (Number(row[column])>0&&!knownUsers.has(Number(row[column]))) referenced.push(Number(row[column]));
  }
  const tombstoneIds=[...new Set(referenced)].sort((left,right)=>left-right);
  for (const legacyId of tombstoneIds) {
    const synthetic={id:legacyId,legacyMissing:true,status:"deleted"};
    const reservation=await registry.reserve({ sourceEntity:"users",legacyId,targetService:"identity",targetEntity:"user",
      targetTable:"identity.users",row:synthetic });
    await pools.identity.query(
      `INSERT INTO identity.users (id,account_kind,status,status_changed_at,deleted_at,deleted_reason,created_at,updated_at)
       VALUES ($1,'layperson','deleted',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,
         'Legacy row отсутствует; создана техническая tombstone-запись для сохранения связанного контента',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
       ON CONFLICT (id) DO UPDATE SET status='deleted',deleted_at=COALESCE(identity.users.deleted_at,CURRENT_TIMESTAMP),
         deleted_reason=EXCLUDED.deleted_reason,updated_at=CURRENT_TIMESTAMP`,[reservation.targetId]);
    await pools.identity.query(
      `INSERT INTO identity.user_profiles (user_id,display_name,social_links)
       VALUES ($1,$2,'{}'::jsonb) ON CONFLICT (user_id) DO NOTHING`,
      [reservation.targetId,`Удалённый пользователь #${legacyId}`]);
    await pools.community.query(
      `INSERT INTO community.identity_subject_states (user_id,status,last_version,updated_at)
       VALUES ($1,'DELETED',1,CURRENT_TIMESTAMP)
       ON CONFLICT (user_id) DO UPDATE SET status='DELETED',last_version=GREATEST(community.identity_subject_states.last_version,1),updated_at=CURRENT_TIMESTAMP`,
      [reservation.targetId]);
    await pools.prayer.query(
      `INSERT INTO prayer.identity_subject_states (user_id,version,blocked,deleted,occurred_at,updated_at)
       VALUES ($1,1,FALSE,TRUE,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
       ON CONFLICT (user_id) DO UPDATE SET deleted=TRUE,version=GREATEST(prayer.identity_subject_states.version,1),updated_at=CURRENT_TIMESTAMP`,
      [reservation.targetId]);
    await registry.complete({ sourceEntity:"users",legacyId,targetService:"identity",checksum:reservation.checksum,
      metadata:{tombstone:true,reason:"missing legacy users row referenced by retained content"} });
    stats.insertedOrUpdated+=1;
  }
  stats.tombstones=tombstoneIds.length;

  for (const row of tables.users) {
    const dioceseId = Number(row.dioceses_id) === 0
      ? null
      : await registry.targetId("dioceses", row.dioceses_id, "identity");
    if (Number(row.dioceses_id) !== 0 && !dioceseId) {
      stats.skipped += 1;
      continue;
    }
    const email = nullable(row.email)?.toLowerCase() ?? null;
    const existing = email
      ? await existingId(pools.identity, "SELECT id::text FROM identity.users WHERE lower(email) = lower($1)", [email])
      : null;
    const reservation = await registry.reserve({
      sourceEntity: "users",
      legacyId: row.id,
      targetService: "identity",
      targetEntity: "user",
      targetTable: "identity.users",
      row,
      existingId: existing,
    });
    if (reservation.unchanged) {
      stats.unchanged += 1;
      continue;
    }
    const status = statusMap.get(Number(row.status_id)) ?? "pending";
    const targetId = reservation.targetId;
    await pools.identity.query(
      `INSERT INTO identity.users (
         id, email, password_hash, account_kind, status, email_verified_at,
         status_changed_at, blocked_at, deleted_at, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5,
          CASE WHEN $5 = 'active' THEN $6::timestamptz ELSE NULL END,
          $6::timestamptz,
          CASE WHEN $5 = 'blocked' THEN $6::timestamptz ELSE NULL END,
          CASE WHEN $5 = 'deleted' THEN $6::timestamptz ELSE NULL END,
          $6::timestamptz, $6::timestamptz)
       ON CONFLICT (id) DO UPDATE SET
         email = EXCLUDED.email, password_hash = EXCLUDED.password_hash,
         account_kind = EXCLUDED.account_kind, status = EXCLUDED.status,
         email_verified_at = EXCLUDED.email_verified_at, blocked_at = EXCLUDED.blocked_at,
         deleted_at = EXCLUDED.deleted_at, updated_at = CURRENT_TIMESTAMP`,
      [targetId, email, passwordHash(row.password), accountKindMap.get(Number(row.type_id)) ?? "layperson", status, row.date_add],
    );
    const avatarPath = [...uploadPaths].find((value) => value.match(new RegExp(`^users/${row.id}\\.[^.]+$`)));
    const socialLinks = Object.fromEntries(
      [
        ["vkontakte", row.vkontakte],
        ["odnoklassniki", row.odnoklassniki],
        ["telegram", row.telegram],
        ["max", row.max ? String(row.max) : ""],
      ].filter(([, value]) => nullable(value) !== null),
    );
    await pools.identity.query(
      `INSERT INTO identity.user_profiles (
         user_id, display_name, phone, address, diocese_id, church_name, church_address,
         supervisor_name, supervisor_phone, avatar_storage_key, social_links, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::timestamptz, $12::timestamptz)
       ON CONFLICT (user_id) DO UPDATE SET
         display_name = EXCLUDED.display_name, phone = EXCLUDED.phone, address = EXCLUDED.address,
         diocese_id = EXCLUDED.diocese_id, church_name = EXCLUDED.church_name,
         church_address = EXCLUDED.church_address, supervisor_name = EXCLUDED.supervisor_name,
         supervisor_phone = EXCLUDED.supervisor_phone, avatar_storage_key = EXCLUDED.avatar_storage_key,
         social_links = EXCLUDED.social_links, updated_at = CURRENT_TIMESTAMP`,
      [
        targetId,
        nullable(row.name) ?? email ?? `Пользователь ${row.id}`,
        phone(row.phone),
        nullable(row.address),
        dioceseId,
        nullable(row.hram_name),
        nullable(row.hram_address),
        nullable(row.nast_name),
        phone(row.nast_phone),
        avatarPath ? `legacy/${avatarPath}` : null,
        JSON.stringify(socialLinks),
        row.date_add,
      ],
    );
    await pools.identity.query(
      `INSERT INTO identity.user_preferences (user_id,notifications_enabled,locale,timezone,updated_at)
       VALUES ($1,$2,'ru','Europe/Moscow',$3::timestamptz)
       ON CONFLICT (user_id) DO UPDATE SET notifications_enabled=EXCLUDED.notifications_enabled,
         locale='ru',timezone='Europe/Moscow',updated_at=CURRENT_TIMESTAMP`,
      [targetId,Boolean(row.can_take_notify),row.date_add],
    );
    const reviewStatus = Number(row.type_id) === 1 || Number(row.type_id) === 4
      ? "not_required"
      : Number(row.status_id) === 5
        ? "pending"
        : Number(row.status_id) === 2
          ? "approved"
          : "rejected";
    await pools.identity.query(
      `INSERT INTO identity.account_reviews (user_id,status,submitted_at,reviewed_at,reason,metadata,updated_at)
       VALUES ($1,$2,$3::timestamptz,
         CASE WHEN $2 IN ('approved','rejected') THEN $3::timestamptz ELSE NULL END,
         CASE WHEN $2='rejected' THEN 'Перенесено из legacy PHP с неактивным статусом' ELSE NULL END,
         $4::jsonb,$3::timestamptz)
       ON CONFLICT (user_id) DO UPDATE SET status=EXCLUDED.status,reviewed_at=EXCLUDED.reviewed_at,
         reason=EXCLUDED.reason,metadata=EXCLUDED.metadata,updated_at=CURRENT_TIMESTAMP`,
      [targetId,reviewStatus,row.date_add,JSON.stringify({legacyStatusId:row.status_id,legacyTypeId:row.type_id})],
    );
    await pools.community.query(
      `INSERT INTO community.identity_subject_states (user_id,status,last_version,updated_at)
       VALUES ($1,$2,1,$3::timestamptz)
       ON CONFLICT (user_id) DO UPDATE SET status=EXCLUDED.status,
         last_version=GREATEST(community.identity_subject_states.last_version,1),updated_at=EXCLUDED.updated_at`,
      [targetId,status.toUpperCase(),row.date_add],
    );
    await pools.prayer.query(
      `INSERT INTO prayer.identity_subject_states (user_id,version,blocked,deleted,occurred_at,updated_at)
       VALUES ($1,1,$2,$3,$4::timestamptz,$4::timestamptz)
       ON CONFLICT (user_id) DO UPDATE SET blocked=EXCLUDED.blocked,deleted=EXCLUDED.deleted,
         version=GREATEST(prayer.identity_subject_states.version,1),occurred_at=EXCLUDED.occurred_at,updated_at=EXCLUDED.updated_at`,
      [targetId,status === "blocked",status === "deleted",row.date_add],
    );
    const roleCodes = ["user",...(Number(row.can_bless) ? ["blesser"] : []),...(Number(row.type_id) === 4 ? ["admin"] : [])];
    for (const roleCode of roleCodes) {
      await pools.identity.query(
        `INSERT INTO identity.user_roles (user_id, role_id, granted_at)
         SELECT $1, role.id, $2::timestamptz FROM identity.roles AS role
         WHERE role.code = $3
           AND NOT EXISTS (
             SELECT 1 FROM identity.user_roles AS assignment
             WHERE assignment.user_id = $1 AND assignment.role_id = role.id AND assignment.revoked_at IS NULL
           )`,
        [targetId,row.date_add,roleCode],
      );
    }
    await registry.complete({
      sourceEntity: "users",
      legacyId: row.id,
      targetService: "identity",
      checksum: reservation.checksum,
      metadata: { legacyStatusId: row.status_id, legacyTypeId: row.type_id },
    });
    stats.insertedOrUpdated += 1;
  }
  return stats;
}
