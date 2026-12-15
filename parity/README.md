# Legacy PHP parity importer

This package converts the immutable PHP/MySQL dump and `SITE/uploads` snapshot into the four current PostgreSQL services. It records stable legacy-to-target IDs in `content.legacy_id_mappings`, writes an auditable run to `content.legacy_migration_runs`, and produces JSON/Markdown reconciliation reports.

## Safe validation

```bash
pnpm install
pnpm legacy:dry-run
```

The dry run does not connect to or mutate databases. Use `--dump`, `--uploads`, or `--output` to override the detected project paths.

## Apply to a prepared local environment

Apply Content migration `0014_legacy_migration_runs` and all other service migrations first. Set:

- `IDENTITY_DATABASE_URL`, `COMMUNITY_DATABASE_URL`, `PRAYER_DATABASE_URL`, `CONTENT_DATABASE_URL`
- `COMMUNITY_INVITATION_ENCRYPTION_KEY`, `PRAYER_INVITATION_ENCRYPTION_KEY`, `MEDIA_CREDENTIAL_SECRET`
- each service's existing S3 variables (`IDENTITY_S3_*`, `COMMUNITY_S3_*`, `PRAYER_S3_*`, `CONTENT_S3_*`). A shared `LEGACY_UPLOADS_BUCKET` plus standard AWS variables is also supported for a deliberately shared store.

Then run:

```bash
pnpm legacy:apply
```

The supplied snapshot intentionally cannot be applied yet: it has no `users_employments` export, 44 dependent rows reference missing parents, and 23 files have no exported parent (including library ID 73). Dry-run records the exact lists. Apply remains blocked until the missing exports are supplied or the product owner records a disposition for those rows/files; the importer never invents labels or silently discards them. `--skip-upload-transfer` exists only for controlled database-only rehearsals, is recorded in the report, and cannot produce a passing reconciliation.

Relational and file orphans are quarantined in the report. The importer does not synthesize missing parents. Replaying the same snapshot skips unchanged mapped rows and updates changed mapped rows, which is the supported forward-fix/rollback procedure for the multi-database import.

## Transformations and checkpoints

The CLI owns the Prayer adapter and its normalization code. The pinned `src/landing-document-v1.cjs` is the Content landing document contract for this importer. Only integration tests read the neighboring services. When that contract changes, review compatibility, refresh the pinned adapter deliberately and update the package version. The integration test compares the exact source with Content.

Each JSON report includes `importer.version`, a SHA-256 digest of the package, lockfile and source files, and their individual hashes. Apply records the version and hashes before the first transfer. The Content journal records `report.activeStage` before each stage and `report.lastCompletedStage` after validation. If a process stops abruptly its status can remain `running`. Verify that the previous process has stopped and compare both input checksums and the importer digest before retrying.

Retry with the same inputs and options. The CLI starts a new attempt, writes files under the same object keys and verifies the returned bytes. It reuses reserved IDs and rechecks the target rows. Stages are not a distributed transaction. An interruption can leave committed rows or uploaded objects, and a versioned bucket can retain previous versions.

The cross-service tests in `tests/integration` use disposable migrated databases. Set `PARITY_SYNTHETIC=1`, `TEST_DATABASE_URL` for Content and `TEST_IDENTITY_DATABASE_URL` for Identity. With dependencies installed in parity, Prayer and Content, run `node --test tests/integration/*.test.js tests/integration/*.test.cjs`. The resume test uses a local object-store double.
