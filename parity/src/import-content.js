import path from "node:path";
import landing from "./landing-document-v1.cjs";
import { domainToASCII } from "node:url";
import { transaction } from "./database.js";
import { rowsChecksum } from "./snapshot.js";

const slugify = (value, fallback) => {
  const slug = String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9а-яё_-]+/giu, "-")
    .replace(/^-+|-+$/g, "");
  return (slug || fallback).slice(0, 180);
};

const plainText = (value) => String(value ?? "")
  .replace(/<[^>]*>/g," ")
  .replace(/\s+/g," ")
  .trim();

const migrationVersion = "legacy-v6";

export function buildLegacyPageDocument(row) {
  const document = landing.ensureLegacyLandingContent(buildV4PageDocument(row));
  const { errors } = landing.validateLandingDocument(document);
  if (errors.length) {
    const fields = errors.map(({ field }) => field).join(", ");
    throw new Error(`Legacy page ${row.id} fails Content validation (${fields})`);
  }
  return document;
}

// Kept to verify ownership of an existing v4 revision before upgrading it.
function buildV4PageDocument(row) {
  const isLanding = row.name === "index.php";
  const pageTitle = plainText(row.title || row.name || "Молитва Воина");
  const pageDescription = plainText(row.description || row.about_the_section || "Совместная молитва православных христиан");
  return {
    schemaVersion:2,
    settings:{theme:"default",headerVariant:"default",footerVariant:"default"},
    content:{
      header:{brand:"МолитваВоина",logoAssetId:null,navigation:[
        {id:"about",label:"О проекте",href:"#about"},{id:"how",label:"Как это работает",href:"#how"},
        {id:"community",label:"Сообщество",href:"#community"},{id:"spiritual",label:"Духовная основа",href:"#spiritual"},
        {id:"contacts",label:"Контакты",href:"#contacts"},
      ]},
      hero:{
        title:isLanding?"Место общей молитвы, единства и духовной поддержки":pageTitle,
        subtitle:isLanding?"Объединяйтесь в вере, поддерживайте друг друга и обращайтесь к Господу в едином духовном делании — находясь в разных уголках мира.":pageDescription,
        backgroundAssetId:null,
        actions:[{id:"start",label:"Начать молитву",href:"#login"},{id:"about",label:"Узнать больше",href:"#about"}],
      },
      about:{
        title:isLanding?"Когда молитва объединяет":plainText(row.about_the_section)||"О проекте",
        body:isLanding?"В жизни каждого человека наступают моменты, когда особенно важно обратиться к Богу — с благодарностью, просьбой или покаянием. Но не всегда есть возможность быть рядом с близкими или собраться вместе в храме.":plainText(row.seo_text)||pageDescription,
        imageAssetId:null,
      },
      features:{title:"Всё для совместной молитвы",items:[
        {id:"create",title:"Создавайте молитвы",body:"Запускайте онлайн-молитвы в прямом эфире или планируйте их на определённое время. Аудиоконференция и чат — всё в одном месте."},
        {id:"invite",title:"Приглашайте участников",body:"Приглашайте к участию родных, друзей или всех желающих. Молитвы могут быть открытыми для всех или частными — для узкого круга."},
        {id:"text",title:"Выбирайте текст молитвы",body:"Подбирайте текст молитвы в соответствии с церковной традицией — в полном согласии с православным календарём и уставом."},
        {id:"intention",title:"Указывайте намерение",body:"Определяйте цель молитвы — о здравии, упокоении, помощи в жизненных обстоятельствах или благодарение."},
        {id:"join",title:"Присоединяйтесь",body:"Находите уже запланированные молитвы и участвуйте в них. Будьте вместе в вере, даже находясь далеко друг от друга."},
        {id:"clergy",title:"Благословение священнослужителей",body:"Зарегистрированные священнослужители доступны на платформе. При желании вы можете обратиться к ним за благословением и духовным советом."},
      ]},
      community:{title:"Больше, чем просто молитва",body:"Проект даёт возможность быть частью живой общины верующих",imageAssetId:null,actions:[],items:[
        {id:"groups",title:"Сообщества по интересам",body:"Создавайте и присоединяйтесь к группам по духовным темам, объединяйте единомышленников для совместного делания."},
        {id:"stories",title:"Размышления и свидетельства",body:"Делитесь духовными размышлениями, свидетельствами и просьбами о молитве с другими участниками проекта."},
        {id:"messages",title:"Личные беседы",body:"Общайтесь в личных беседах, поддерживайте друг друга в вере и укрепляйте братские связи."},
      ]},
      spiritual:{title:"Верность традициям",body:"Мы стремимся сохранить уважение к традициям Православной Церкви, понимая, что никакая онлайн-встреча не заменяет участия в Таинствах и живого присутствия в храме.",items:[]},
      cta:{title:"Где двое или трое собраны во имя Моё, там Я посреди них",body:"Присоединяйтесь к общей молитве, поддерживайте друг друга и укрепляйтесь в вере.",backgroundAssetId:null,actions:[
        {id:"register",label:"Зарегистрироваться",href:"#register"},{id:"create",label:"Создать молитву",href:"#login"},
      ]},
      contacts:{title:"Свяжитесь с нами",body:"Если у вас возникли вопросы, предложения или вам нужна техническая помощь в использовании сервиса, наша команда всегда на связи.",showContactChannels:true},
      footer:{brand:"МолитваВоина",copyright:"Все права защищены",navigation:[]},
    },
    sections:[],
  };
}

export function legacyPageSlug(row) {
  if (row.name === "index.php") return "landing";
  const slug = slugify(String(row.name ?? "").replace(/\.php$/i, ""), "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return slug || `legacy-${row.id}`;
}

// Reserve canonical slugs first. The same address is allowed on different domains.
export function legacyPageSlugs(pages) {
  const result = new Map();
  const used = new Set();
  for (const row of [...pages].sort((a,b) => Number(a.id) - Number(b.id))) {
    const base = legacyPageSlug(row);
    let slug = base;
    let suffix = 0;
    while (used.has(`${row.domain_id}/${slug}`)) {
      suffix++;
      slug = `${base}-${row.id}${suffix > 1 ? "-" + suffix : ""}`;
    }
    used.add(`${row.domain_id}/${slug}`);
    result.set(row.id, slug);
  }
  return result;
}

// Compare the actual editable values while holding the same row lock as the editor.
async function lockedPage(client, id) {
  const { rows } = await client.query(
    `SELECT p.domain_id::text, p.page_type_id::text, p.slug, p.name, p.title, p.description,
            p.seo_text, p.about_the_section, p.canonical_url, p.status::text,
            p.draft_revision_id::text, p.published_revision_id::text, r.document, r.seo
       FROM content.pages p LEFT JOIN content.page_revisions r ON r.id = p.published_revision_id
      WHERE p.id=$1 FOR UPDATE OF p`, [id]);
  return rows[0];
}

function pageFingerprint(page) {
  return rowsChecksum([page]);
}

async function publishImmutableRevision(client, { pageId, document, seo, checksum, actor, publishedAt }) {
  const current = await client.query(
    `SELECT revision.id::text, revision.revision_number, revision.checksum,
            revision.document, revision.seo
       FROM content.pages AS page
       LEFT JOIN content.page_revisions AS revision ON revision.id = page.published_revision_id
      WHERE page.id = $1
      FOR UPDATE OF page`,
    [pageId],
  );
  const previous = current.rows[0]?.id ? current.rows[0] : null;
  if (previous && previous.checksum === checksum && landing.checksum(previous.document, previous.seo) === checksum) return previous.id;

  const number = await client.query(
    "SELECT COALESCE(MAX(revision_number), 0) + 1 AS next FROM content.page_revisions WHERE page_id = $1",
    [pageId],
  );
  if (previous) {
    await client.query("UPDATE content.page_revisions SET status='archived' WHERE id=$1", [previous.id]);
  }
  const revision = await client.query(
    `INSERT INTO content.page_revisions (
       page_id, revision_number, schema_version, status, document, seo, based_on_revision_id,
       checksum, created_by_user_id, published_by_user_id, published_at, created_at, updated_at
     ) VALUES ($1,$2,2,'published',$3::jsonb,$4::jsonb,$5,$6,$7,$7,$8::timestamptz,$8::timestamptz,$8::timestamptz)
     RETURNING id::text`,
    [pageId, number.rows[0].next, JSON.stringify(document), JSON.stringify(seo), previous?.id ?? null,
      checksum, actor, publishedAt],
  );
  const revisionId = revision.rows[0].id;
  await client.query("UPDATE content.pages SET published_revision_id=$2 WHERE id=$1", [pageId, revisionId]);
  if (previous) {
    await client.query(
      `INSERT INTO content.landing_document_migrations (
         page_id, source_revision_id, target_revision_id, source_checksum, target_checksum,
         migration_version, original_document
       ) VALUES ($1,$2,$3,$4,$5,$7,$6::jsonb)
       ON CONFLICT (target_revision_id) DO NOTHING`,
      [pageId, previous.id, revisionId, previous.checksum, checksum, JSON.stringify(previous.document), migrationVersion],
    );
  }
  return revisionId;
}

async function existingId(pool, sql, values) {
  const result = await pool.query(sql, values);
  return result.rows[0]?.id ?? null;
}

async function mappedActor(registry, users) {
  for (const user of users) {
    const id = await registry.targetId("users", user.id, "identity");
    if (id) return id;
  }
  throw new Error("Content import requires at least one imported Identity user as audit actor");
}

async function reserveAndUpsert({ registry, pools, sourceEntity, targetEntity, table, row, existing, sql, values }) {
  const reservation = await registry.reserve({
    sourceEntity,
    legacyId: row.id,
    targetService: "content",
    targetEntity,
    targetTable: table,
    row,
    existingId: existing,
  });
  if (reservation.unchanged) return { unchanged: true, targetId: reservation.targetId };
  await pools.content.query(sql, [reservation.targetId, ...values]);
  await registry.complete({
    sourceEntity,
    legacyId: row.id,
    targetService: "content",
    checksum: reservation.checksum,
  });
  return { unchanged: false, targetId: reservation.targetId };
}

export async function importContent({ pools, registry, tables, uploads }) {
  const stats = { insertedOrUpdated: 0, unchanged: 0, skipped: 0, pageConflicts: [] };
  const actor = await mappedActor(registry, tables.users);

  for (const row of tables.users_employments ?? []) {
    const normalizedName=String(row.name).trim().toLowerCase().replace(/ё/g,"е").replace(/\s+/g," ");
    const existing=await existingId(pools.content,
      "SELECT id::text FROM content.occupations WHERE normalized_name=$1",[normalizedName]);
    const result=await reserveAndUpsert({registry,pools,sourceEntity:"users_employments",targetEntity:"occupation",
      table:"content.occupations",row,existing,
      sql:`INSERT INTO content.occupations
             (id,name,normalized_name,is_active,sort_order,created_by_user_id)
           VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name,normalized_name=EXCLUDED.normalized_name,
             is_active=EXCLUDED.is_active,sort_order=EXCLUDED.sort_order,updated_at=CURRENT_TIMESTAMP`,
      values:[String(row.name).trim(),normalizedName,row.enable===undefined||Boolean(row.enable),Number(row.id),actor]});
    stats[result.unchanged?"unchanged":"insertedOrUpdated"]+=1;
  }

  for (const row of tables.prayers_category) {
    const existing = await existingId(pools.content, "SELECT id::text FROM content.prayer_categories WHERE slug = $1", [slugify(row.name, `legacy-${row.id}`)]);
    const result = await reserveAndUpsert({
      registry, pools, sourceEntity: "prayers_category", targetEntity: "prayer_category",
      table: "content.prayer_categories", row, existing,
      sql: `INSERT INTO content.prayer_categories
              (id, name, slug, sort_order, status, created_by_user_id, published_by_user_id, published_at)
            VALUES ($1, $2, $3, $4, 'published', $5, $5, CURRENT_TIMESTAMP)
            ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, slug = EXCLUDED.slug,
              sort_order = EXCLUDED.sort_order, status = 'published', updated_at = CURRENT_TIMESTAMP`,
      values: [row.name, slugify(row.name, `legacy-${row.id}`), row.id, actor],
    });
    stats[result.unchanged ? "unchanged" : "insertedOrUpdated"] += 1;
  }

  for (const row of tables.prayers_texts) {
    const categoryId = await registry.targetId("prayers_category", row.category_id, "content");
    if (!categoryId) { stats.skipped += 1; continue; }
    const existing = await existingId(
      pools.content,
      "SELECT id::text FROM content.prayer_texts WHERE import_source_key = 'php' AND import_source_item_id = $1",
      [String(row.id)],
    );
    const result = await reserveAndUpsert({
      registry, pools, sourceEntity: "prayers_texts", targetEntity: "prayer_text",
      table: "content.prayer_texts", row, existing,
      sql: `INSERT INTO content.prayer_texts
              (id, category_id, name, body, sort_order, status, created_by_user_id,
               published_by_user_id, published_at, import_source_key, import_source_item_id)
            VALUES ($1, $2, $3, $4, $5, 'published', $6, $6, CURRENT_TIMESTAMP, 'php', $7)
            ON CONFLICT (id) DO UPDATE SET category_id = EXCLUDED.category_id, name = EXCLUDED.name,
              body = EXCLUDED.body, sort_order = EXCLUDED.sort_order, status = 'published',
              updated_at = CURRENT_TIMESTAMP`,
      values: [categoryId, row.name, row.text, row.id, actor, String(row.id)],
    });
    stats[result.unchanged ? "unchanged" : "insertedOrUpdated"] += 1;
  }

  for (const row of tables.seo_domains) {
    const sourceDomain = String(row.domain_name).trim().toLowerCase();
    const domainName=domainToASCII(sourceDomain === "test.molitvavoina.ru" ? "molitvavoina.ru" : sourceDomain);
    if (!domainName) { stats.skipped += 1; continue; }
    const existing = await existingId(pools.content, "SELECT id::text FROM content.seo_domains WHERE lower(domain_name) = lower($1)", [domainName]);
    const result = await reserveAndUpsert({
      registry, pools, sourceEntity: "seo_domains", targetEntity: "seo_domain",
      table: "content.seo_domains", row, existing,
      sql: `INSERT INTO content.seo_domains (id, domain_name, robots_txt_allow, created_by_user_id)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (id) DO UPDATE SET domain_name = EXCLUDED.domain_name,
              robots_txt_allow = EXCLUDED.robots_txt_allow, updated_at = CURRENT_TIMESTAMP`,
      values: [domainName, Boolean(row.robots_txt_allow), actor],
    });
    stats[result.unchanged ? "unchanged" : "insertedOrUpdated"] += 1;
  }

  for (const row of tables.pages_types) {
    const code = `legacy-${row.id}`;
    const existing = await existingId(pools.content, "SELECT id::text FROM content.page_types WHERE code = $1", [code]);
    const result = await reserveAndUpsert({
      registry, pools, sourceEntity: "pages_types", targetEntity: "page_type",
      table: "content.page_types", row, existing,
      sql: `INSERT INTO content.page_types (id, code, name, is_active, created_by_user_id)
            VALUES ($1, $2, $3, TRUE, $4)
            ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, is_active = TRUE, updated_at = CURRENT_TIMESTAMP`,
      values: [code, row.name, actor],
    });
    stats[result.unchanged ? "unchanged" : "insertedOrUpdated"] += 1;
  }

  const slugs = legacyPageSlugs(tables.pages);
  for (const row of tables.pages) {
    const domainId = await registry.targetId("seo_domains", row.domain_id, "content");
    const inferredLegacyPageType = Number(row.page_type_id) || (row.name === "index.php" ? 1 : 2);
    const pageTypeId = await registry.targetId("pages_types", inferredLegacyPageType, "content");
    if (!domainId || !pageTypeId) { stats.skipped += 1; continue; }
    const document = buildLegacyPageDocument(row);
    const baseSlug = slugs.get(row.id);
    const conflicting = await pools.content.query(
      "SELECT id::text FROM content.pages WHERE domain_id = $1 AND slug = $2",
      [domainId, baseSlug],
    );
    const mapped = await registry.find("pages", row.id, "content");
    let conflictingMapped=false;
    if (!mapped&&conflicting.rows[0]) {
      const occupied=await pools.content.query(
        `SELECT 1 FROM content.legacy_id_mappings
         WHERE source_system='php' AND source_entity='pages' AND target_service='content' AND target_id=$1 LIMIT 1`,
        [conflicting.rows[0].id]);
      conflictingMapped=occupied.rowCount>0;
    }
    const naturalExisting=!mapped&&conflicting.rows[0]&&!conflictingMapped?conflicting.rows[0].id:null;
    const slug = (mapped&&conflicting.rows[0] && conflicting.rows[0].id !== mapped.target_id)||conflictingMapped
      ? `${baseSlug}-${row.id}`.slice(0, 200)
      : baseSlug;
    const reservation = await registry.reserve({
      sourceEntity: "pages", legacyId: row.id, targetService: "content", targetEntity: "page",
      targetTable: "content.pages", row, existingId: mapped?.target_id??naturalExisting,
    });
    const seo = { title: row.title, description: row.description, canonicalUrl: row.canonical_url };
    const checksum = landing.checksum(document, seo);
    const outcome = await transaction(pools.content, async (client) => {
      const current = await lockedPage(client, reservation.targetId);
      if (current) {
        const previous = mapped?.metadata;
        const tracked = [migrationVersion, "legacy-v5"].includes(previous?.migrationVersion) &&
          previous.pageFingerprint === pageFingerprint(current);
        const expected = {
          domain_id: String(domainId), page_type_id: String(pageTypeId), slug,
          name: row.name, title: row.title, description: row.description || null,
          seo_text: row.seo_text || null, about_the_section: row.about_the_section || null,
          canonical_url: row.canonical_url || null, status: "published",
          draft_revision_id: null, published_revision_id: current.published_revision_id, seo,
        };
        const pristineV4 = previous?.migrationVersion === "legacy-v4" && reservation.unchanged &&
          pageFingerprint(current) === pageFingerprint({ ...expected, document: buildV4PageDocument(row) });
        if (!tracked && !pristineV4) return "conflict";
        if (tracked && previous.migrationVersion === migrationVersion && reservation.unchanged) return "unchanged";
      }
      await client.query(
        `INSERT INTO content.pages (
           id, domain_id, page_type_id, slug, name, title, description, seo_text,
           about_the_section, canonical_url, status, created_by_user_id,
           published_by_user_id, published_at, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'published',$11,$11,$12::timestamptz,$12::timestamptz,$12::timestamptz)
         ON CONFLICT (id) DO UPDATE SET domain_id=EXCLUDED.domain_id, page_type_id=EXCLUDED.page_type_id,
           slug=EXCLUDED.slug, name=EXCLUDED.name, title=EXCLUDED.title, description=EXCLUDED.description,
           seo_text=EXCLUDED.seo_text, about_the_section=EXCLUDED.about_the_section,
           canonical_url=EXCLUDED.canonical_url, status='published', updated_at=CURRENT_TIMESTAMP`,
        [reservation.targetId, domainId, pageTypeId, slug, row.name, row.title, row.description || null,
          row.seo_text || null, row.about_the_section || null, row.canonical_url || null, actor, row.date_add],
      );
      await publishImmutableRevision(client, {
        pageId: reservation.targetId, document, seo, checksum, actor, publishedAt: row.date_add,
      });
      const page = await lockedPage(client, reservation.targetId);
      await registry.complete({
        sourceEntity: "pages", legacyId: row.id, targetService: "content",
        checksum: reservation.checksum, metadata: { migrationVersion, pageFingerprint: pageFingerprint(page) },
      }, client);
      return "insertedOrUpdated";
    });
    if (outcome === "conflict") {
      stats.pageConflicts.push({ legacyId: row.id, pageId: reservation.targetId, reason: "unverified_or_edited_page" });
      stats.skipped += 1;
    } else {
      stats[outcome] += 1;
    }
  }

  const uploadByPath = new Map(uploads.files.map((file) => [file.path, file]));
  for (const row of tables.library_books) {
    const files = {
      cover: [...uploadByPath.values()].find((file) => file.path.match(new RegExp(`^library/${row.id}\\.(?:jpe?g|png|webp)$`, "i"))),
      document: uploadByPath.get(`library/${row.id}.pdf`),
    };
    const assetIds = {};
    for (const [role, file] of Object.entries(files)) {
      if (!file) continue;
      const sourceEntity = `library_${role}`;
      const existing = await existingId(pools.content, "SELECT id::text FROM content.assets WHERE storage_key=$1", [`legacy/${file.path}`]);
      const reservation = await registry.reserve({ sourceEntity, legacyId: row.id, targetService: "content",
        targetEntity: "asset", targetTable: "content.assets", row: file, existingId: existing });
      await pools.content.query(
        `INSERT INTO content.assets (id, kind, storage_key, original_filename, mime_type, size_bytes,
          checksum_sha256, uploaded_by_user_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (id) DO UPDATE SET storage_key=EXCLUDED.storage_key, original_filename=EXCLUDED.original_filename,
          mime_type=EXCLUDED.mime_type, size_bytes=EXCLUDED.size_bytes, checksum_sha256=EXCLUDED.checksum_sha256`,
        [reservation.targetId, role === "cover" ? "book_cover" : "book_document", `legacy/${file.path}`,
          path.basename(file.path), file.mimeType, file.sizeBytes, file.checksumSha256, actor],
      );
      await registry.complete({ sourceEntity, legacyId: row.id, targetService: "content", checksum: reservation.checksum });
      assetIds[role] = reservation.targetId;
    }
    const existingBook=await existingId(pools.content,
      "SELECT id::text FROM content.library_books WHERE name=$1 AND COALESCE(description,'')=$2 ORDER BY id LIMIT 1",
      [row.name,row.description||""]);
    const reservation = await registry.reserve({ sourceEntity: "library_books", legacyId: row.id,
      targetService: "content", targetEntity: "library_book", targetTable: "content.library_books", row,
      existingId:existingBook });
    if (reservation.unchanged) { stats.unchanged += 1; continue; }
    await pools.content.query(
      `INSERT INTO content.library_books (id,name,description,cover_asset_id,document_asset_id,status,
        created_by_user_id,published_by_user_id,published_at,created_at,updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,CASE WHEN $6='published' THEN $7 ELSE NULL END,
        CASE WHEN $6='published' THEN $8::timestamptz ELSE NULL END,$8::timestamptz,$8::timestamptz)
       ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name,description=EXCLUDED.description,
        cover_asset_id=EXCLUDED.cover_asset_id,document_asset_id=EXCLUDED.document_asset_id,
        status=EXCLUDED.status,updated_at=CURRENT_TIMESTAMP`,
      [reservation.targetId,row.name,row.description || null,assetIds.cover ?? null,assetIds.document ?? null,
        Number(row.hide) === 0 ? "published" : "archived",actor,row.date_add],
    );
    await registry.complete({ sourceEntity: "library_books", legacyId: row.id, targetService: "content", checksum: reservation.checksum });
    stats.insertedOrUpdated += 1;
  }

  for (const row of tables.settings_contacts) {
    for (const [type, value] of Object.entries({ email: row.email, phone: row.phone, whatsapp: row.whatsapp, telegram: row.telegram })) {
      if (!value) continue;
      await pools.content.query(
        `INSERT INTO content.contact_channels (channel_type,label,value,is_primary,is_active,sort_order,created_by_user_id)
         VALUES ($1,$2,$3,TRUE,TRUE,$4,$5)
         ON CONFLICT (channel_type,value) DO UPDATE SET is_active=TRUE,is_primary=TRUE,updated_at=CURRENT_TIMESTAMP`,
        [type, type, String(value), ["email","phone","whatsapp","telegram"].indexOf(type), actor],
      );
    }
    await registry.bindComposite({ sourceEntity: "settings_contacts", legacyId: row.id, targetService: "content",
      targetEntity: "contact_channels", targetId: `settings_contacts:${row.id}`, row });
  }

  for (const row of tables.settings_agree) {
    const code = Number(row.id) === 1 ? "privacy-policy" : Number(row.id) === 2 ? "user-agreement" : `legacy-agreement-${row.id}`;
    const reservation = await registry.reserve({ sourceEntity:"settings_agree",legacyId:row.id,
      targetService:"content",targetEntity:"legal_document",targetTable:"content.legal_documents",row,
      existingId:await existingId(pools.content,
        "SELECT id::text FROM content.legal_documents WHERE code=$1 AND version='legacy-php'",[code]) });
    await pools.content.query(
      `INSERT INTO content.legal_documents
        (id,code,name,version,body,status,effective_at,created_by_user_id,published_by_user_id,published_at)
       VALUES ($1,$2,$3,'legacy-php',$4,'published','2025-12-12T00:00:00+03:00',$5,$5,CURRENT_TIMESTAMP)
       ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name,body=EXCLUDED.body,status='published',updated_at=CURRENT_TIMESTAMP`,
      [reservation.targetId,code,row.name,row.text,actor],
    );
    await registry.complete({ sourceEntity:"settings_agree",legacyId:row.id,targetService:"content",checksum:reservation.checksum });
    stats[reservation.unchanged?"unchanged":"insertedOrUpdated"] += 1;
  }

  const templateTypes = new Map(tables.settings_email_templates_types.map((row) => [row.id, row.name]));
  for (const row of tables.settings_email_templates) {
    const code = `legacy-${row.type_id}-${row.id}`;
    const reservation = await registry.reserve({ sourceEntity: "settings_email_templates", legacyId: row.id,
      targetService: "content", targetEntity: "email_template", targetTable: "content.email_templates", row,
      existingId: await existingId(pools.content, "SELECT id::text FROM content.email_templates WHERE code=$1 AND locale='ru'", [code]) });
    await pools.content.query(
      `INSERT INTO content.email_templates (id,code,locale,version,name,subject,body_html,is_active,created_by_user_id)
       VALUES ($1,$2,'ru',1,$3,$4,$5,TRUE,$6)
       ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name,subject=EXCLUDED.subject,
         body_html=EXCLUDED.body_html,is_active=TRUE,updated_at=CURRENT_TIMESTAMP`,
      [reservation.targetId,code,row.name,templateTypes.get(row.type_id) ?? row.name,row.template,actor],
    );
    await registry.complete({ sourceEntity: "settings_email_templates", legacyId: row.id,
      targetService: "content", checksum: reservation.checksum });
    stats[reservation.unchanged ? "unchanged" : "insertedOrUpdated"] += 1;
  }

  for (const row of tables.contacts_requests ?? []) {
    const occupationId=await registry.targetId("users_employments",row.employment_id,"content");
    if (!occupationId) throw new Error(`Missing users_employments row ${row.employment_id} for contact request ${row.id}`);
    const occupation=await pools.content.query("SELECT name FROM content.occupations WHERE id=$1",[occupationId]);
    const userId=Number(row.user_id)===0?null:await registry.targetId("users",row.user_id,"identity");
    const reservation=await registry.reserve({sourceEntity:"contacts_requests",legacyId:row.id,targetService:"content",
      targetEntity:"contact_request",targetTable:"content.contact_requests",row});
    await pools.content.query(
      `INSERT INTO content.contact_requests
        (id,user_id,status,name,occupation_id,occupation,email,phone,whatsapp,telegram,message,source,created_at,updated_at)
       VALUES ($1,$2,'new',$3,$4,$5,$6,$7,$8,$9,$10,'legacy-php',$11::timestamptz,$11::timestamptz)
       ON CONFLICT (id) DO UPDATE SET user_id=EXCLUDED.user_id,name=EXCLUDED.name,
         occupation_id=EXCLUDED.occupation_id,occupation=EXCLUDED.occupation,email=EXCLUDED.email,
         phone=EXCLUDED.phone,whatsapp=EXCLUDED.whatsapp,telegram=EXCLUDED.telegram,
         message=EXCLUDED.message,updated_at=CURRENT_TIMESTAMP`,
      [reservation.targetId,userId,row.name,occupationId,occupation.rows[0].name,row.email,
        row.phone?String(row.phone):null,row.whatsapp?String(row.whatsapp):null,row.telegram||null,row.message,row.date_add]);
    await registry.complete({sourceEntity:"contacts_requests",legacyId:row.id,targetService:"content",
      checksum:reservation.checksum,metadata:{legacyStatusId:row.status_id}});
    stats[reservation.unchanged?"unchanged":"insertedOrUpdated"]+=1;
  }
  return { ...stats, actorUserId: actor };
}
