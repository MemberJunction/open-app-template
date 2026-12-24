# 9 · Testing

## The framework

**Vitest** is MJ's standard (Jest is deprecated). This template's packages
ship `"test"` script stubs — replace them with real suites as you add code;
a stubbed test passing vacuously is a latent failure wearing a green light.

## Running

```sh
pnpm test                                  # all packages (turbo, cached)
pnpm --filter <pkg> run test               # one package
pnpm --filter <pkg> run test:watch         # watch mode (per package)
pnpm exec turbo run test --filter=...[HEAD~1]    # only changed packages
```

## Writing

- Files in `src/__tests__/`, named `<Source>.test.ts`, one per source file.
- `import { describe, it, expect, vi, beforeEach } from 'vitest'`.
- **No database connections in unit tests** — mock externals
  (`@memberjunction/test-utils` has singleton-reset, mock entities, mock
  RunView helpers).
- Deterministic and fast (< 5s per file). Descriptive names that read as
  specifications; cover the normal case, edge cases, and invalid input.

```typescript
describe('MyClass', () => {
  beforeEach(() => { /* reset state */ });
  describe('MyMethod', () => {
    it('handles the normal case', () => { ... });
    it('handles edge case: empty input', () => { ... });
    it('throws on invalid input', () => { ... });
  });
});
```

## Expectations

- Changing a package = running its tests before done; broken tests are yours
  to fix (renames, changed signatures/returns, new required params — all of it).
- Every PR must be green in CI before merge.
- Report results honestly: pass/fail/skip counts, and what wasn't run.


## Release Fortress & Append-Only Test IDs

This template ships optional Release Fortress metadata starters under
`metadata-optional/` so new Open Apps start with durable, cross-layer
integration and UI regression contracts without polluting `metadata/` until
you opt in:

- [`metadata-optional/integration-test/`](../../metadata-optional/integration-test/README.md) — `MJ: Tests` starter (`IntegrationTestDriver`, `IT-SAMPLE-0001`) plus its `MJ: Test Suites` record (`mj-sample-app-integration`) declaring placeholder check bundle `sample-app-security` (fails loudly until registered via `testing.checkModules`; `noTeardown` / `worldManifest*` / `securityChecks.negativeChecks` are forward-looking descriptors not yet executed by current MJ drivers).
- [`metadata-optional/regression-test/`](../../metadata-optional/regression-test/README.md) — `MJ: Tests` starter (`ComputerUseTestDriver`, `REG-SAMPLE-0001`) using `InputDefinition.goal`/`startUrl` with `{{baseUrl}}` and `{{world.records.mj-sample-app.primary}}` (placeholder route; standalone `PlaywrightTestDriver` and automatic `world.*` resolution are not yet shipped in the current MJ checkout).
- [`world-manifest.template.json`](../../world-manifest.template.json) — additive OpenApp DAG world-manifest contract conforming to MJ's PascalCase `WorldManifest` v1 schema.
- `mj-app.json` `certification` block — declares `suiteNames`, `testMetadataDirs`, `worldSeedScript`, `worldManifestPath`, `regressionSuiteName`, and `uiRegressionEnabled` for zero-override `estate-certify` discovery. Keep `worldManifestPath: null` until a real `worldSeedScript` (or committed manifest) emits `world-manifest.<appSlug>.json`. Keep `regressionSuiteName: null` while `uiRegressionEnabled` is `false` (MJ's `discover.ts` ignores `uiRegressionEnabled` and `planner.ts` schedules `ui-regression` whenever `regressionSuiteName` is set); ship a matching `MJ: Test Suites` record before setting `uiRegressionEnabled: true` and populating `regressionSuiteName`. **Fail-loud starter behavior:** a freshly scaffolded app **fails** `estate-certify`'s integration step until `sample-app-security` is replaced with (or registered as) a real check bundle via `mj.config.cjs` `testing.checkModules` / `--checks-module` (or replaced with an upstream bundle such as `rls-isolation`).
- Removing the integration starter (`rm -rf metadata-optional/integration-test`) — also update `mj-app.json`: replace `certification.suiteNames` with your app's own suite name(s) (keeping `suiteNames` **non-empty**), and either update `certification.testMetadataDirs` to your app's metadata directory (with a matching `MJ: Test Suites` record) or drop the `testMetadataDirs` key entirely. Re-run `node ./.github/scripts/validate-world-manifest.mjs --require-certification` to confirm.

### Universal Append-Only Test IDs

Every integration, regression, and eval test uses a permanent, uppercase ID
matching `^(?:IT|REG|EVAL)-[A-Z0-9]+-\d{4,}$`:

- `IT-<APP>-NNNN` — Integration tests (Pillar 2: DB, resolvers, RLS/FLS, world seed)
- `REG-<APP>-NNNN` — UI regression tests (Pillar 4: Computer Use today; Playwright script lane planned)
- `EVAL-<APP>-NNNN` — Evaluation tests

**Never delete, rename, reuse an existing test ID, or commit `mj-sync`'s
`deleteRecord: { delete: true }` directive.** Per `CK_Test_Status`, legal
`MJ: Tests` `Status` values are only `"Pending"`, `"Active"`, and `"Disabled"`
(note: `"Deprecated"` is **not** a legal DB status and is rejected by
`check:test-ids`). Retire an obsolete
test by keeping its record and transitioning it to:

```json
{
  "Status": "Disabled",
  "Configuration": {
    "deprecatedReason": "Replaced by expanded multi-tenant RLS check.",
    "supersededBy": "IT-SAMPLE-0002"
  }
}
```

`Configuration.deprecatedReason` is required whenever `Status` is `"Disabled"`
(or when `Configuration.deprecated` is `true`); `Configuration.supersededBy` is
optional (when set, it must be a valid test ID).

### `noTeardown` World Data & `world-manifest.json` Contract

- Integration tests run against a **throwaway certification database** with
  `Configuration.noTeardown: true` so seeded records persist for downstream
  OpenApps and UI regression tests. Never set `noTeardown: true` against a
  shared or production database.
- Each layer consumes its upstream manifest (`world-manifest.core-mj.json` or a
  dependency app's manifest) and emits an additive
  `world-manifest.<appSlug>.json` matching
  [`world-manifest.template.json`](../../world-manifest.template.json):
  - `SchemaVersion`: literal `1`
  - `Layer`: `{ AppSlug, Version, GitSha, HasNewCommitsSincePriorEdge, DependsOn }` (`AppSlug` MUST match `mj-app.json`'s canonical lowercase `name` verbatim matching `/^[a-z0-9]+(?:-[a-z0-9]+)*$/` — do **not** strip a leading `mj-` prefix; `GitSha` MUST be a strict 40-character hexadecimal git commit SHA matching `/^[0-9a-fA-F]{40}$/`)
  - `Identities`: map of key → `{ UserId, Email, AppSlug, RoleNames?, TenantKey?, Description? }` (`UserId` must be a valid non-nil RFC-4122 UUID)
  - `Records`: map of logical key → `{ Entity, Id, AppSlug, KeyFields?, CreatedByTestId?, Scratch? }` (`Id` must be a valid non-nil RFC-4122 UUID). Reference records in regression tests via `{{world.records.<key>}}` (never hardcoded, and never `{{world.<appSlug>.records.<key>}}` — MJ's `ResolveWorldVariables` only accepts top-level namespaces `identities`, `records`, `layer`, `schemaVersion`, and `generatedAt`). Put the app slug inside the record key after `records.` (e.g. `Records["mj-sample-app.primary"]` → `{{world.records.mj-sample-app.primary}}`).
  - `SecurityExpectations`: array of `{ Identity, Entity, Field?, Operation, Expect }` (`Operation`: `read|create|update|delete|execute`, `Expect`: `allow|deny`)
  - `UiCoverageMap`: array of `{ AppName, DashboardOrResource?, RequiredTestIds }`
  - `GeneratedAt`: ISO-8601 timestamp string

### Enforcing With `check:test-ids` and `validate-world-manifest.mjs`

```sh
pnpm run check:test-ids                                          # format, uniqueness, legal status, retirement reason, deleteRecord
node ./.github/scripts/check-test-ids.mjs --base origin/next     # also block deleted/renamed IDs vs base
node ./.github/scripts/check-test-ids.mjs --allow-legacy         # opt-in for legacy T<N> / IT<N> IDs
node ./.github/scripts/validate-world-manifest.mjs --require-certification
node ./.github/scripts/validate-world-manifest.mjs --manifest world-manifest.<appSlug>.json --reject-zero-sha
```

`check:test-ids` scans `metadata-optional/integration-test/`,
`metadata-optional/regression-test/`, and `metadata/tests/` (skipping missing
directories cleanly) and runs automatically in `.github/workflows/build.yml`.

## MJ's deep-dive guides

- [`guides/ANGULAR_TESTING_GUIDE.md`](https://github.com/MemberJunction/MJ/blob/next/guides/ANGULAR_TESTING_GUIDE.md) — testing Angular components the way MJ does
- [`guides/INTEGRATION_TESTING_QUICKSTART.md`](https://github.com/MemberJunction/MJ/blob/next/guides/INTEGRATION_TESTING_QUICKSTART.md) — MJ's integration-test framework, including the config seam an app uses to register its own check bundles
