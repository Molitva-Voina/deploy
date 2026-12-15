const crypto = require("node:crypto");

const SECTION_REGISTRY = Object.freeze({
  hero: ["image-background", "split"],
  "dynamic-collection": [
    "broadcast-cards",
    "community-cards",
    "book-grid",
    "news-cards",
    "schedule-list",
  ],
  "role-cards": ["three-columns", "horizontal-scroll"],
  statistics: ["default"],
  "rich-text": ["default", "steps", "two-columns"],
  cta: ["default", "banner"],
});

const DATA_SOURCE_RULES = Object.freeze({
  "prayer-sessions": {
    sorts: ["startedAt", "plannedAt", "createdAt"],
    filters: ["status", "communityId", "visibility"],
  },
  "prayer-schedule": {
    sorts: ["plannedAt", "createdAt"],
    filters: ["communityId", "visibility"],
  },
  communities: {
    sorts: ["memberCount", "createdAt", "name"],
    filters: ["groupType", "isChurchCommunity"],
  },
  "library-books": {
    sorts: ["publishedAt", "updatedAt", "name"],
    filters: ["q"],
  },
  news: {
    sorts: ["publishedAt", "createdAt"],
    filters: ["category"],
  },
  "manual-items": { sorts: ["order"], filters: [] },
});

const SAFE_SETTINGS = new Set([
  "theme",
  "headerVariant",
  "footerVariant",
  "backgroundTone",
  "spacing",
  "alignment",
  "columns",
  "containerWidth",
]);
const FORBIDDEN_KEY =
  /^(?:__proto__|prototype|constructor|script|style|template|javascript|css|html|on[a-z]+)$/i;
const DATA_URL = /^data:/i;
const BLOB_URL = /^blob:/i;
const JAVASCRIPT_URL = /^javascript:/i;
const UNSAFE_HTML = /<\/?(?:script|iframe|style)\b|\son[a-z]+\s*=/i;
const SKELETON_VARIANTS = new Set([
  "broadcast-cards",
  "community-cards",
  "schedule-list",
  "book-grid",
  "news-cards",
]);
const LEGACY_CONTENT_KEYS = Object.freeze([
  "header",
  "hero",
  "about",
  "features",
  "broadcasts",
  "miracles",
  "community",
  "spiritual",
  "cta",
  "contacts",
  "footer",
]);

const ID_PATTERN = /^[a-z][a-z0-9-]{1,79}$/;
const HTTP_PATH_PATTERN =
  /^(?:https:\/\/[^\s]+|\/(?!\/)[^\s]*|#[a-z][a-z0-9_-]*)$/i;

const CONTENT_SCHEMA = Object.freeze({
  header: {
    required: ["brand", "navigation"],
    fields: {
      brand: { type: "string", min: 1, max: 120 },
      logoAssetId: { type: "asset", nullable: true },
      navigation: { type: "array", max: 20, item: "link" },
    },
  },
  hero: {
    required: ["title", "subtitle", "backgroundAssetId", "actions"],
    fields: {
      title: { type: "string", min: 1, max: 200 },
      subtitle: { type: "string", min: 0, max: 1000 },
      backgroundAssetId: { type: "asset", nullable: true },
      actions: { type: "array", max: 10, item: "link" },
    },
  },
  about: {
    required: [
      "eyebrow",
      "title",
      "body",
      "bodySupplement",
      "quote",
      "reference",
    ],
    fields: {
      eyebrow: { type: "string", min: 1, max: 120 },
      title: { type: "string", min: 1, max: 200 },
      body: { type: "string", min: 1, max: 20000 },
      bodySupplement: { type: "string", min: 1, max: 20000 },
      quote: { type: "string", min: 1, max: 2000 },
      reference: { type: "string", min: 1, max: 200 },
      imageAssetId: { type: "asset", nullable: true },
    },
  },
  features: {
    required: ["eyebrow", "title", "subtitle", "items"],
    fields: {
      eyebrow: { type: "string", min: 1, max: 120 },
      title: { type: "string", min: 1, max: 200 },
      subtitle: { type: "string", min: 1, max: 5000 },
      items: { type: "array", max: 30, item: "feature" },
    },
  },
  broadcasts: {
    required: ["eyebrow", "title", "subtitle", "emptyState"],
    fields: {
      eyebrow: { type: "string", min: 1, max: 120 },
      title: { type: "string", min: 1, max: 200 },
      subtitle: { type: "string", min: 1, max: 5000 },
      emptyState: { type: "string", min: 1, max: 1000 },
    },
  },
  miracles: {
    required: ["eyebrow", "title", "subtitle", "emptyState"],
    fields: {
      eyebrow: { type: "string", min: 1, max: 120 },
      title: { type: "string", min: 1, max: 200 },
      subtitle: { type: "string", min: 1, max: 5000 },
      emptyState: { type: "string", min: 1, max: 1000 },
    },
  },
  community: {
    required: ["eyebrow", "title", "body", "actions", "items"],
    fields: {
      eyebrow: { type: "string", min: 1, max: 120 },
      title: { type: "string", min: 1, max: 200 },
      body: { type: "string", min: 1, max: 20000 },
      imageAssetId: { type: "asset", nullable: true },
      actions: { type: "array", max: 10, item: "link" },
      items: { type: "array", max: 30, item: "feature" },
    },
  },
  spiritual: {
    required: ["eyebrow", "title", "body", "supplement", "items"],
    fields: {
      eyebrow: { type: "string", min: 1, max: 120 },
      title: { type: "string", min: 1, max: 200 },
      body: { type: "string", min: 1, max: 20000 },
      supplement: { type: "string", min: 1, max: 20000 },
      items: { type: "array", max: 30, item: "feature" },
    },
  },
  cta: {
    required: ["title", "reference", "body", "actions"],
    fields: {
      title: { type: "string", min: 1, max: 200 },
      reference: { type: "string", min: 1, max: 300 },
      body: { type: "string", min: 1, max: 5000 },
      backgroundAssetId: { type: "asset", nullable: true },
      actions: { type: "array", max: 10, item: "link" },
    },
  },
  contacts: {
    required: ["eyebrow", "title", "body", "showContactChannels", "items"],
    fields: {
      eyebrow: { type: "string", min: 1, max: 120 },
      title: { type: "string", min: 1, max: 200 },
      body: { type: "string", min: 0, max: 5000 },
      showContactChannels: { type: "boolean" },
      items: { type: "array", max: 20, item: "contact" },
    },
  },
  footer: {
    required: ["brand", "tagline", "copyright", "navigation"],
    fields: {
      brand: { type: "string", min: 1, max: 120 },
      tagline: { type: "string", min: 1, max: 500 },
      copyright: { type: "string", min: 1, max: 300 },
      navigation: { type: "array", max: 30, item: "link" },
    },
  },
});

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const cloneJson = (value) => JSON.parse(JSON.stringify(value));

function validateId(value, field, errors) {
  if (!ID_PATTERN.test(String(value ?? "")))
    issue(errors, field, "Некорректный стабильный ID элемента");
}

function validateAssetId(value, field, errors, assetIds, nullable = false) {
  if (value === null && nullable) return;
  if (!/^\d+$/.test(String(value ?? "")) || BigInt(value) < 1n) {
    issue(errors, field, "assetId должен быть положительным числовым ID");
    return;
  }
  assetIds.add(String(value));
}

function validateBoundedString(value, field, errors, rule) {
  if (typeof value !== "string") {
    issue(errors, field, "Значение должно быть строкой");
    return;
  }
  const length = value.trim().length;
  if (length < rule.min || value.length > rule.max)
    issue(
      errors,
      field,
      `Строка должна содержать от ${rule.min} до ${rule.max} символов`,
    );
}

function validateContentArrayItem(item, kind, field, errors, assetIds) {
  if (!isObject(item)) {
    issue(errors, field, "Элемент должен быть объектом");
    return;
  }
  const schemas = {
    link: {
      required: ["id", "label", "href"],
      fields: {
        id: { type: "id" },
        label: { type: "string", min: 1, max: 120 },
        href: { type: "link" },
      },
    },
    feature: {
      required: ["id", "title", "body"],
      fields: {
        id: { type: "id" },
        title: { type: "string", min: 1, max: 200 },
        body: { type: "string", min: 1, max: 5000 },
        icon: { type: "string", min: 1, max: 32 },
        iconAssetId: { type: "asset", nullable: true },
        href: { type: "link", nullable: true },
      },
    },
    contact: {
      required: ["id", "channelType", "label", "value", "note"],
      fields: {
        id: { type: "id" },
        channelType: { type: "string", min: 1, max: 32 },
        label: { type: "string", min: 1, max: 120 },
        value: { type: "string", min: 1, max: 500 },
        note: { type: "string", min: 1, max: 500 },
      },
    },
  };
  validateStrictObject(item, schemas[kind], field, errors, assetIds);
}

function validateStrictObject(value, schema, field, errors, assetIds) {
  if (!isObject(value)) {
    issue(errors, field, "Блок должен быть объектом");
    return;
  }
  const allowed = new Set(Object.keys(schema.fields));
  for (const key of Object.keys(value)) {
    if (!allowed.has(key))
      issue(errors, `${field}.${key}`, "Произвольное вложенное поле запрещено");
  }
  for (const key of schema.required) {
    if (!(key in value))
      issue(errors, `${field}.${key}`, "Обязательное поле отсутствует");
  }
  for (const [key, nested] of Object.entries(value)) {
    const rule = schema.fields[key];
    if (!rule) continue;
    const nestedField = `${field}.${key}`;
    if (nested === null && rule.nullable) continue;
    if (rule.type === "string")
      validateBoundedString(nested, nestedField, errors, rule);
    else if (rule.type === "boolean" && typeof nested !== "boolean")
      issue(errors, nestedField, "Значение должно быть boolean");
    else if (rule.type === "id") validateId(nested, nestedField, errors);
    else if (rule.type === "asset")
      validateAssetId(nested, nestedField, errors, assetIds, rule.nullable);
    else if (rule.type === "link") {
      if (typeof nested !== "string" || !HTTP_PATH_PATTERN.test(nested))
        issue(
          errors,
          nestedField,
          "Ссылка должна быть HTTPS URL или абсолютным путём",
        );
    } else if (rule.type === "array") {
      if (!Array.isArray(nested))
        issue(errors, nestedField, "Значение должно быть массивом");
      else if (nested.length > rule.max)
        issue(
          errors,
          nestedField,
          `Допускается не более ${rule.max} элементов`,
        );
      else {
        const ids = new Set();
        nested.forEach((item, index) => {
          validateContentArrayItem(
            item,
            rule.item,
            `${nestedField}[${index}]`,
            errors,
            assetIds,
          );
          if (isObject(item) && typeof item.id === "string") {
            if (ids.has(item.id))
              issue(
                errors,
                `${nestedField}[${index}].id`,
                "ID элемента должен быть уникальным",
              );
            ids.add(item.id);
          }
        });
      }
    }
  }
}

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (isObject(value))
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

const checksum = (document, seo = {}) =>
  crypto.createHash("sha256").update(stable({ document, seo })).digest("hex");

function issue(errors, field, message, critical = true) {
  errors.push({ field, message, critical });
}

function validateSafeJson(value, path, errors, assetIds, depth = 0) {
  if (depth > 30) {
    issue(errors, path, "Превышена допустимая вложенность документа");
    return;
  }
  if (typeof value === "string") {
    if (value.length > 100000)
      issue(errors, path, "Строковое значение превышает 100000 символов");
    if (DATA_URL.test(value) || BLOB_URL.test(value))
      issue(errors, path, "Data URL и Blob URL запрещены; используйте assetId");
    if (JAVASCRIPT_URL.test(value))
      issue(errors, path, "javascript: URL запрещён");
    if (UNSAFE_HTML.test(value))
      issue(errors, path, "script, iframe, style и event handlers запрещены");
    return;
  }
  if (value === null || typeof value === "boolean" || typeof value === "number")
    return;
  if (Array.isArray(value)) {
    if (value.length > 500)
      issue(errors, path, "Массив содержит слишком много элементов");
    value.forEach((item, index) =>
      validateSafeJson(item, `${path}[${index}]`, errors, assetIds, depth + 1),
    );
    return;
  }
  if (!isObject(value)) {
    issue(errors, path, "Разрешены только JSON-значения");
    return;
  }
  for (const [key, nested] of Object.entries(value)) {
    const nestedPath = path ? `${path}.${key}` : key;
    if (FORBIDDEN_KEY.test(key)) issue(errors, nestedPath, "Поле запрещено");
    if (/assetId$/i.test(key) && nested !== null) {
      if (!/^\d+$/.test(String(nested)))
        issue(
          errors,
          nestedPath,
          "assetId должен быть положительным числовым ID",
        );
      else assetIds.add(String(nested));
    }
    if (key === "skeletonVariant" && !SKELETON_VARIANTS.has(String(nested)))
      issue(errors, nestedPath, "Вариант skeleton не разрешён");
    validateSafeJson(nested, nestedPath, errors, assetIds, depth + 1);
  }
}

function validateDataSource(source, field, errors) {
  if (!isObject(source)) {
    issue(errors, field, "dataSource должен быть объектом");
    return;
  }
  const rule = DATA_SOURCE_RULES[source.kind];
  if (!rule) {
    issue(errors, `${field}.kind`, "Источник данных не разрешён");
    return;
  }
  const filters = source.filters ?? {};
  if (!isObject(filters))
    issue(errors, `${field}.filters`, "filters должен быть объектом");
  else {
    for (const key of Object.keys(filters)) {
      if (!rule.filters.includes(key))
        issue(
          errors,
          `${field}.filters.${key}`,
          "Фильтр не разрешён для источника",
        );
    }
  }
  if (source.sort !== undefined && !rule.sorts.includes(source.sort))
    issue(errors, `${field}.sort`, "Сортировка не разрешена для источника");
  if (source.order !== undefined && !["asc", "desc"].includes(source.order))
    issue(errors, `${field}.order`, "order должен быть asc или desc");
  if (
    source.limit !== undefined &&
    (!Number.isInteger(source.limit) || source.limit < 1 || source.limit > 50)
  )
    issue(
      errors,
      `${field}.limit`,
      "limit должен быть целым числом от 1 до 50",
    );
  if ("url" in source || "endpoint" in source)
    issue(errors, field, "Произвольный backend URL запрещён");
}

function validateLandingDocument(document) {
  const errors = [];
  const assetIds = new Set();
  if (!isObject(document)) {
    issue(errors, "document", "Документ должен быть объектом");
    return { valid: false, errors, assetIds: [] };
  }
  if (document.schemaVersion !== 2)
    issue(
      errors,
      "document.schemaVersion",
      "Поддерживается только schemaVersion 2",
    );
  if (!isObject(document.settings))
    issue(errors, "document.settings", "settings должен быть объектом");
  else {
    for (const key of Object.keys(document.settings)) {
      if (!SAFE_SETTINGS.has(key))
        issue(
          errors,
          `document.settings.${key}`,
          "Параметр оформления не разрешён",
        );
    }
  }
  if (!isObject(document.content)) {
    issue(
      errors,
      "document.content",
      "content должен содержать фиксированную структуру PHP-лендинга",
    );
  } else {
    for (const key of LEGACY_CONTENT_KEYS) {
      if (!isObject(document.content[key]))
        issue(
          errors,
          `document.content.${key}`,
          "Обязательный блок PHP-лендинга отсутствует",
        );
    }
    for (const key of Object.keys(document.content)) {
      if (!LEGACY_CONTENT_KEYS.includes(key))
        issue(
          errors,
          `document.content.${key}`,
          "Произвольный верхнеуровневый блок лендинга запрещён",
        );
    }
    for (const [key, schema] of Object.entries(CONTENT_SCHEMA)) {
      if (isObject(document.content[key]))
        validateStrictObject(
          document.content[key],
          schema,
          `document.content.${key}`,
          errors,
          assetIds,
        );
    }
    validateSafeJson(document.content, "document.content", errors, assetIds);
  }
  if (!Array.isArray(document.sections)) {
    issue(errors, "document.sections", "sections должен быть массивом");
    return { valid: false, errors, assetIds: [] };
  }
  if (document.sections.length > 100)
    issue(errors, "document.sections", "Допускается не более 100 секций");
  const ids = new Set();
  document.sections.forEach((section, index) => {
    const field = `document.sections[${index}]`;
    if (!isObject(section)) {
      issue(errors, field, "Секция должна быть объектом");
      return;
    }
    if (!ID_PATTERN.test(String(section.id ?? "")))
      issue(errors, `${field}.id`, "Некорректный стабильный ID секции");
    else if (ids.has(section.id))
      issue(errors, `${field}.id`, "ID секции должен быть уникальным");
    else ids.add(section.id);
    const variants = SECTION_REGISTRY[section.type];
    if (!variants) issue(errors, `${field}.type`, "Тип секции не разрешён");
    else if (
      section.variant !== undefined &&
      !variants.includes(section.variant)
    )
      issue(errors, `${field}.variant`, "Вариант секции не разрешён");
    if (typeof section.enabled !== "boolean")
      issue(errors, `${field}.enabled`, "enabled должен быть boolean");
    if (!Number.isInteger(section.order))
      issue(errors, `${field}.order`, "order должен быть целым числом");
    if (!isObject(section.props))
      issue(errors, `${field}.props`, "props должен быть объектом");
    if (section.type === "dynamic-collection")
      validateDataSource(section.dataSource, `${field}.dataSource`, errors);
    validateSafeJson(section, field, errors, assetIds);
  });
  return { valid: errors.length === 0, errors, assetIds: [...assetIds] };
}

function validateSeo(seo, domainName) {
  const errors = [];
  const assetIds = new Set();
  if (!isObject(seo)) {
    issue(errors, "seo", "SEO должен быть объектом");
    return { valid: false, errors, assetIds: [] };
  }
  const title = typeof seo.title === "string" ? seo.title.trim() : "";
  const description =
    typeof seo.description === "string" ? seo.description.trim() : "";
  if (title.length < 1 || title.length > 70)
    issue(errors, "seo.title", "title должен содержать от 1 до 70 символов");
  if (description.length < 1 || description.length > 180)
    issue(
      errors,
      "seo.description",
      "description должен содержать от 1 до 180 символов",
    );
  if (seo.canonicalUrl) {
    try {
      const canonical = new URL(seo.canonicalUrl);
      if (canonical.protocol !== "https:")
        issue(
          errors,
          "seo.canonicalUrl",
          "canonicalUrl должен использовать HTTPS",
        );
      if (canonical.hostname.toLowerCase() !== String(domainName).toLowerCase())
        issue(
          errors,
          "seo.canonicalUrl",
          "canonicalUrl должен принадлежать домену страницы",
        );
    } catch {
      issue(errors, "seo.canonicalUrl", "Некорректный canonicalUrl");
    }
  }
  validateSafeJson(seo, "seo", errors, assetIds);
  return { valid: errors.length === 0, errors, assetIds: [...assetIds] };
}

const defaultLegacyContent = () => ({
  header: {
    brand: "МолитваВоина",
    logoAssetId: null,
    navigation: [
      { id: "about", label: "О проекте", href: "#about" },
      { id: "how", label: "Как это работает", href: "#how" },
      { id: "community", label: "Сообщество", href: "#community" },
      { id: "spiritual", label: "Духовная основа", href: "#spiritual" },
      { id: "contacts", label: "Контакты", href: "#contacts" },
    ],
  },
  hero: {
    title: "Место общей молитвы, единства и духовной поддержки",
    subtitle:
      "Объединяйтесь в вере, поддерживайте друг друга и обращайтесь " +
      "к Господу в едином духовном делании — находясь в разных уголках мира.",
    backgroundAssetId: null,
    actions: [
      { id: "start", label: "Начать молитву", href: "#login" },
      { id: "about", label: "Узнать больше", href: "#about" },
    ],
  },
  about: {
    eyebrow: "О проекте",
    title: "Когда молитва объединяет",
    body:
      "В жизни каждого человека наступают моменты, когда особенно важно " +
      "обратиться к Богу — с благодарностью, просьбой или покаянием. " +
      "Но не всегда есть возможность быть рядом с близкими или собраться вместе в храме.",
    bodySupplement:
      "Этот проект создан как пространство для совместной молитвы, где люди могут объединяться " +
      "в вере, поддерживать друг друга и обращаться к Господу в едином духовном делании, " +
      "находясь в разных уголках мира.",
    quote: "«Где двое или трое собраны во имя Моё, там Я посреди них»",
    reference: "Мф. 18:20",
    imageAssetId: null,
  },
  features: {
    eyebrow: "Как это работает",
    title: "Всё для совместной молитвы",
    subtitle:
      "Каждый пользователь может создать молитвенное пространство и пригласить к участию других верующих",
    items: [
      {
        id: "create",
        icon: "🔔",
        title: "Создавайте молитвы",
        body:
          "Запускайте онлайн-молитвы в прямом эфире или планируйте их " +
          "на определённое время. Аудиоконференция и чат — всё в одном месте.",
      },
      {
        id: "invite",
        icon: "👥",
        title: "Приглашайте участников",
        body:
          "Приглашайте к участию родных, друзей или всех желающих. " +
          "Молитвы могут быть открытыми для всех или частными — для узкого круга.",
      },
      {
        id: "text",
        icon: "📖",
        title: "Выбирайте текст молитвы",
        body:
          "Подбирайте текст молитвы в соответствии с церковной традицией — " +
          "в полном согласии с православным календарём и уставом.",
      },
      {
        id: "intention",
        icon: "🕯️",
        title: "Указывайте намерение",
        body: "Определяйте цель молитвы — о здравии, упокоении, помощи в жизненных обстоятельствах или благодарение.",
      },
      {
        id: "join",
        icon: "📅",
        title: "Присоединяйтесь",
        body:
          "Находите уже запланированные молитвы и участвуйте в них. " +
          "Будьте вместе в вере, даже находясь далеко друг от друга.",
      },
      {
        id: "clergy",
        icon: "⛪",
        title: "Благословение священнослужителей",
        body:
          "Зарегистрированные священнослужители доступны на платформе. " +
          "При желании вы можете обратиться к ним за благословением и духовным советом.",
      },
    ],
  },
  broadcasts: {
    eyebrow: "Предстоящие молитвы",
    title: "Присоединитесь к общей молитве",
    subtitle:
      "Ближайшие открытые трансляции, которые уже получили благословение.",
    emptyState: "Новые открытые молитвы скоро появятся в расписании.",
  },
  miracles: {
    eyebrow: "Чудеса на дорогах войны",
    title: "Свидетельства веры и надежды",
    subtitle:
      "Прочтите истории о помощи, спасении и неожиданной поддержке в трудные минуты.",
    emptyState: "Первые свидетельства готовятся к публикации.",
  },
  community: {
    eyebrow: "Сообщество и общение",
    title: "Больше, чем просто молитва",
    body: "Проект даёт возможность быть частью живой общины верующих",
    imageAssetId: null,
    actions: [],
    items: [
      {
        id: "groups",
        icon: "🌿",
        title: "Сообщества по интересам",
        body:
          "Создавайте и присоединяйтесь к группам по духовным темам, " +
          "объединяйте единомышленников для совместного делания.",
      },
      {
        id: "stories",
        icon: "✍️",
        title: "Размышления и свидетельства",
        body: "Делитесь духовными размышлениями, свидетельствами и просьбами о молитве с другими участниками проекта.",
      },
      {
        id: "messages",
        icon: "💬",
        title: "Личные беседы",
        body: "Общайтесь в личных беседах, поддерживайте друг друга в вере и укрепляйте братские связи.",
      },
    ],
  },
  spiritual: {
    eyebrow: "Духовная основа",
    title: "Верность традициям",
    body:
      "Мы стремимся сохранить уважение к традициям Православной Церкви, " +
      "понимая, что никакая онлайн-встреча не заменяет участия в Таинствах " +
      "и живого присутствия в храме.",
    supplement:
      "Проект служит дополнением — возможностью объединиться в молитве тогда, " +
      "когда это особенно необходимо.",
    items: [],
  },
  cta: {
    title: "Где двое или трое собраны во имя Моё, там Я посреди них",
    reference: "Евангелие от Матфея 18:20",
    body: "Присоединяйтесь к общей молитве, поддерживайте друг друга и укрепляйтесь в вере.",
    backgroundAssetId: null,
    actions: [
      { id: "register", label: "Зарегистрироваться", href: "#register" },
      { id: "create", label: "Создать молитву", href: "#login" },
    ],
  },
  contacts: {
    eyebrow: "Контакты",
    title: "Свяжитесь с нами",
    body:
      "Если у вас возникли вопросы, предложения или вам нужна техническая помощь " +
      "в использовании сервиса, наша команда всегда на связи.",
    showContactChannels: true,
    items: [
      {
        id: "phone",
        channelType: "PHONE",
        label: "Телефон",
        value: "+7 (000) 000-00-00",
        note: "Пн–Пт, 9:00–18:00 (МСК)",
      },
      {
        id: "email",
        channelType: "EMAIL",
        label: "Электронная почта",
        value: "info@molitvavoina.ru",
        note: "Обязательно ответим всем",
      },
    ],
  },
  footer: {
    brand: "МолитваВоина",
    tagline: "Место общей молитвы, единства и духовной поддержки",
    copyright: "Все права защищены",
    navigation: [],
  },
});

function ensureLegacyLandingContent(document) {
  if (!isObject(document)) return document;
  const mergeMissing = (defaults, current) => {
    if (!isObject(defaults)) return current === undefined ? defaults : current;
    const target = isObject(current) ? current : {};
    return Object.fromEntries(
      [...new Set([...Object.keys(defaults), ...Object.keys(target)])].map(
        (key) => [
          key,
          key in target
            ? mergeMissing(defaults[key], target[key])
            : cloneJson(defaults[key]),
        ],
      ),
    );
  };
  return {
    ...document,
    content: mergeMissing(defaultLegacyContent(), document.content),
  };
}

function defaultLandingDocument() {
  return {
    schemaVersion: 2,
    settings: {
      theme: "default",
      headerVariant: "default",
      footerVariant: "default",
    },
    content: defaultLegacyContent(),
    sections: [],
  };
}

function migrateLegacyDocument(legacy) {
  const document = defaultLandingDocument();
  const report = { unknownKeys: [], dataUrls: [], mappedEntries: 0 };
  if (!isObject(legacy) || legacy.schemaVersion !== 1)
    return { document, report };
  const buckets = new Map();
  for (const [key, entry] of Object.entries(legacy.entries ?? {})) {
    const sectionMatch = /section:nth-of-type\((\d+)\)/.exec(key);
    if (!sectionMatch || !isObject(entry) || typeof entry.value !== "string") {
      report.unknownKeys.push(key);
      continue;
    }
    const number = Number(sectionMatch[1]);
    if (!buckets.has(number)) buckets.set(number, []);
    const hasDataUrl = DATA_URL.test(entry.value);
    buckets.get(number).push({
      key,
      kind: entry.kind,
      value: hasDataUrl ? null : entry.value,
      ...(hasDataUrl ? { assetMigrationRequired: true } : {}),
    });
    if (hasDataUrl) report.dataUrls.push(key);
    report.mappedEntries += 1;
  }
  const blueprints = [
    ["hero-main", "hero", "image-background"],
    [
      "live-broadcasts",
      "dynamic-collection",
      "broadcast-cards",
      "prayer-sessions",
    ],
    ["about", "rich-text", "steps"],
    ["schedule", "dynamic-collection", "schedule-list", "prayer-schedule"],
    ["communities", "dynamic-collection", "community-cards", "communities"],
    ["library", "dynamic-collection", "book-grid", "library-books"],
    ["roles", "role-cards", "three-columns"],
    ["statistics", "statistics", "default"],
    ["news", "dynamic-collection", "news-cards", "news"],
  ];
  document.sections = blueprints.map(([id, type, variant, source], index) => {
    const legacyEntries = buckets.get(index + 1) ?? [];
    const section = {
      id,
      type,
      enabled: true,
      order: (index + 1) * 100,
      variant,
      props: { legacyEntries },
    };
    if (source)
      section.dataSource = {
        kind: source,
        filters: source === "prayer-sessions" ? { status: ["live"] } : {},
        sort: DATA_SOURCE_RULES[source].sorts[0],
        order: "desc",
        limit: source === "library-books" ? 4 : 3,
      };
    return section;
  });
  if (Array.isArray(legacy.rolePoints)) {
    const roles = document.sections.find((section) => section.id === "roles");
    roles.props.items = legacy.rolePoints.map((points, roleIndex) => ({
      id: `role-${roleIndex + 1}`,
      points: Array.isArray(points) ? points : [],
    }));
  }
  return { document, report };
}

module.exports = {
  SECTION_REGISTRY,
  DATA_SOURCE_RULES,
  checksum,
  validateLandingDocument,
  validateSeo,
  migrateLegacyDocument,
  defaultLandingDocument,
  LEGACY_CONTENT_KEYS,
  CONTENT_SCHEMA,
  defaultLegacyContent,
  ensureLegacyLandingContent,
};
