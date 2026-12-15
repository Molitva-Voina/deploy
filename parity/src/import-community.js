import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { resolveLegacySupportRoute } from "./legacy-support.js";

const hash = (value) => createHash("sha256").update(value).digest("hex");

function encryptToken(token, secret) {
  if (!secret) throw new Error("COMMUNITY_INVITATION_ENCRYPTION_KEY is required to preserve legacy group invitations");
  const key = createHash("sha256").update(secret).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString("base64url")).join(".");
}

async function userId(registry, legacyId) {
  return registry.targetId("users", legacyId, "identity");
}

async function mappedInsert({ pools, registry, sourceEntity, targetEntity, targetTable, row, sql, values, metadata,
  existingId, force = false }) {
  const reservation = await registry.reserve({
    sourceEntity, legacyId: row.id, targetService: "community", targetEntity, targetTable, row, existingId,
  });
  if (!reservation.unchanged || force) await pools.community.query(sql, [reservation.targetId, ...values]);
  await registry.complete({ sourceEntity, legacyId: row.id, targetService: "community",
    checksum: reservation.checksum, metadata });
  return { id: reservation.targetId, unchanged: reservation.unchanged };
}

export async function importCommunity({ pools, registry, tables, uploads, environment = process.env }) {
  const stats = { insertedOrUpdated: 0, unchanged: 0, skipped: 0 };
  const supportAgents=[];
  const supportAdminLegacyIds = new Set();
  for (const user of tables.users.filter((row)=>Number(row.type_id)===4)) {
    supportAdminLegacyIds.add(String(user.id));
    const mapped=await userId(registry,user.id);
    if (mapped) supportAgents.push({legacyId:user.id,targetId:mapped});
  }
  for (const row of tables.groups) {
    const ownerId = await userId(registry, row.owner_id);
    if (!ownerId) { stats.skipped += 1; continue; }
    const avatar = uploads.files.find((file) => file.path.match(new RegExp(`^groups/${row.id}/logo\\.[^.]+$`)));
    let existingGroupId=null;
    if (row.invite) {
      const existing=await pools.community.query(
        "SELECT group_id::text AS id FROM community.group_invitations WHERE token_hash=$1",[hash(row.invite)]);
      existingGroupId=existing.rows[0]?.id??null;
    }
    const result = await mappedInsert({
      pools, registry, sourceEntity: "groups", targetEntity: "group", targetTable: "community.groups", row,
      sql: `INSERT INTO community.groups
              (id,group_type,status,created_by_user_id,name,description,allow_comments,avatar_storage_key,created_at,updated_at)
            VALUES ($1,$2,'active',$3,$4,$5,$6,$7,$8::timestamptz,$8::timestamptz)
            ON CONFLICT (id) DO UPDATE SET group_type=EXCLUDED.group_type,status='active',
              created_by_user_id=EXCLUDED.created_by_user_id,name=EXCLUDED.name,
              description=EXCLUDED.description,allow_comments=EXCLUDED.allow_comments,
              avatar_storage_key=EXCLUDED.avatar_storage_key,
              updated_at=CURRENT_TIMESTAMP`,
      values: [Number(row.type) === 2 ? "invite_only" : "public", ownerId, row.name, row.description,
        Boolean(row.allow_comments), avatar ? `legacy/${avatar.path}` : null, row.date_add],
      existingId:existingGroupId,
    });
    await pools.community.query(
      `INSERT INTO community.group_members
        (group_id,user_id,role,status,can_publish,can_create_prayer,can_manage_settings,joined_at,created_at,updated_at)
       VALUES ($1,$2,'owner','active',TRUE,TRUE,TRUE,$3::timestamptz,$3::timestamptz,$3::timestamptz)
       ON CONFLICT (group_id,user_id) DO UPDATE SET role='owner',status='active',can_publish=TRUE,
        can_create_prayer=TRUE,can_manage_settings=TRUE,updated_at=CURRENT_TIMESTAMP`,
      [result.id, ownerId, row.date_add],
    );
    if (row.invite) {
      const invitationId = `${row.id}:legacy`;
      const invitationHash=hash(row.invite);
      const existingInvitation=await pools.community.query(
        "SELECT id::text AS id FROM community.group_invitations WHERE token_hash=$1",[invitationHash]);
      const reservation = await registry.reserve({ sourceEntity: "group_invitations", legacyId: invitationId,
        targetService: "community", targetEntity: "group_invitation", targetTable: "community.group_invitations",
        row: { group_id: row.id, invite: row.invite },existingId:existingInvitation.rows[0]?.id??null });
      await pools.community.query(
        `INSERT INTO community.group_invitations
          (id,group_id,token_hash,token_ciphertext,legacy_permanent,created_by_user_id,max_uses,expires_at,created_at)
         VALUES ($1,$2,$3,$4,TRUE,$5,NULL,NULL,$6::timestamptz)
         ON CONFLICT (id) DO UPDATE SET token_hash=EXCLUDED.token_hash,
          token_ciphertext=EXCLUDED.token_ciphertext,legacy_permanent=TRUE,revoked_at=NULL`,
        [reservation.targetId,result.id,invitationHash,encryptToken(row.invite, environment.COMMUNITY_INVITATION_ENCRYPTION_KEY),ownerId,row.date_add],
      );
      await registry.complete({ sourceEntity: "group_invitations", legacyId: invitationId,
        targetService: "community", checksum: reservation.checksum });
    }
    stats[result.unchanged ? "unchanged" : "insertedOrUpdated"] += 1;
  }

  for (const row of tables.groups_users) {
    const groupId = await registry.targetId("groups", row.group_id, "community");
    const memberId = await userId(registry, row.user_id);
    if (!groupId || !memberId) { stats.skipped += 1; continue; }
    await pools.community.query(
      `INSERT INTO community.group_members
        (group_id,user_id,role,status,joined_at,created_at,updated_at)
       VALUES ($1,$2,'member','active',$3::timestamptz,$3::timestamptz,$3::timestamptz)
       ON CONFLICT (group_id,user_id) DO UPDATE SET status='active',joined_at=EXCLUDED.joined_at,updated_at=CURRENT_TIMESTAMP`,
      [groupId,memberId,row.date_add],
    );
    await registry.bindComposite({ sourceEntity: "groups_users", legacyId: row.id, targetService: "community",
      targetEntity: "group_member", targetId: `${groupId}:${memberId}`, row });
    stats.insertedOrUpdated += 1;
  }

  for (const row of tables.groups_posts) {
    const groupId = await registry.targetId("groups", row.group_id, "community");
    const authorId = await userId(registry, row.user_id);
    if (!groupId || !authorId) { stats.skipped += 1; continue; }
    const result = await mappedInsert({
      pools,registry,sourceEntity:"groups_posts",targetEntity:"post",targetTable:"community.posts",row,
      sql:`INSERT INTO community.posts (id,group_id,author_user_id,title,body,status,created_at,updated_at)
           VALUES ($1,$2,$3,$4,$5,'published',$6::timestamptz,$6::timestamptz)
           ON CONFLICT (id) DO UPDATE SET group_id=EXCLUDED.group_id,author_user_id=EXCLUDED.author_user_id,
            title=EXCLUDED.title,body=EXCLUDED.body,status='published',updated_at=CURRENT_TIMESTAMP`,
      values:[groupId,authorId,row.title,row.message,row.date_add],
    });
    stats[result.unchanged ? "unchanged" : "insertedOrUpdated"] += 1;
  }

  for (const row of tables.groups_posts_comments) {
    const postId = await registry.targetId("groups_posts", row.post_id, "community");
    const authorId = await userId(registry, row.user_id);
    if (!postId || !authorId) { stats.skipped += 1; continue; }
    const result = await mappedInsert({
      pools,registry,sourceEntity:"groups_posts_comments",targetEntity:"post_comment",targetTable:"community.post_comments",row,
      sql:`INSERT INTO community.post_comments (id,post_id,author_user_id,body,status,created_at,updated_at)
           VALUES ($1,$2,$3,$4,'published',$5::timestamptz,$5::timestamptz)
           ON CONFLICT (id) DO UPDATE SET post_id=EXCLUDED.post_id,author_user_id=EXCLUDED.author_user_id,
            body=EXCLUDED.body,status='published',updated_at=CURRENT_TIMESTAMP`,
      values:[postId,authorId,row.message,row.date_add],
    });
    stats[result.unchanged ? "unchanged" : "insertedOrUpdated"] += 1;
  }

  const conversationCache = new Map();
  const ensureConversation = async (kind, legacyKey, firstUserId, secondUserId = null, createdAt) => {
    const key = `${kind}:${legacyKey}`;
    if (conversationCache.has(key)) return conversationCache.get(key);
    let existingId=null;
    if (kind === "messenger") {
      const [low,high]=[BigInt(firstUserId),BigInt(secondUserId)].sort((a,b)=>(a < b ? -1 : 1));
      const existing=await pools.community.query(
        "SELECT conversation_id::text AS id FROM community.direct_conversation_pairs WHERE user_low_id=$1 AND user_high_id=$2",
        [String(low),String(high)],
      );
      existingId=existing.rows[0]?.id??null;
    }
    const reservation = await registry.reserve({ sourceEntity: `${kind}_conversations`,legacyId:legacyKey,
      targetService:"community",targetEntity:"conversation",targetTable:"community.conversations",
      row:{ kind,legacyKey,firstUserId,secondUserId },existingId });
    await pools.community.query(
      `INSERT INTO community.conversations
        (id,conversation_type,status,created_by_user_id,title,created_at,updated_at)
       VALUES ($1,$2,'open',$3,$4,$5::timestamptz,$5::timestamptz)
       ON CONFLICT (id) DO UPDATE SET updated_at=GREATEST(community.conversations.updated_at,EXCLUDED.updated_at)`,
      [reservation.targetId,kind === "messenger" ? "direct" : "support",firstUserId,
        kind === "support" ? "Поддержка" : null,createdAt],
    );
    const members = [...new Set([firstUserId,secondUserId].filter(Boolean))];
    for (const member of members) {
      await pools.community.query(
        `INSERT INTO community.conversation_members (conversation_id,user_id,role,joined_at)
         VALUES ($1,$2,$3,$4::timestamptz) ON CONFLICT (conversation_id,user_id) DO NOTHING`,
        [reservation.targetId,member,kind === "support" && member === secondUserId ? "support_agent" : "member",createdAt],
      );
    }
    if (kind === "messenger") {
      const [low,high] = [BigInt(firstUserId),BigInt(secondUserId)].sort((a,b)=>(a < b ? -1 : 1));
      await pools.community.query(
        `INSERT INTO community.direct_conversation_pairs (conversation_id,user_low_id,user_high_id)
         VALUES ($1,$2,$3) ON CONFLICT (user_low_id,user_high_id) DO UPDATE SET conversation_id=EXCLUDED.conversation_id`,
        [reservation.targetId,String(low),String(high)],
      );
    }
    await registry.complete({ sourceEntity:`${kind}_conversations`,legacyId:legacyKey,
      targetService:"community",checksum:reservation.checksum });
    conversationCache.set(key,reservation.targetId);
    return reservation.targetId;
  };

  for (const source of ["messenger","support"]) {
    for (const row of tables[source]) {
      const senderId = await userId(registry,row.sender_id);
      let recipientId;
      let supportRoute = null;
      if (source === "support") {
        supportRoute = resolveLegacySupportRoute(row, supportAdminLegacyIds, String(supportAgents[0]?.legacyId ?? ""));
        if (supportRoute) recipientId = await userId(registry, supportRoute.agentLegacyId);
      } else {
        recipientId = await userId(registry,row.recipient_id);
      }
      if (!senderId || !recipientId) { stats.skipped += 1; continue; }
      const pair = [BigInt(senderId),BigInt(recipientId)].sort((a,b)=>(a < b ? -1 : 1)).map(String);
      const subjectId = source === "support" ? await userId(registry, supportRoute.subjectLegacyId) : null;
      if (source === "support" && !subjectId) { stats.skipped += 1; continue; }
      const legacyKey = source === "messenger" ? pair.join(":") : supportRoute.subjectLegacyId;
      const conversationId = await ensureConversation(source,legacyKey,
        source === "support" ? subjectId : senderId, recipientId,row.date_create);
      if (source === "support" && supportAdminLegacyIds.has(String(row.sender_id))) {
        await pools.community.query(
          `INSERT INTO community.conversation_members (conversation_id,user_id,role,joined_at)
           VALUES ($1,$2,'support_agent',$3::timestamptz)
           ON CONFLICT (conversation_id,user_id) DO UPDATE SET role='support_agent'`,
          [conversationId, senderId, row.date_create],
        );
      }
      const result = await mappedInsert({
        pools,registry,sourceEntity:source,targetEntity:"message",targetTable:"community.messages",row,
        sql:`INSERT INTO community.messages (id,conversation_id,sender_user_id,body,status,created_at)
             VALUES ($1,$2,$3,$4,'published',$5::timestamptz)
             ON CONFLICT (id) DO UPDATE SET conversation_id=EXCLUDED.conversation_id,
              sender_user_id=EXCLUDED.sender_user_id,body=EXCLUDED.body,status='published'`,
        values:[conversationId,senderId,row.message,row.date_create],force:source === "support",
        metadata:{ legacyFilename:row.filename,legacyIsFile:Boolean(row.is_file),migrationVersion:"legacy-v4" },
      });
      stats[result.unchanged ? "unchanged" : "insertedOrUpdated"] += 1;
    }
  }
  const validSupportSubjects = new Set(tables.support
    .map((row) => resolveLegacySupportRoute(row, supportAdminLegacyIds, String(supportAgents[0]?.legacyId ?? "")))
    .filter(Boolean)
    .map((route) => route.subjectLegacyId));
  const legacySupportConversations = await pools.content.query(
    `SELECT legacy_id,target_id FROM content.legacy_id_mappings
     WHERE source_system='php' AND source_entity='support_conversations' AND target_service='community'`,
  );
  stats.removedObsoleteSupportConversations = 0;
  for (const mapping of legacySupportConversations.rows) {
    if (validSupportSubjects.has(mapping.legacy_id)) continue;
    const messages = await pools.community.query(
      "SELECT 1 FROM community.messages WHERE conversation_id=$1 LIMIT 1", [mapping.target_id],
    );
    if (messages.rowCount) continue;
    await pools.community.query("DELETE FROM community.conversations WHERE id=$1", [mapping.target_id]);
    await pools.content.query(
      `DELETE FROM content.legacy_id_mappings
       WHERE source_system='php' AND source_entity='support_conversations'
         AND target_service='community' AND legacy_id=$1`,
      [mapping.legacy_id],
    );
    stats.removedObsoleteSupportConversations += 1;
  }
  return stats;
}
