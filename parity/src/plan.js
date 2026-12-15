import { rowsChecksum } from "./snapshot.js";

export const IMPORT_TABLES = [
  "dioceses",
  "users_statuses",
  "users_types",
  "users_employments",
  "users",
  "groups",
  "groups_users",
  "groups_posts",
  "groups_posts_comments",
  "messenger",
  "support",
  "prayers_category",
  "prayers_texts",
  "translations_statuses",
  "translations",
  "translations_blessed",
  "translations_chats",
  "translations_ban",
  "translations_speakers",
  "translations_users",
  "translations_users_likes",
  "library_books",
  "pages_types",
  "seo_domains",
  "pages",
  "settings_contacts",
  "settings_agree",
  "settings_main",
  "settings_email",
  "settings_mediaserver",
  "settings_email_templates_types",
  "settings_email_templates",
  "contacts_requests_statuses",
  "contacts_requests",
];

const relationships = [
  ["users", "dioceses_id", "dioceses", "id", { zeroIsNull: true }],
  ["groups", "owner_id", "users", "id"],
  ["groups_users", "group_id", "groups", "id"],
  ["groups_users", "user_id", "users", "id"],
  ["groups_posts", "group_id", "groups", "id"],
  ["groups_posts", "user_id", "users", "id"],
  ["groups_posts_comments", "group_id", "groups", "id"],
  ["groups_posts_comments", "post_id", "groups_posts", "id"],
  ["groups_posts_comments", "user_id", "users", "id"],
  ["messenger", "sender_id", "users", "id"],
  ["messenger", "recipient_id", "users", "id"],
  ["support", "sender_id", "users", "id", { zeroIsNull: true }],
  ["support", "recipient_id", "users", "id", { zeroIsNull: true }],
  ["prayers_texts", "category_id", "prayers_category", "id"],
  ["translations", "owner_id", "users", "id"],
  ["translations", "bless_user_id", "users", "id", { zeroIsNull: true }],
  ["translations", "prayers_category_id", "prayers_category", "id", { zeroIsNull: true }],
  ["translations", "prayers_texts_id", "prayers_texts", "id", { zeroIsNull: true }],
  ["translations_blessed", "translation_id", "translations", "id"],
  ["translations_blessed", "bless_user_id", "users", "id"],
  ["translations_chats", "translation_id", "translations", "id"],
  ["translations_chats", "user_id", "users", "id"],
  ["translations_users", "translation_id", "translations", "id"],
  ["translations_users", "user_id", "users", "id"],
  ["translations_users_likes", "translation_id", "translations", "id"],
  ["translations_users_likes", "user_id", "users", "id"],
  ["pages", "domain_id", "seo_domains", "id"],
  ["pages", "page_type_id", "pages_types", "id", { zeroIsNull: true }],
  ["contacts_requests", "user_id", "users", "id", { zeroIsNull: true }],
];

function findOrphans(tables) {
  const orphans = [];
  for (const [childTable, childColumn, parentTable, parentColumn, options = {}] of relationships) {
    const parentIds = new Set((tables[parentTable] ?? []).map((row) => String(row[parentColumn])));
    for (const row of tables[childTable] ?? []) {
      const value = row[childColumn];
      if (value === null || value === undefined || (options.zeroIsNull && Number(value) === 0)) continue;
      if (!parentIds.has(String(value))) {
        orphans.push({
          childTable,
          childId: String(row.id ?? `${row.translation_id}:${row.user_id}`),
          childColumn,
          missingValue: String(value),
          parentTable,
          parentColumn,
          disposition:parentTable==="users"?"create-deleted-tombstone":"skip-child-row",
        });
      }
    }
  }
  return orphans;
}

function findDuplicateIds(tables) {
  const duplicates = [];
  for (const [table, rows] of Object.entries(tables)) {
    const seen = new Set();
    for (const row of rows) {
      if (row.id === undefined) continue;
      const id = String(row.id);
      if (seen.has(id)) duplicates.push({ table, id });
      seen.add(id);
    }
  }
  return duplicates;
}

function findUploadOrphans(tables, uploads) {
  const entityIds = {
    library: new Set((tables.library_books ?? []).map((row) => String(row.id))),
    users: new Set((tables.users ?? []).map((row) => String(row.id))),
    groups: new Set((tables.groups ?? []).map((row) => String(row.id))),
    translations: new Set((tables.translations ?? []).map((row) => String(row.id))),
  };
  return uploads.files.flatMap((file) => {
    const match = file.path.match(/^(library|users|groups|translations)\/(\d+)(?:\/logo)?\.[^.]+$/);
    if (!match || entityIds[match[1]]?.has(match[2])) return [];
    return [{ path: file.path, entityType: match[1], missingLegacyId: match[2] }];
  });
}

function expectedImportCounts(tables) {
  const ids=(table)=>new Set((tables[table]??[]).map((row)=>String(row.id)));
  const users=ids("users");
  for (const [table,columns] of Object.entries({groups:["owner_id"],groups_users:["user_id"],groups_posts:["user_id"],
    groups_posts_comments:["user_id"],messenger:["sender_id","recipient_id"],support:["sender_id","recipient_id"],
    translations:["owner_id","bless_user_id"],translations_blessed:["bless_user_id"],translations_chats:["user_id"],
    translations_users:["user_id"],translations_users_likes:["user_id"]}))
    for (const row of tables[table]??[]) for (const column of columns) if (Number(row[column])>0) users.add(String(row[column]));
  const categories=ids("prayers_category");
  const prayerTexts=ids("prayers_texts");
  const groups=new Set((tables.groups??[]).filter((row)=>users.has(String(row.owner_id))).map((row)=>String(row.id)));
  const posts=new Set((tables.groups_posts??[]).filter((row)=>groups.has(String(row.group_id))&&users.has(String(row.user_id))).map((row)=>String(row.id)));
  const translations=new Set((tables.translations??[]).filter((row)=>users.has(String(row.owner_id)))
    .map((row)=>String(row.id)));
  const bothUsers=(row)=>users.has(String(row.sender_id))&&users.has(String(row.recipient_id));
  const supportUsers=(row)=>users.has(String(row.sender_id))&&(Number(row.recipient_id)===0||users.has(String(row.recipient_id)));
  return {
    identity:{dioceses:(tables.dioceses??[]).length,users:(tables.users??[]).length,tombstoneUsers:users.size-(tables.users??[]).length},
    content:{prayerCategories:categories.size,prayerTexts:prayerTexts.size,libraryBooks:(tables.library_books??[]).length,
      pages:(tables.pages??[]).length,legalDocuments:(tables.settings_agree??[]).length,
      emailTemplates:(tables.settings_email_templates??[]).length,occupations:(tables.users_employments??[]).length,
      contactRequests:(tables.contacts_requests??[]).length},
    community:{groups:groups.size,groupMemberships:(tables.groups_users??[]).filter((row)=>groups.has(String(row.group_id))&&users.has(String(row.user_id))).length,
      posts:posts.size,comments:(tables.groups_posts_comments??[]).filter((row)=>posts.has(String(row.post_id))&&users.has(String(row.user_id))).length,
      directMessages:(tables.messenger??[]).filter(bothUsers).length,supportMessages:(tables.support??[]).filter(supportUsers).length},
    prayer:{sessions:translations.size,memberships:(tables.translations_users??[]).filter((row)=>translations.has(String(row.translation_id))&&users.has(String(row.user_id))).length,
      messages:(tables.translations_chats??[]).filter((row)=>translations.has(String(row.translation_id))&&users.has(String(row.user_id))).length,
      likes:(tables.translations_users_likes??[]).filter((row)=>translations.has(String(row.translation_id))&&users.has(String(row.user_id))).length,
      approvals:(tables.translations_blessed??[]).filter((row)=>translations.has(String(row.translation_id))&&users.has(String(row.bless_user_id))).length},
  };
}

export function buildPlan({ tables, schemaTables, source, uploads }) {
  const tableManifest = Object.fromEntries(
    IMPORT_TABLES.map((table) => [
      table,
      { rows: (tables[table] ?? []).length, checksumSha256: rowsChecksum(tables[table] ?? []) },
    ]),
  );
  const relationalOrphans = findOrphans(tables);
  const uploadOrphans = findUploadOrphans(tables, uploads);
  const duplicateIds = findDuplicateIds(tables);
  const blockers = [];
  if (!schemaTables.includes("users_employments")) {
    blockers.push({
      code: "MISSING_USERS_EMPLOYMENTS_EXPORT",
      message: "The supplied PHP dump has no users_employments table; occupation labels cannot be reconstructed.",
      resolution: "Supply a users_employments export or an approved legacy employment ID-to-label mapping.",
    });
  }
  if (duplicateIds.length > 0) {
    blockers.push({ code: "DUPLICATE_PRIMARY_KEYS", count: duplicateIds.length });
  }
  const unresolvedRelations=relationalOrphans.filter((item)=>item.disposition==="skip-child-row");
  if (unresolvedRelations.length) blockers.push({
    code:"ORPHAN_RELATION_DECISIONS_REQUIRED",
    count:unresolvedRelations.length,
    message:"Legacy child rows reference groups/translations absent from the export; applying a discard policy requires an explicit product-owner decision.",
    resolution:"Provide the missing parent rows or approve the exact orphan list in the dry-run report.",
  });
  if (uploadOrphans.length) blockers.push({
    code:"UPLOAD_ORPHAN_DECISIONS_REQUIRED",
    count:uploadOrphans.length,
    message:"Files without exported parent records are quarantined, but apply requires an explicit decision for the exact list (including library ID 73).",
    resolution:"Provide missing parent rows or approve quarantine/deletion for each file listed in the dry-run report.",
  });
  return {
    version: 1,
    source,
    uploads: {
      root: uploads.root,
      count: uploads.count,
      totalBytes: uploads.totalBytes,
      checksumSha256: uploads.checksumSha256,
    },
    tables: tableManifest,
    totals: {
      rows: Object.values(tableManifest).reduce((total, table) => total + table.rows, 0),
      relationalOrphans: relationalOrphans.length,
      unresolvedRelationalOrphans: relationalOrphans.filter((item)=>item.disposition==="skip-child-row").length,
      uploadOrphans: uploadOrphans.length,
      duplicateIds: duplicateIds.length,
    },
    expectedImportCounts:expectedImportCounts(tables),
    relationalOrphans,
    uploadOrphans,
    duplicateIds,
    blockers,
    policy: {
      orphanRows: "skip-and-report",
      orphanFiles: "quarantine-and-report",
      changedSourceRows: "update-mapped-target",
      unchangedSourceRows: "skip",
      rollback: "forward-fix-by-replaying-corrected-snapshot",
      legacySecrets: "never-exported-to-report-or-target-database; replace through runtime secret configuration",
      missingReferencedUsers: "create-deleted-tombstone-without-inventing-personal-data",
    },
  };
}
