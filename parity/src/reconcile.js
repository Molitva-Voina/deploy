import { rowsChecksum } from "./snapshot.js";
import { buildLegacyPageDocument, legacyPageSlugs } from "./import-content.js";
import { normalizeLegacySession } from "./legacy-prayer.js";
import { resolveLegacySupportRoute } from "./legacy-support.js";

import landing from "./landing-document-v1.cjs";

export function revisionEvidence(revision) {
  if (!revision?.document || !revision.seo) return {};
  return {
    checksum: revision.checksum,
    actualChecksum: landing.checksum(revision.document, revision.seo),
    documentValid: landing.validateLandingDocument(revision.document).errors.length === 0,
    seoValid: landing.validateSeo(revision.seo, revision.domain_name).valid,
  };
}

const targets = [
  ["identity","dioceses","diocese","identity.dioceses"],
  ["identity","users","user","identity.users"],
  ["content","prayers_category","prayer_category","content.prayer_categories"],
  ["content","prayers_texts","prayer_text","content.prayer_texts"],
  ["content","seo_domains","seo_domain","content.seo_domains"],
  ["content","pages_types","page_type","content.page_types"],
  ["content","pages","page","content.pages"],
  ["content","library_books","library_book","content.library_books"],
  ["content","settings_agree","legal_document","content.legal_documents"],
  ["content","settings_email_templates","email_template","content.email_templates"],
  ["content","users_employments","occupation","content.occupations"],
  ["content","contacts_requests","contact_request","content.contact_requests"],
  ["community","groups","group","community.groups"],
  ["community","groups_posts","post","community.posts"],
  ["community","groups_posts_comments","post_comment","community.post_comments"],
  ["community","messenger","message","community.messages"],
  ["community","support","message","community.messages"],
  ["prayer","translations","prayer_session","prayer.prayer_sessions"],
  ["prayer","translations_chats","session_message","prayer.session_messages"],
];

const keyedTargets=[
  ["prayer","translations_blessed","session_approval","prayer.session_approvals","session_id"],
];

const compositeTargets=[
  ["community","groups_users","group_member","community.group_members",["group_id","user_id"]],
  ["prayer","translations_users","session_member","prayer.session_members",["session_id","user_id"]],
  ["prayer","translations_users_likes","session_like","prayer.session_likes",["session_id","user_id"]],
];

const statusMap=new Map([[1,"pending"],[2,"active"],[3,"blocked"],[4,"deleted"],[5,"pending"]]);
const kindMap=new Map([[1,"layperson"],[2,"clergy"],[3,"church"],[4,"layperson"]]);
const nullish=(value)=>value===""||value===0||value===null?null:value;
const comparable=(value)=>value instanceof Date?value.toISOString():value;

export async function reconcileImport({ pools, tables, plan, uploads, uploadStage }) {
  const entities={};
  let missingTargets=0;
  for (const [service,sourceEntity,targetEntity,table] of targets) {
    const mappings=await pools.content.query(
      `SELECT legacy_id,target_id,source_checksum FROM content.legacy_id_mappings
       WHERE source_system='php' AND source_entity=$1 AND target_service=$2 AND target_entity=$3
       ORDER BY legacy_id`,[sourceEntity,service,targetEntity]);
    const ids=mappings.rows.map((row)=>row.target_id);
    let present=[];
    if (ids.length) {
      const found=await pools[service].query(`SELECT id::text AS id FROM ${table} WHERE id=ANY($1::bigint[]) ORDER BY id`,[ids]);
      present=found.rows.map((row)=>row.id);
    }
    const presentSet=new Set(present);
    const missing=mappings.rows.filter((row)=>!presentSet.has(row.target_id)).map((row)=>({legacyId:row.legacy_id,targetId:row.target_id}));
    missingTargets+=missing.length;
    entities[`${service}.${sourceEntity}`]={
      mapped:mappings.rowCount,
      present:present.length,
      mappingChecksumSha256:rowsChecksum(mappings.rows),
      targetIdChecksumSha256:rowsChecksum(present),
      missing,
    };
  }
  for (const [service,sourceEntity,targetEntity,table,key] of keyedTargets) {
    const mappings=await pools.content.query(
      `SELECT legacy_id,target_id,source_checksum FROM content.legacy_id_mappings
       WHERE source_system='php' AND source_entity=$1 AND target_service=$2 AND target_entity=$3 ORDER BY legacy_id`,
      [sourceEntity,service,targetEntity]);
    const present=[];
    const missing=[];
    for (const row of mappings.rows) {
      const found=await pools[service].query(`SELECT 1 FROM ${table} WHERE ${key}=$1`,[row.target_id]);
      if (found.rowCount) present.push(row.target_id);
      else missing.push({legacyId:row.legacy_id,targetId:row.target_id});
    }
    missingTargets+=missing.length;
    entities[`${service}.${sourceEntity}`]={mapped:mappings.rowCount,present:present.length,
      mappingChecksumSha256:rowsChecksum(mappings.rows),targetIdChecksumSha256:rowsChecksum(present),missing};
  }
  for (const [service,sourceEntity,targetEntity,table,keys] of compositeTargets) {
    const mappings=await pools.content.query(
      `SELECT legacy_id,target_id,source_checksum FROM content.legacy_id_mappings
       WHERE source_system='php' AND source_entity=$1 AND target_service=$2 AND target_entity=$3 ORDER BY legacy_id`,
      [sourceEntity,service,targetEntity]);
    const present=[];
    const missing=[];
    for (const row of mappings.rows) {
      const values=row.target_id.split(":");
      if (values.length!==keys.length) { missing.push({legacyId:row.legacy_id,targetId:row.target_id,reason:"invalid composite mapping"}); continue; }
      const found=await pools[service].query(
        `SELECT 1 FROM ${table} WHERE ${keys.map((key,index)=>`${key}=$${index+1}`).join(" AND ")}`,values);
      if (found.rowCount) present.push(row.target_id);
      else missing.push({legacyId:row.legacy_id,targetId:row.target_id});
    }
    missingTargets+=missing.length;
    entities[`${service}.${sourceEntity}`]={mapped:mappings.rowCount,present:present.length,
      mappingChecksumSha256:rowsChecksum(mappings.rows),targetIdChecksumSha256:rowsChecksum(present),missing};
  }

  const expectedByEntity={
    "identity.dioceses":plan.expectedImportCounts.identity.dioceses,
    "identity.users":plan.expectedImportCounts.identity.users+plan.expectedImportCounts.identity.tombstoneUsers,
    "content.prayers_category":plan.expectedImportCounts.content.prayerCategories,
    "content.prayers_texts":plan.expectedImportCounts.content.prayerTexts,
    "content.seo_domains":tables.seo_domains.length,
    "content.pages_types":tables.pages_types.length,
    "content.pages":plan.expectedImportCounts.content.pages,
    "content.library_books":plan.expectedImportCounts.content.libraryBooks,
    "content.settings_agree":plan.expectedImportCounts.content.legalDocuments,
    "content.settings_email_templates":plan.expectedImportCounts.content.emailTemplates,
    "content.users_employments":plan.expectedImportCounts.content.occupations,
    "content.contacts_requests":plan.expectedImportCounts.content.contactRequests,
    "community.groups":plan.expectedImportCounts.community.groups,
    "community.groups_users":plan.expectedImportCounts.community.groupMemberships,
    "community.groups_posts":plan.expectedImportCounts.community.posts,
    "community.groups_posts_comments":plan.expectedImportCounts.community.comments,
    "community.messenger":plan.expectedImportCounts.community.directMessages,
    "community.support":plan.expectedImportCounts.community.supportMessages,
    "prayer.translations":plan.expectedImportCounts.prayer.sessions,
    "prayer.translations_chats":plan.expectedImportCounts.prayer.messages,
    "prayer.translations_blessed":plan.expectedImportCounts.prayer.approvals,
    "prayer.translations_users":plan.expectedImportCounts.prayer.memberships,
    "prayer.translations_users_likes":plan.expectedImportCounts.prayer.likes,
  };
  const countMismatches=[];
  for (const [key,expected] of Object.entries(expectedByEntity)) {
    const entity=entities[key];
    if (!entity||entity.mapped!==expected||entity.present!==expected) {
      countMismatches.push({entity:key,expected,mapped:entity?.mapped??0,present:entity?.present??0});
    }
    if (entity) entity.expected=expected;
  }

  const mappingCache=new Map();
  const mapped=async(sourceEntity,legacyId,service)=>{
    const key=`${service}:${sourceEntity}:${legacyId}`;
    if (!mappingCache.has(key)) {
      const result=await pools.content.query(
        `SELECT target_id FROM content.legacy_id_mappings
         WHERE source_system='php' AND source_entity=$1 AND legacy_id=$2 AND target_service=$3`,
        [sourceEntity,String(legacyId),service]);
      mappingCache.set(key,result.rows[0]?.target_id??null);
    }
    return mappingCache.get(key);
  };
  const fieldMismatches=[];
  const compare=(entity,legacyId,actual,expected)=>{
    for (const [field,value] of Object.entries(expected)) {
      const got=comparable(actual?.[field]);
      const want=comparable(value);
      if (got!==want) fieldMismatches.push({entity,legacyId:String(legacyId),field,expected:want,actual:got??null});
    }
  };

  for (const row of tables.users) {
    const id=await mapped("users",row.id,"identity");
    if (!id) continue;
    const target=await pools.identity.query(
      `SELECT users.email,users.status::text,users.account_kind::text,profile.display_name,
              profile.phone,profile.address,profile.church_name,profile.church_address,
              profile.supervisor_name,profile.supervisor_phone,profile.avatar_storage_key
       FROM identity.users AS users JOIN identity.user_profiles AS profile ON profile.user_id=users.id WHERE users.id=$1`,[id]);
    compare("identity.users",row.id,target.rows[0],{
      email:nullish(row.email)?.toLowerCase()??null,status:statusMap.get(Number(row.status_id))??"pending",
      account_kind:kindMap.get(Number(row.type_id))??"layperson",
      display_name:nullish(row.name)??nullish(row.email)?.toLowerCase()??`Пользователь ${row.id}`,
      phone:nullish(row.phone)===null?null:String(row.phone),address:nullish(row.address),
      church_name:nullish(row.hram_name),church_address:nullish(row.hram_address),
      supervisor_name:nullish(row.nast_name),supervisor_phone:nullish(row.nast_phone)===null?null:String(row.nast_phone),
      avatar_storage_key:(()=>{const file=uploads.files.find((item)=>new RegExp(`^users/${row.id}\\.[^.]+$`).test(item.path));
        return file?`legacy/${file.path}`:null;})(),
    });
    const roles=await pools.identity.query(
      `SELECT role.code FROM identity.user_roles assignment JOIN identity.roles role ON role.id=assignment.role_id
       WHERE assignment.user_id=$1 AND assignment.revoked_at IS NULL`,[id]);
    const actualRoles=new Set(roles.rows.map((value)=>value.code));
    for (const code of ["user",...(Number(row.can_bless)?["blesser"]:[]),...(Number(row.type_id)===4?["admin"]:[])])
      if (!actualRoles.has(code)) fieldMismatches.push({entity:"identity.user_roles",legacyId:String(row.id),field:"role",expected:code,actual:null});
  }

  const simpleChecks=[
    ["prayers_category","content","content.prayer_categories","name,sort_order",(row)=>({name:row.name,sort_order:Number(row.id)})],
    ["prayers_texts","content","content.prayer_texts","name,body,sort_order",(row)=>({name:row.name,body:row.text,sort_order:Number(row.id)})],
    ["library_books","content","content.library_books","name,description,status::text",(row)=>({name:row.name,description:row.description||null,status:Number(row.hide)===0?"published":"archived"})],
    ["groups","community","community.groups","name,description,allow_comments,group_type::text,avatar_storage_key",(row)=>{
      const file=uploads.files.find((item)=>new RegExp(`^groups/${row.id}/logo\\.[^.]+$`).test(item.path));
      return {name:row.name,description:row.description,allow_comments:Boolean(row.allow_comments),
        group_type:Number(row.type)===2?"invite_only":"public",avatar_storage_key:file?`legacy/${file.path}`:null};
    }],
    ["groups_posts","community","community.posts","title,body,status::text",(row)=>({title:row.title,body:row.message,status:"published"})],
    ["groups_posts_comments","community","community.post_comments","body,status::text",(row)=>({body:row.message,status:"published"})],
    ["messenger","community","community.messages","body,status::text",(row)=>({body:row.message,status:"published"})],
    ["support","community","community.messages","body,status::text",(row)=>({body:row.message,status:"published"})],
  ];
  for (const [sourceEntity,service,table,projection,expected] of simpleChecks) for (const row of tables[sourceEntity]??[]) {
    const id=await mapped(sourceEntity,row.id,service);
    if (!id) continue;
    const result=await pools[service].query(`SELECT ${projection} FROM ${table} WHERE id=$1`,[id]);
    compare(`${service}.${sourceEntity}`,row.id,result.rows[0],expected(row));
  }

  const legacySeoWarnings = [];
  const pageSlugs = legacyPageSlugs(tables.pages);
  for (const row of tables.pages) {
    const id=await mapped("pages",row.id,"content");
    if (!id) continue;
    const target=await pools.content.query(
      `SELECT page.slug,page.name,page.title,page.description,revision.checksum,revision.document,revision.seo,domain.domain_name
       FROM content.pages page JOIN content.seo_domains domain ON domain.id=page.domain_id LEFT JOIN content.page_revisions revision ON revision.id=page.published_revision_id
       WHERE page.id=$1`,[id]);
    const document=buildLegacyPageDocument(row);
    const seo={title:row.title,description:row.description,canonicalUrl:row.canonical_url};
    const revision = target.rows[0];
    const checksum = landing.checksum(document, seo);
    const seoValid = landing.validateSeo(seo, revision?.domain_name).valid;
    if (!seoValid) legacySeoWarnings.push(String(row.id));
    compare("content.pages",row.id,{...revision, ...revisionEvidence(revision)},{slug:pageSlugs.get(row.id),name:row.name,title:row.title,
      description:row.description||null,checksum,actualChecksum:checksum,documentValid:true,seoValid});
  }

  const prayers=new Map(tables.prayers_texts.map((row)=>[Number(row.id),row]));
  const categories=new Map(tables.prayers_category.map((row)=>[Number(row.id),row]));
  for (const row of tables.translations) {
    const id=await mapped("translations",row.id,"prayer");
    if (!id) continue;
    const prayer=prayers.get(Number(row.prayers_texts_id));
    const category=categories.get(Number(row.prayers_category_id));
    const prayerId=prayer?await mapped("prayers_texts",prayer.id,"content"):null;
    const categoryId=category?await mapped("prayers_category",category.id,"content"):null;
    const expected=normalizeLegacySession(row,{prayerText:prayer&&prayerId?{...prayer,targetId:prayerId}:null,
      category:category&&categoryId?{...category,targetId:categoryId}:null});
    const target=await pools.prayer.query(
      `SELECT name,description,visibility::text,format::text,urgency::text,status::text,prayer_source::text,
              prayer_name_snapshot,prayer_text_snapshot,planned_at,planned_end_at,started_at,ended_at,cancelled_at,
              cancellation_reason,recording_requested,transcription_requested
       FROM prayer.prayer_sessions WHERE id=$1`,[id]);
    compare("prayer.translations",row.id,target.rows[0],{
      name:row.name,description:row.description,visibility:expected.visibility,format:expected.format,
      urgency:expected.urgency,status:expected.status,prayer_source:expected.prayerSource,
      prayer_name_snapshot:expected.prayerNameSnapshot,prayer_text_snapshot:expected.prayerTextSnapshot,
      planned_at:expected.plannedAt,planned_end_at:expected.plannedEndAt,started_at:expected.startedAt,
      ended_at:expected.endedAt,cancelled_at:expected.cancelledAt,cancellation_reason:expected.cancellationReason,
      recording_requested:expected.recordingRequested,transcription_requested:expected.transcriptionRequested,
    });
    if (Number(row.roomID)!==0) {
      const integration=await pools.prayer.query(
        "SELECT media_room_external_id,status::text FROM prayer.session_integrations WHERE session_id=$1",[id]);
      compare("prayer.session_integrations",row.id,integration.rows[0],{
        media_room_external_id:String(row.roomID),status:["finished","cancelled"].includes(expected.status)?"closed":"ready",
      });
    }
    if (row.transcribation) {
      const job=await pools.prayer.query(
        "SELECT status::text,transcription_text FROM prayer.media_jobs WHERE idempotency_key=$1",
        [`legacy-translation-${row.id}-transcription`]);
      compare("prayer.media_jobs.transcription",row.id,job.rows[0],{status:"succeeded",transcription_text:row.transcribation});
    }
    if (row.saveMediaTranslationUrl) {
      const job=await pools.prayer.query(
        "SELECT status::text,result_storage_key FROM prayer.media_jobs WHERE idempotency_key=$1",
        [`legacy-translation-${row.id}-recording`]);
      compare("prayer.media_jobs.recording",row.id,job.rows[0],{status:"succeeded",result_storage_key:row.saveMediaTranslationUrl});
    }
  }

  const adminLegacyIds=new Set(tables.users.filter((row)=>Number(row.type_id)===4).map((row)=>String(row.id)));
  const defaultAdmin=[...adminLegacyIds][0];
  for (const row of tables.support) {
    const route=resolveLegacySupportRoute(row,adminLegacyIds,defaultAdmin);
    if (!route) continue;
    const messageId=await mapped("support",row.id,"community");
    const conversationId=await mapped("support_conversations",route.subjectLegacyId,"community");
    const senderId=await mapped("users",row.sender_id,"identity");
    if (!messageId) continue;
    const target=await pools.community.query(
      "SELECT conversation_id::text,sender_user_id::text FROM community.messages WHERE id=$1",[messageId]);
    compare("community.support_composition",row.id,target.rows[0],{
      conversation_id:conversationId,sender_user_id:senderId,
    });
  }

  const invitationChecks=[
    ["community","group_invitations","community.group_invitations",tables.groups.filter((row)=>row.invite).length],
    ["prayer","translation_invitations","prayer.session_invitations",tables.translations.filter((row)=>row.invite).length],
  ];
  const auxiliary={};
  for (const [service,sourceEntity,table,expected] of invitationChecks) {
    const mappings=await pools.content.query(
      `SELECT target_id FROM content.legacy_id_mappings WHERE source_system='php' AND source_entity=$1 AND target_service=$2`,
      [sourceEntity,service]);
    const ids=mappings.rows.map((row)=>row.target_id);
    const present=ids.length?(await pools[service].query(`SELECT count(*)::int AS count FROM ${table} WHERE id=ANY($1::bigint[])`,[ids])).rows[0].count:0;
    auxiliary[`${service}.${sourceEntity}`]={expected,mapped:mappings.rowCount,present};
    if (mappings.rowCount!==expected||present!==expected) countMismatches.push({entity:`${service}.${sourceEntity}`,expected,mapped:mappings.rowCount,present});
  }
  const assetExpectations=[
    ["prayer","translation_covers","prayer.assets",tables.translations.filter((row)=>uploads.files.some((file)=>new RegExp(`^translations/${row.id}/logo\\.[^.]+$`).test(file.path))).length],
    ["content","library_cover","content.assets",tables.library_books.filter((row)=>uploads.files.some((file)=>new RegExp(`^library/${row.id}\\.(?:jpe?g|png|webp)$`,`i`).test(file.path))).length],
    ["content","library_document","content.assets",tables.library_books.filter((row)=>uploads.files.some((file)=>file.path===`library/${row.id}.pdf`)).length],
  ];
  for (const [service,sourceEntity,table,expected] of assetExpectations) {
    const mappings=await pools.content.query(
      `SELECT target_id FROM content.legacy_id_mappings
       WHERE source_system='php' AND source_entity=$1 AND target_service=$2 AND metadata->>'state'='imported'`,
      [sourceEntity,service]);
    const ids=mappings.rows.map((row)=>row.target_id);
    const present=ids.length
      ?(await pools[service].query(`SELECT count(*)::int AS count FROM ${table} WHERE id=ANY($1::bigint[])`,[ids])).rows[0].count
      :0;
    auxiliary[`${service}.${sourceEntity}`]={expected,mapped:mappings.rowCount,present};
    if (mappings.rowCount!==expected||present!==expected)
      countMismatches.push({entity:`${service}.${sourceEntity}`,expected,mapped:mappings.rowCount,present});
  }
  const storageExpected=uploads.files.length-plan.uploadOrphans.length;
  const storage={expected:storageExpected,uploaded:uploadStage?.uploaded??0,metadataVerified:uploadStage?.metadataVerified??0,verified:uploadStage?.verified??0,
    skipped:Boolean(uploadStage?.skipped)};
  storage.status=!storage.skipped&&storage.uploaded===storageExpected&&storage.metadataVerified===storageExpected&&storage.verified===storageExpected?"passed":"failed";

  const mismatchCount=missingTargets+countMismatches.length+fieldMismatches.length+(storage.status==="passed"?0:1);
  return {status:mismatchCount?"failed":"passed",missingTargets,mismatchCount,countMismatches,
    fieldMismatchCount:fieldMismatches.length,fieldMismatches,legacySeoWarnings,storage,entities,auxiliary};
}
