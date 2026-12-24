# Open App Release Runbook

Operator manual for preparing, certifying, and releasing any MemberJunction Open App — whether a first-party BizApp or an external third-party Open App built on the Open App specification.

- Canonical per-repo release contract: `"release"` block in [`mj-app.json`](../mj-app.json) (or a self-contained standalone `mj-release.json` validated against MJ's [`schemas/mj-release.schema.json`](https://github.com/MemberJunction/MJ/blob/next/schemas/mj-release.schema.json)).
- Metadata migration architecture: [Release Metadata Migrations Guide](https://github.com/MemberJunction/MJ/blob/next/guides/RELEASE_METADATA_MIGRATIONS_GUIDE.md).
- Branching, publishing, and npm Trusted Publishing setup: [`docs/template-docs/publishing.md`](template-docs/publishing.md).

---

## 1. Per-Repo Release Contract (`mj-app.json` `"release"` block)

Every Open App declares its release topology, metadata-sync directories, certification suites, publish safety latch, and backport policy in `mj-app.json` under `"release"` (or in a self-contained standalone root `mj-release.json` if preferred):

| Field | Purpose | Default / Constraint |
|---|---|---|
| `schemaVersion` | Contract schema version | `"1.0"` |
| `repoType` | Repository archetype | `"open-app"` (inherited when embedded in `mj-app.json`) |
| `appName` / `schema` | Canonical app slug & SQL schema (max 63 chars for PG portability) | Inherited from `mj-app.json` (`name` / `schema.name`) when embedded; must match if declared |
| `topoDependencies` | Upstream app/repo slugs that must certify & cut first | Canonical slugs, e.g. `["core-mj"]` or `["core-mj", "acme-common"]` (defaults to `[]` if omitted) |
| `metadataSync` | Directories, holdback glob, `tagPattern` (default `"v*"`), SQL/PG migration paths, `pgConvert`, `verifyCodeGenNoDrift`, optional `versionSource` | `includedDirs` non-empty when `enabled: true`; `excludedOptionalDirs` documents intentionally omitted dirs |
| `certification` | Release Fortress suites (`deterministic`, `liveModel`, `uiRegression`, `mjBench`) and `worldManifestPath` | Works with `mj test estate-certify` |
| `publish` | `strategy`, `dryRunOnly`, opaque `credentialRef`, and `hitlPolicy` | **`dryRunOnly: true` by default**; `hitlPolicy.lts` is always `"github-issue"` |
| `backport` | `enabled`, `ltsBranches`, `labels`, `autoProposeCategories` | Categories: `security`, `data-loss`, `critical-regression` |
| `runbookPath` | Link to this runbook | `"docs/RELEASE_RUNBOOK.md"` |

Validate the contract locally and in CI with zero external dependencies:

```bash
pnpm run check:release-contract
```

> **Safety latch (`dryRunOnly: true`)**: New and template repositories ship with `"publish.dryRunOnly": true`. Automated release orchestrators (such as the SWF `build-engineer` workflow) prepare migrations, run certification, and verify publish targets without executing `npm publish` while `dryRunOnly: true` (direct `publish.yml` gating is a follow-up after dry-run rehearsal sign-off).

---

## 2. Generating the Per-Release `Metadata_Sync` Migration

Individual feature PRs commit declarative `metadata/**/*.json` only — never `*__Metadata_Sync*.sql`. Once per release, generate one consolidated net-change migration from a fresh throwaway database using `mj release metadata-migration`:

### Step 2.1 — Dry-run the plan first (zero side effects)

```bash
pnpm exec mj release metadata-migration --dry-run --json
```

**Tag discovery notes:**
- This template's `publish.yml` creates `v<version>` tags (`v*`, matching the default `metadataSync.tagPattern: "v*"`).
- If your repository uses a different tag format (for example `pkg@x.y.z`), configure `metadataSync.tagPattern` in `mj-app.json` / `mj-release.json` or pass `--last-release-tag <tag>` explicitly.
- Only pass `--initial-release` on a brand-new repository that has **zero git tags**; the command refuses `--initial-release` if any git tag already exists so shipped migrations can never be misclassified as unreleased.

Verify in the JSON output:
- `AppSchema` matches your `mj-app.json` `schema.name` (and `IsOpenApp: true`).
- `HeldBackFiles` lists only newly added-since-tag or untracked `*__Metadata_Sync*.sql` files (never previously shipped migrations).
- `PlannedSteps` verifies fresh-DB readiness, runs `mj migrate --schema <appSchema>`, `mj sync push --log-sql --app-schema <appSchema>`, schema-token verification, `mj migrate convert --split`, and `mj codegen` drift detection.

### Step 2.2 — Run live generation against a fresh throwaway DB

```bash
pnpm exec mj release metadata-migration \
  --holdback-unreleased \
  --check-codegen-drift \
  --json
```

What the command executes deterministically:
1. **Fresh-DB & crash-recovery preflight:** Refuses to run if an unfinished crash journal exists under `.mj-release/holdback/` (run `pnpm exec mj release metadata-migration --recover-holdback` to restore held-back files safely) OR if `<appSchema>.flyway_schema_history` already has applied migrations (bypass only with `--allow-nonfresh-db`).
2. **Fail-closed, repo-local journaled holdback (`SIGINT`/`SIGTERM`/`SIGHUP` + `try/finally`):** Moves only newly added-since-tag (`git diff --relative --no-renames --diff-filter=A`) or untracked `*__Metadata_Sync*.sql` files aside into `.mj-release/holdback/<runId>/` (gitignored; journal path printed to stderr BEFORE moving any file). Backups are NEVER deleted if any restore fails. By default, held-back files are restored in `finally` with `RequiresAction: true` and explicit `git rm` / `rm` guidance (`SupersededFiles`); pass `--replace-held-back` to keep superseded files in a preserved archive (`HoldbackBackupDir`).
3. **Schema-targeted migrate:** Runs `mj migrate --schema <appSchema> --dir <migrationsDir>` (never accidentally targeting core `__mj`).
4. **Native `--log-sql --app-schema` SQL push:** Runs `mj sync push --dir <includedDir> --ci --format json --log-sql --sql-log-dir <tmp> --app-schema <appSchema> --core-schema <coreSchema>`. Core MJ references emit as `${mjSchema}` and app references emit as `${flyway:defaultSchema}` via the canonical SQL lexical scanner (never touching single-quoted strings, comments, or `[User's Name]` identifiers; scanning PG `$$...$$` code bodies). Fails closed on malformed JSON, `success: false`, mutations without a SQL log, or held-back files with zero emitted SQL.
5. **Schema-token verification & optional split:** Verifies zero literal `__mj.` or `<appSchema>.` references leaked without remapping app-only `${flyway:defaultSchema}` calls, and splits large scripts at top-level `GO` boundaries with distinct ascending Flyway timestamps (`+1 min` per part) when `splitMaxLines` is set.
6. **PostgreSQL counterpart (`pgConvert: true`):** Snapshots `migrations-pg/` recursively before invoking `mj migrate convert --split` (inline `mj-sync` conversion; pass `--skip-pg` to skip, or `--bake-codegen --pg-env-file <path>` when baking against a live PG working DB). On any downstream failure, newly created `.pg.sql` files are deleted and any overwritten pre-existing `.pg.sql` files are restored.
7. **CodeGen zero-drift check (`verifyCodeGenNoDrift: true`):** Compares `git status --porcelain -z` SHA-256 working-tree snapshots resolved against `git rev-parse --show-toplevel` before and after `mj codegen`, failing closed outside git or on any file drift and rolling back SQL/PG outputs.

> **Manual single-command push (dev / troubleshooting):** Always pass `--log-sql` (or configure `sqlLogging.enabled: true` + `formatAsMigration: true` in `.mj-sync.json`) when using `--app-schema` or `--auto-app-schema`:
> ```bash
> pnpm exec mj sync push --dir metadata --ci --log-sql --app-schema <your_schema> --format json
> # Or auto-discover the schema from mj-app.json / mj-release.json:
> pnpm exec mj sync push --dir metadata --ci --log-sql --auto-app-schema --format json
> ```

---

## 3. Release Fortress Certification

Before opening or merging the release PR to `main`:

1. Validate append-only test IDs, world manifest, and release contract:
   ```bash
   pnpm run check:test-ids
   node ./.github/scripts/validate-world-manifest.mjs --require-certification
   pnpm run check:release-contract
   ```
2. Run estate certification (core MJ + upstream `topoDependencies` + this app) to produce the SHA-bound `release-manifest.json` and `release-cert-receipt.json`:
   ```bash
   pnpm exec mj test estate-certify --repos-dir <workspace-dir> --tier edge --dialects mssql,postgres
   ```
3. Verify publish targets against the untampered receipt and immutable release manifest before any publish step:
   ```bash
   pnpm exec mj test estate-certify verify-publish \
     --manifest ./release-manifest.json \
     --receipt ./release-cert-receipt.json \
     --targets ./publish-targets.json
   ```

---

## 4. Release PR, HITL Approval, and Publishing

1. Ensure every package change since the last release has a Changesets entry (`.changeset/*.md`) and merge the `Version Packages` PR on `next`.
2. Confirm all `rr:*` Release Readiness checks pass on the release PR (`next` -> `main`):
   - `rr: changesets` (zero pending changesets)
   - `rr: minor bump` (version bumped at least minor when migrations or metadata changed)
   - `rr: metadata shipped` (consolidated `*__Metadata_Sync*.sql` covers all `metadata/` edits since last tag)
   - `rr: base current` (release branch incorporates `main`)
3. Follow `publish.hitlPolicy`:
   - **Edge releases:** Require the configured `hitlPolicy.edge` approval (`pr-approval` or `github-issue`).
   - **LTS releases:** Always require explicit `github-issue` sign-off (`hitlPolicy.lts: "github-issue"`).
4. Keep `publish.dryRunOnly: true` during dry-run rehearsals. Only after maintainer approval and a passing `verify-publish` check should live npm publishing run via OIDC Trusted Publishing (`credentialRef`).

---

## 5. LTS Backports

When `backport.enabled` is `true`:
- Fixes tagged with `backport.labels` or classified under `backport.autoProposeCategories` (`security`, `data-loss`, `critical-regression`) are proposed as cherry-pick PRs targeting each branch in `backport.ltsBranches`.
- Every backport PR carries a `patch` changeset only and undergoes full CI + Release Fortress verification before an LTS patch release is cut.
