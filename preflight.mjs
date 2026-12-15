import fs from "node:fs";
import path from "node:path";
import { createPrivateKey, createPublicKey } from "node:crypto";

const args = process.argv.slice(2);
const skipMonitoring = args.includes("--skip-monitoring");
const envFile = path.resolve(
  args.find((value) => !value.startsWith("--")) ??
    path.join(import.meta.dirname, ".env.prod"),
);

function parseEnv(source) {
  const result = {};
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator < 1) continue;
    const name = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[name] = value;
  }
  return result;
}

if (!fs.existsSync(envFile))
  throw new Error(`Production environment file not found: ${envFile}`);
const env = parseEnv(fs.readFileSync(envFile, "utf8"));
const errors = [];
const required = [
  "DOCKER",
  "API_DOMAIN",
  "MONITORING_DOMAIN",
  "LEGACY_SITE_DOMAIN",
  "CERTBOT_EMAIL",
  "ADMINER_UPSTREAM",
  "DB_ADMIN_HTPASSWD_FILE",
  "CORS_ORIGINS",
  "FRONTEND_ORIGINS",
  "STORAGE_CORS_ORIGINS",
  "COOKIE_SECURE",
  "COOKIE_SAME_SITE",
  "PUBLIC_WEB_BASE_URL",
  "MEDIA_PUBLIC_BASE_URL",
  "IDENTITY_BASE_URL",
  "CONTENT_BASE_URL",
  "COMMUNITY_BASE_URL",
  "PRAYER_BASE_URL",
  "NOTIFICATIONS_BASE_URL",
  "MEDIA_BASE_URL",
  "IDENTITY_S3_INTERNAL_ENDPOINT",
  "CONTENT_S3_INTERNAL_ENDPOINT",
  "COMMUNITY_S3_INTERNAL_ENDPOINT",
  "PRAYER_S3_INTERNAL_ENDPOINT",
  "IDENTITY_S3_PUBLIC_ENDPOINT",
  "CONTENT_S3_PUBLIC_ENDPOINT",
  "COMMUNITY_S3_PUBLIC_ENDPOINT",
  "PRAYER_S3_PUBLIC_ENDPOINT",
  "IDENTITY_RABBITMQ_URL",
  "CONTENT_RABBITMQ_URL",
  "COMMUNITY_RABBITMQ_URL",
  "PRAYER_RABBITMQ_URL",
  "TRANSCRIBER_RABBITMQ_URL",
  "MODEL_PATH_HOST",
  "FRONTEND_OAUTH_CALLBACK_URL",
  "VK_CLIENT_ID",
  "VK_CLIENT_SECRET",
  "VK_REDIRECT_URI",
  "YANDEX_CLIENT_ID",
  "YANDEX_CLIENT_SECRET",
  "YANDEX_REDIRECT_URI",
  "JWT_PRIVATE_KEY",
  "JWT_PUBLIC_KEY",
  "SERVICE_JWT_PUBLIC_KEYS_JSON",
  "IDENTITY_SERVICE_PRIVATE_KEY",
  "IDENTITY_SERVICE_PUBLIC_KEY",
  "CONTENT_SERVICE_PRIVATE_KEY",
  "COMMUNITY_SERVICE_PRIVATE_KEY",
  "PRAYER_SERVICE_PRIVATE_KEY",
  "NOTIFICATIONS_SERVICE_PRIVATE_KEY",
  "NOTIFICATIONS_SERVICE_PUBLIC_KEY",
];

for (const name of ["COMMUNITY_INVITATION_ENCRYPTION_KEY", "PRAYER_INVITATION_ENCRYPTION_KEY"]) {
  if ((env[name] ?? "").length < 32) errors.push(name + " must contain at least 32 characters");
}
for (const name of required) {
  if (!env[name]) errors.push(`${name} is required`);
}

function normalizedPem(value) {
  return value?.replace(/\\+(?:r\\+)?n/g, "\n").replace(/\r\n/g, "\n");
}

function describePemShape(value) {
  if (!value) return "empty";
  if (value.startsWith("-----BEGIN ")) {
    const decoded = normalizedPem(value);
    const lines = decoded.split("\n").length;
    const hasEnd = /-----END [A-Z0-9 ]+-----\s*$/.test(decoded);
    return `PEM marker present, lines=${lines}, end marker=${hasEnd ? "present" : "missing"}`;
  }
  try {
    const decoded = Buffer.from(value, "base64").toString("utf8");
    if (decoded.startsWith("-----BEGIN ")) return "base64-encoded PEM";
  } catch {
    // Buffer decoding is deliberately best-effort for a non-secret shape hint.
  }
  return "PEM marker missing";
}

for (const name of [
  "JWT_PRIVATE_KEY",
  "IDENTITY_SERVICE_PRIVATE_KEY",
  "CONTENT_SERVICE_PRIVATE_KEY",
  "COMMUNITY_SERVICE_PRIVATE_KEY",
  "PRAYER_SERVICE_PRIVATE_KEY",
  "NOTIFICATIONS_SERVICE_PRIVATE_KEY",
]) {
  if (!env[name]) continue;
  try {
    createPrivateKey(normalizedPem(env[name]));
  } catch {
    errors.push(`${name} must be a valid private PEM (${describePemShape(env[name])})`);
  }
}
for (const name of [
  "JWT_PUBLIC_KEY",
  "IDENTITY_SERVICE_PUBLIC_KEY",
  "NOTIFICATIONS_SERVICE_PUBLIC_KEY",
]) {
  if (!env[name]) continue;
  try {
    createPublicKey(normalizedPem(env[name]));
  } catch {
    errors.push(`${name} must be a valid public PEM (${describePemShape(env[name])})`);
  }
}

if (env.SERVICE_JWT_PUBLIC_KEYS_JSON) {
  try {
    const keyring = JSON.parse(env.SERVICE_JWT_PUBLIC_KEYS_JSON);
    if (!keyring || Array.isArray(keyring) || typeof keyring !== "object") {
      throw new Error("keyring must be an object");
    }
    for (const value of Object.values(keyring)) createPublicKey(normalizedPem(value));
  } catch {
    errors.push("SERVICE_JWT_PUBLIC_KEYS_JSON must be a JSON object of valid public PEM keys");
  }
}
for (const [name, value] of Object.entries(env)) {
  if (/CHANGE_ME/i.test(value)) errors.push(`${name} still contains CHANGE_ME`);
}

const docker = env.DOCKER?.toLowerCase();
if (!["true", "false"].includes(docker))
  errors.push("DOCKER must be exactly true or false");
if (env.MOLITVA_NETWORK_NAME !== "molitva-backend")
  errors.push("MOLITVA_NETWORK_NAME must be molitva-backend");
if (env.RABBITMQ_ADMIN_NETWORK_NAME !== "molitva-admin") {
  errors.push("RABBITMQ_ADMIN_NETWORK_NAME must be molitva-admin");
}
const internalUrls = [
  "IDENTITY_BASE_URL",
  "IDENTITY_ACCESS_JWKS_URL",
  "IDENTITY_SERVICE_JWKS_URL",
  "CONTENT_BASE_URL",
  "CONTENT_SERVICE_JWKS_URL",
  "COMMUNITY_BASE_URL",
  "COMMUNITY_SERVICE_JWKS_URL",
  "PRAYER_BASE_URL",
  "PRAYER_SERVICE_JWKS_URL",
  "NOTIFICATIONS_BASE_URL",
  "NOTIFICATIONS_SERVICE_JWKS_URL",
  "IDENTITY_S3_INTERNAL_ENDPOINT",
  "CONTENT_S3_INTERNAL_ENDPOINT",
  "COMMUNITY_S3_INTERNAL_ENDPOINT",
  "PRAYER_S3_INTERNAL_ENDPOINT",
];
const publicUrls = [
  "PUBLIC_WEB_BASE_URL",
  "PRAYER_PUBLIC_BASE_URL",
  "MEDIA_PUBLIC_BASE_URL",
  "IDENTITY_S3_PUBLIC_ENDPOINT",
  "CONTENT_S3_PUBLIC_ENDPOINT",
  "COMMUNITY_S3_PUBLIC_ENDPOINT",
  "PRAYER_S3_PUBLIC_ENDPOINT",
  "MEDIA_BASE_URL",
  "FRONTEND_OAUTH_CALLBACK_URL",
];

function checkedUrl(name) {
  if (!env[name]) return null;
  try {
    return new URL(env[name]);
  } catch {
    errors.push(`${name} must be an absolute URL`);
    return null;
  }
}

for (const name of internalUrls) {
  const url = checkedUrl(name);
  if (!url) continue;
  if (docker === "true") {
    if (url.protocol !== "http:")
      errors.push(`${name} must use http when DOCKER=true`);
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(url.hostname)) {
      errors.push(
        `${name} must use a Docker DNS service name when DOCKER=true`,
      );
    }
  } else if (docker === "false" && url.protocol !== "https:") {
    errors.push(`${name} must use https when DOCKER=false`);
  }
}
for (const name of publicUrls) {
  const url = checkedUrl(name);
  if (url && url.protocol !== "https:")
    errors.push(`${name} must always use https`);
}

function checkedOrigins(name) {
  const origins = new Set();
  const values = (env[name] ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  for (const raw of values) {
    let url;
    try {
      url = new URL(raw);
    } catch {
      errors.push(`${name} contains an invalid origin`);
      continue;
    }
    if (url.protocol !== "https:")
      errors.push(`${name} origins must use https`);
    if (url.origin !== raw) {
      errors.push(
        `${name} entries must be origins without paths or trailing slashes`,
      );
    }
    origins.add(url.origin);
  }
  return origins;
}

const browserOriginLists = new Map([
  ["CORS_ORIGINS", checkedOrigins("CORS_ORIGINS")],
  ["FRONTEND_ORIGINS", checkedOrigins("FRONTEND_ORIGINS")],
  ["STORAGE_CORS_ORIGINS", checkedOrigins("STORAGE_CORS_ORIGINS")],
]);
const requiredBrowserOrigins = new Set();
const publicWebUrl = checkedUrl("PUBLIC_WEB_BASE_URL");
if (publicWebUrl) requiredBrowserOrigins.add(publicWebUrl.origin);
if (env.LEGACY_SITE_DOMAIN)
  requiredBrowserOrigins.add(`https://${env.LEGACY_SITE_DOMAIN}`);
for (const [name, origins] of browserOriginLists) {
  for (const origin of requiredBrowserOrigins) {
    if (!origins.has(origin)) errors.push(`${name} must include ${origin}`);
  }
}
if (env.COOKIE_SECURE?.toLowerCase() !== "true")
  errors.push("COOKIE_SECURE must be true");
if (!["lax", "strict", "none"].includes(env.COOKIE_SAME_SITE?.toLowerCase())) {
  errors.push("COOKIE_SAME_SITE must be lax, strict or none");
}
if (env.COOKIE_SAME_SITE?.toLowerCase() !== "none") {
  errors.push(
    "COOKIE_SAME_SITE must be none while the frontend and API use different site domains",
  );
}
for (const name of [
  "IDENTITY_RABBITMQ_URL",
  "CONTENT_RABBITMQ_URL",
  "COMMUNITY_RABBITMQ_URL",
  "PRAYER_RABBITMQ_URL",
  "TRANSCRIBER_RABBITMQ_URL",
]) {
  const url = checkedUrl(name);
  if (!url) continue;
  if (url.protocol !== "amqps:") errors.push(`${name} must use amqps`);
  if (!url.username || url.password)
    errors.push(`${name} needs a username and must not embed a password`);
}
if (env.MODEL_PATH_HOST) {
  if (!path.isAbsolute(env.MODEL_PATH_HOST)) {
    errors.push("MODEL_PATH_HOST must be an absolute path");
  } else if (!fs.existsSync(env.MODEL_PATH_HOST)) {
    errors.push(`MODEL_PATH_HOST does not exist: ${env.MODEL_PATH_HOST}`);
  } else if (!fs.statSync(env.MODEL_PATH_HOST).isDirectory()) {
    errors.push("MODEL_PATH_HOST must be an unpacked model directory");
  }
}

const monitoringFiles = new Set([
  "MOLITVA_ALERT_WEBHOOK_FILE",
  "MOLITVA_METRICS_TOKEN_FILE",
  "RABBITMQ_METRICS_PASSWORD_FILE",
  "IDENTITY_MINIO_METRICS_TOKEN_FILE",
  "CONTENT_MINIO_METRICS_TOKEN_FILE",
  "COMMUNITY_MINIO_METRICS_TOKEN_FILE",
  "PRAYER_MINIO_METRICS_TOKEN_FILE",
]);
if (!skipMonitoring && !env.MOLITVA_ALERT_WEBHOOK_FILE) errors.push("Missing MOLITVA_ALERT_WEBHOOK_FILE");
const secretFiles = Object.entries(env).filter(
  ([name]) =>
    /_FILE$/.test(name) &&
    name !== "SERVICE_ENV_FILE" &&
    !(skipMonitoring && monitoringFiles.has(name)),
);
for (const [name, value] of secretFiles) {
  if (!value) errors.push(`${name} is required`);
  else {
    const file = path.isAbsolute(value)
      ? value
      : path.resolve(path.dirname(envFile), value);
    if (!fs.existsSync(file)) errors.push(`${name} does not exist: ${value}`);
  }
}

if (env.DB_ADMIN_HTPASSWD_FILE) {
  const passwordFile = path.isAbsolute(env.DB_ADMIN_HTPASSWD_FILE)
    ? env.DB_ADMIN_HTPASSWD_FILE
    : path.resolve(path.dirname(envFile), env.DB_ADMIN_HTPASSWD_FILE);
  if (fs.existsSync(passwordFile)) {
    const passwordMode = fs.statSync(passwordFile).mode & 0o777;
    if (passwordMode & 0o037) {
      errors.push(
        `DB_ADMIN_HTPASSWD_FILE permissions are too broad (${passwordMode.toString(8)}); use chmod 600 or 640`,
      );
    }
    const entries = fs
      .readFileSync(passwordFile, "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));
    if (!entries.length) {
      errors.push("DB_ADMIN_HTPASSWD_FILE must contain at least one user");
    } else if (
      entries.some(
        (line) =>
          !/^[^:\s]+:\$(?:2[aby]|apr1|5|6)\$/.test(line),
      )
    ) {
      errors.push(
        "DB_ADMIN_HTPASSWD_FILE must contain htpasswd entries using bcrypt, apr1 or crypt SHA-256/SHA-512 hashes",
      );
    }
  }
}
const metricsTokenFile = path.isAbsolute(env.MOLITVA_METRICS_TOKEN_FILE ?? "")
  ? env.MOLITVA_METRICS_TOKEN_FILE
  : path.resolve(path.dirname(envFile), env.MOLITVA_METRICS_TOKEN_FILE ?? "");
if (
  !skipMonitoring &&
  env.MOLITVA_METRICS_TOKEN_FILE &&
  fs.existsSync(metricsTokenFile)
) {
  const monitoringToken = fs.readFileSync(metricsTokenFile, "utf8").trim();
  if (monitoringToken !== env.METRICS_BEARER_TOKEN) {
    errors.push(
      "MOLITVA_METRICS_TOKEN_FILE must contain the same value as METRICS_BEARER_TOKEN",
    );
  }
}

if (errors.length) {
  console.error("Production preflight failed:");
  for (const error of [...new Set(errors)]) console.error(`- ${error}`);
  process.exit(1);
}
console.log(
  `Production preflight passed (${docker === "true" ? "Docker DNS/HTTP" : "external HTTPS"} mode${skipMonitoring ? ", core bootstrap" : ""}).`,
);
