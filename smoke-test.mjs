import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const args = process.argv.slice(2);
const coreOnly = args.includes("--core");
const envFile = path.resolve(
  args.find((value) => !value.startsWith("--")) ??
    path.join(import.meta.dirname, ".env.prod"),
);
const rootDir = path.resolve(import.meta.dirname, "..");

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

if (!fs.existsSync(envFile)) {
  throw new Error(`Production environment file not found: ${envFile}`);
}
const env = parseEnv(fs.readFileSync(envFile, "utf8"));

const stacks = [
  {
    name: "event-bus",
    files: ["event-bus/docker-compose.production.example.yml"],
    services: ["rabbitmq"],
  },
  {
    name: "identity",
    files: [
      "identity/docker-compose.yml",
      "identity/docker-compose.production.yml",
    ],
    services: ["identity", "identity-db", "identity-redis", "identity-minio"],
  },
  {
    name: "content",
    files: [
      "content/docker-compose.yml",
      "content/docker-compose.production.yml",
    ],
    services: ["content", "content-db", "content-minio", "content-clamav"],
  },
  {
    name: "community",
    files: [
      "community/docker-compose.yml",
      "community/docker-compose.production.yml",
    ],
    services: [
      "community",
      "community-db",
      "community-minio",
      "community-clamav",
    ],
  },
  {
    name: "notifications",
    files: [
      "notifications/docker-compose.yml",
      "notifications/docker-compose.production.yml",
    ],
    services: ["notifications", "notifications-worker", "notifications-db"],
  },
  {
    name: "prayer",
    files: [
      "prayer/docker-compose.yml",
      "prayer/docker-compose.production.yml",
    ],
    services: ["prayer", "prayer-worker", "prayer-db", "prayer-minio"],
  },
  {
    name: "pray_rep",
    files: [
      "pray_rep/docker-compose.yml",
      "pray_rep/docker-compose.production.yml",
    ],
    services: ["transcriber"],
  },
  {
    name: "nginx",
    files: ["nginx/docker-compose.yml", "nginx/docker-compose.production.yml"],
    services: ["nginx", "adminer", "certbot-renew"],
  },
];

if (!coreOnly) {
  stacks.splice(stacks.length - 1, 0, {
    name: "monitoring",
    files: [
      "monitoring/docker-compose.yml",
      "monitoring/docker-compose.production.yml",
    ],
    services: [
      "loki",
      "prometheus",
      "alloy",
      "grafana",
      "alertmanager",
      "node-exporter",
      "cadvisor",
      "blackbox-exporter",
    ],
  });
}

function run(command, commandArgs, options = {}) {
  return execFileSync(command, commandArgs, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  }).trim();
}

function composeArgs(stack, tail) {
  const result = [
    "compose",
    "--env-file",
    envFile,
    "--project-directory",
    path.join(rootDir, stack.name),
  ];
  for (const file of stack.files) result.push("-f", path.join(rootDir, file));
  return result.concat(tail);
}

function serviceState(stack, service) {
  const ids = run(
    "docker",
    composeArgs(stack, ["ps", "--all", "--quiet", service]),
  )
    .split(/\r?\n/)
    .filter(Boolean);
  if (ids.length !== 1) return `${stack.name}/${service}: container not found`;

  const state = JSON.parse(
    run("docker", ["inspect", "--format", "{{json .State}}", ids[0]]),
  );
  if (!state.Running) {
    return `${stack.name}/${service}: ${state.Status}${state.ExitCode == null ? "" : ` (${state.ExitCode})`}`;
  }
  if (state.Health && state.Health.Status !== "healthy") {
    return `${stack.name}/${service}: health is ${state.Health.Status}`;
  }
  return null;
}

function currentContainerErrors() {
  const errors = [];
  for (const stack of stacks) {
    for (const service of stack.services) {
      try {
        const error = serviceState(stack, service);
        if (error) errors.push(error);
      } catch (error) {
        errors.push(`${stack.name}/${service}: ${error.message}`);
      }
    }
  }
  return errors;
}

async function waitForContainers() {
  for (let attempt = 1; attempt <= 48; attempt += 1) {
    const errors = currentContainerErrors();
    if (errors.length === 0) return;
    if (attempt === 48) {
      throw new Error(
        `Containers did not become healthy:\n- ${errors.join("\n- ")}`,
      );
    }
    if (attempt === 1 || attempt % 6 === 0) {
      console.log(
        `Waiting for containers (${attempt}/48): ${errors.join("; ")}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
}

async function waitForHttp(label, url, accepted) {
  let lastError = "no response";
  for (let attempt = 1; attempt <= 30; attempt += 1) {
    try {
      const response = await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      });
      if (accepted(response.status)) {
        console.log(`${label}: ${response.status} ${url}`);
        return;
      }
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  throw new Error(`${label} failed at ${url}: ${lastError}`);
}

async function waitForCors(label, url, origin) {
  let lastError = "no response";
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    try {
      const response = await fetch(url, {
        method: "OPTIONS",
        headers: {
          Origin: origin,
          "Access-Control-Request-Method": "GET",
        },
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      });
      if (
        response.status === 204 &&
        response.headers.get("access-control-allow-origin") === origin
      ) {
        console.log(`${label}: ${response.status} ${origin}`);
        return;
      }
      lastError = `HTTP ${response.status}, allow-origin=${response.headers.get("access-control-allow-origin") ?? "missing"}`;
    } catch (error) {
      lastError = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  throw new Error(`${label} failed for ${origin}: ${lastError}`);
}

await waitForContainers();

const apiDomain = env.API_DOMAIN;
if (!apiDomain) throw new Error("API_DOMAIN is missing");
await waitForHttp(
  "API health",
  `https://${apiDomain}/health`,
  (status) => status === 200,
);
await waitForHttp(
  "Database admin authentication boundary",
  `https://${apiDomain}/db/`,
  (status) => status === 401,
);
const browserOrigins = (env.CORS_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
if (!browserOrigins.length) throw new Error("CORS_ORIGINS is missing");
for (const origin of browserOrigins) {
  for (const endpoint of [
    "/api/v1/auth/login",
    "/api/v1/meta",
    "/api/v1/sessions",
    "/v1/groups",
    "/identity/__cors_probe__",
  ]) {
    await waitForCors(
      `CORS ${endpoint}`,
      `https://${apiDomain}${endpoint}`,
      origin,
    );
  }
}
await waitForHttp(
  "Media route",
  `${env.MEDIA_BASE_URL.replace(/\/$/, "")}/getRecord/__deployment_probe__`,
  (status) => status >= 200 && status < 500,
);

if (!coreOnly) {
  const monitoringDomain = env.MONITORING_DOMAIN;
  if (!monitoringDomain) throw new Error("MONITORING_DOMAIN is missing");
  await waitForHttp(
    "Grafana health",
    `https://${monitoringDomain}/api/health`,
    (status) => status === 200,
  );
}

console.log(
  `Production smoke test passed (${coreOnly ? "core" : "all"} mode).`,
);
