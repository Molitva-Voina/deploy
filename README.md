# Production deployment

Production deployment is owned by each service repository. Every repository contains its own `.github/workflows/deploy.yml`, verifies only its own code and updates only its own Docker Compose project:

- `identity`
- `content`
- `community`
- `prayer`
- `pray_rep` (Transcriber)
- `notifications`
- `event-bus`
- `monitoring`
- `nginx`

The `deploy` repository is no longer a GitHub Actions orchestrator. Its scripts remain available for initial server bootstrap, complete-system diagnostics and an emergency manual deployment.

Application secrets are never copied into Compose files or committed to Git. The production environment, SMTP password, database passwords, JWT keys, MinIO credentials, RabbitMQ credentials and PKI stay on the server under `/opt/molitva/config` and `/opt/molitva/secrets`.

## How an individual workflow deploys

On a push to `main` or `master`, the workflow only verifies the repository. Production deployment starts explicitly through `workflow_dispatch`; this prevents a first push or an ordinary update from changing the server unexpectedly. The manual deployment job:

1. checks out and verifies that repository;
2. connects to the server using a dedicated SSH key and a pinned host key;
3. acquires `/opt/molitva/state/deploy.lock`, so two independent repository deployments cannot mutate shared Docker resources simultaneously;
4. fetches the exact `${GITHUB_SHA}` in `/opt/molitva/repositories/<service>`;
5. validates and starts that service's production Compose project;
6. waits for container health and records the deployed SHA in `/opt/molitva/state/<service>.sha`.

Nginx is additionally checked against the two public HTTPS endpoints after startup. Event Bus creates the shared networks and performs the idempotent RabbitMQ user bootstrap.

The workflows deliberately do not use a cross-repository token. The server deployment user must already have read access to the matching repository, as described in the Git server setup instructions.

## GitHub configuration for every repository

Create an environment named `production` in every one of the nine repositories. Add the same environment secrets:

| Name                 | Value                                                                                |
| -------------------- | ------------------------------------------------------------------------------------ |
| `DEPLOY_HOST`        | Server hostname or IP address                                                        |
| `DEPLOY_USER`        | Non-root deployment user with access to Docker and `/opt/molitva`                    |
| `DEPLOY_SSH_KEY`     | Dedicated private SSH key used by GitHub Actions to connect to the server            |
| `DEPLOY_KNOWN_HOSTS` | Pinned server host-key line, with its fingerprint verified through a trusted channel |

Optional environment variables:

| Name          | Default        |
| ------------- | -------------- |
| `DEPLOY_PORT` | `22`           |
| `DEPLOY_ROOT` | `/opt/molitva` |

If the organization supports shared Actions secrets and variables, these four secrets and two variables can be configured once at organization level and restricted to the nine production repositories.

## Pinned MinIO images

The pinned MinIO server and client container images used by this project are no longer available from Quay. The `deploy` repository therefore owns auditable builds from the final archived upstream releases:

- `ghcr.io/molitva-voina/minio:RELEASE.2025-10-15T17-29-55Z`
- `ghcr.io/molitva-voina/mc:RELEASE.2025-08-13T08-35-41Z`

Run the `Publish pinned storage images` workflow after changing anything under `images/minio` or `images/mc`. The workflow publishes pinned `linux/amd64` and `linux/arm64` images with provenance and an SBOM. It never publishes a floating `latest` tag.

Make both GHCR packages public before updating or deploying a service repository. Public read access keeps development, GitHub-hosted verification and the production Docker host independent from a long-lived registry credential. The source, licenses and exact upstream release tags remain recorded in the images and this repository.

Service Compose files accept `MINIO_IMAGE` and `MINIO_MC_IMAGE` overrides and otherwise use the pinned organization images above. These variables change only the container source; service names, ports, volumes, credentials, S3 endpoints, policies, lifecycle rules and stored data remain unchanged.

Safe rollout order:

1. publish both images and make the GHCR packages public;
2. verify unauthenticated pulls on the production host;
3. deploy one non-production or empty-volume instance and run its MinIO initialization job;
4. back up production volumes and deploy the four storage-owning services one at a time;
5. run `Bootstrap MinIO monitoring tokens` only after all four MinIO containers are healthy.

Do not delete or recreate an existing MinIO volume during the image replacement. Rolling back only requires setting `MINIO_IMAGE` and `MINIO_MC_IMAGE` to a previously tested mirror and redeploying with the same volume.

## One-time server preparation

Install Docker Engine, Docker Compose 2.24+, Git, OpenSSL, `curl` and `flock`/util-linux. Use the dedicated deployment user `oleg`. Docker group membership is effectively root-level access.

Create the server-only directory tree:

```bash
sudo install -d -o oleg -g oleg -m 750 \
  /opt/molitva/config /opt/molitva/repositories /opt/molitva/secrets \
  /opt/molitva/state
sudo install -d -o oleg -g oleg -m 700 \
  /opt/molitva/secrets/rabbitmq /opt/molitva/secrets/monitoring
```

Create the separate nginx Basic Auth password used by the database editor at
`https://api.molitvavoina.ru/db/`. On Debian or Ubuntu, `htpasswd` is provided
by `apache2-utils`:

```bash
sudo apt-get install apache2-utils
sudo htpasswd -cB /opt/molitva/secrets/db-admin.htpasswd dbadmin
sudo chown oleg:oleg /opt/molitva/secrets/db-admin.htpasswd
sudo chmod 600 /opt/molitva/secrets/db-admin.htpasswd
```

Keep this password different from every PostgreSQL password. The production
preflight rejects a missing, weakly hashed, or overly permissive password file.
Adminer itself has no published host port; after Basic Auth it accepts the
normal service database credentials documented in the Nginx repository.

Clone each repository into the directory whose name matches `SERVICE_NAME` in its workflow:

```text
/opt/molitva/repositories/identity
/opt/molitva/repositories/content
/opt/molitva/repositories/community
/opt/molitva/repositories/prayer
/opt/molitva/repositories/pray_rep
/opt/molitva/repositories/notifications
/opt/molitva/repositories/event-bus
/opt/molitva/repositories/monitoring
/opt/molitva/repositories/nginx
```

The deployment user must be able to run `git fetch` in every directory non-interactively. It must also own `/opt/molitva/state` and be able to read `/opt/molitva/config/.env.prod` plus the required files under `/opt/molitva/secrets`.

Copy `.env.prod.example` to `/opt/molitva/config/.env.prod`, replace every `CHANGE_ME`, and set mode `600` (or `640` when the deployment user belongs to the owning group). Generate the RabbitMQ password files and PKI with `event-bus/scripts/generate-production-pki.sh`. The application metrics file must contain exactly `METRICS_BEARER_TOKEN`; RabbitMQ Monitoring uses its `monitoring-password` file. Each MinIO instance needs its own Prometheus token after the first storage bootstrap.

Point `api.molitvavoina.ru` and `monitoring.molitvavoina.ru` to the server. Permit inbound TCP 80/443 and the deployment SSH port only. Databases, MinIO, RabbitMQ and application ports remain private.

Use these production values:

```dotenv
API_DOMAIN=api.molitvavoina.ru
MONITORING_DOMAIN=monitoring.molitvavoina.ru
CERTBOT_CERT_NAME=molitvavoina
```

The Media/SFU server is operated separately at `https://media.molitvavoina.ru`. Prayer and Transcriber use that HTTPS URL directly; it must not be attached to the backend Docker network.

Install an unpacked Vosk model on the server (outside Git) and point `MODEL_PATH_HOST` at that directory. The directory must contain the model files themselves rather than another nested archive directory.

## First deployment order

Run `prepare-production-host.yml` before the first individual deployment and after updating the inventory tools. This installs `service-inventory.sh` and `release-state.mjs` under `/opt/molitva/state` while holding the deployment lock. The host needs Node.js 22.14 or newer. For a custom deployment root install the same files in its `state` directory.

Run the service workflows manually in the following order.

1. Event Bus
2. Identity
3. Content
4. Community
5. Notifications
6. Prayer
7. Transcriber (`pray_rep`), after the Vosk model directory is present
8. Monitoring
9. Nginx

After initial deployment, repositories may deploy independently. The server-wide lock serializes overlapping runs. Deploy Nginx after endpoint or domain changes because its workflow checks both public domains.

## Local release verification

From the workspace parent of the repositories, use a fresh destination for each check.

```bash
bash deploy/snapshot-local.sh deploy/state/local-check
cd deploy/state/local-check
sha256sum -c SHA256SUMS
bash bundle/deploy/verify-bundle.sh bundle true
```

The snapshot combines tracked and non-ignored working files for all eleven repositories and the selected parity sources using an isolated Git object store and index. The manifest lists the starting HEADs and Git tree IDs before adding the manifest itself. The archive name is the final Git tree ID. Keep the archive and checksums private. Inspect new files before sharing any snapshot. Each verification should start from a fresh extraction. The full check requires Docker Compose, Node.js 22.14, pnpm or Corepack, Firefox, Python with venv and package access. It only uses disposable dependencies and a local alert receiver.

## Manual full-system utilities

[Recovery after a failed deployment](RECOVERY.md) covers the release inventory, schema compatibility and verified image restoration.

The scripts in this repository remain useful for bootstrap and diagnostics when all service directories are available in one local bundle:

```bash
bash deploy/verify-bundle.sh . false
bash deploy/deploy.sh /opt/molitva/config/.env.prod
node deploy/smoke-test.mjs /opt/molitva/config/.env.prod
```

They are not invoked by the per-repository GitHub workflows.

## `DOCKER` mode

- `DOCKER=true`: service-to-service and private MinIO URLs use explicit `http://container-name:port` addresses on `molitva-backend`.
- `DOCKER=false`: those variables use explicit HTTPS endpoints.
- Public storage, Media playback/WebSocket and frontend URLs are always HTTPS.
- RabbitMQ is always AMQPS with server verification and a client certificate; `DOCKER` does not weaken it.

The current production layout uses `DOCKER=true`. `api.molitvavoina.ru` publishes application API routes, four S3 prefixes and the protected `/db/` database editor; `media.molitvavoina.ru` publishes Media WebSocket and recordings; `monitoring.molitvavoina.ru` publishes Grafana.

## Browser origins

`CORS_ORIGINS`, `FRONTEND_ORIGINS` and `STORAGE_CORS_ORIGINS` are comma-separated exact origins without
paths or trailing slashes. They must include both `https://molitvavoina.ru` and the currently served legacy
frontend origin `https://xn--80aaeb1adqhpdf8b.xn--p1ai`. Because that frontend and
`api.molitvavoina.ru` are different browser sites, Identity uses `COOKIE_SAME_SITE=none` together with
`COOKIE_SECURE=true` for its refresh cookie.

The production preflight rejects missing origins, insecure origin URLs and a cookie policy that cannot work
with the current cross-site frontend layout. The full smoke test verifies API and S3 preflight responses for
every configured browser origin.
