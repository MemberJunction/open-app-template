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

- [`metadata-optional/integration-test/`](../../metadata-optional/integration-test/README.md) — `MJ: Tests` starter (`IntegrationTestDriver`, `IT-SAMPLE-0001`) with `noTeardown: true` and `noGrant` / `rlsTenantB` negative RLS/FLS checks.
- [`metadata-optional/regression-test/`](../../metadata-optional/regression-test/README.md) — `MJ: Tests` starter (`PlaywrightTestDriver` script lane + `ComputerUse` lane, `REG-SAMPLE-0001`) consuming `{{world.sample.records.primary}}` with zero hardcoded record IDs.
- [`world-manifest.template.json`](../../world-manifest.template.json) — additive OpenApp DAG world-manifest contract.

### Universal Append-Only Test IDs

Every integration, regression, and eval test uses a permanent, uppercase ID
matching `^(?:IT|REG|EVAL)-[A-Z0-9]+-\d{4,}$`:

- `IT-<APP>-NNNN` — Integration tests (Pillar 2: DB, resolvers, RLS/FLS, world seed)
- `REG-<APP>-NNNN` — UI regression tests (Pillar 4: Playwright script lane + Computer Use)
- `EVAL-<APP>-NNNN` — Evaluation tests

**Never delete, rename, or reuse an existing test ID.** Retire an obsolete test
by keeping its record and transitioning it to:

```json
{
  "Status": "Deprecated",
  "Configuration": {
    "deprecatedReason": "Replaced by expanded multi-tenant RLS check.",
    "supersededBy": "IT-SAMPLE-0002"
  }
}
```

`Configuration.deprecatedReason` is required whenever `Status` is
`"Deprecated"`; `Configuration.supersededBy` is optional (when set, it must be
a valid test ID).

### `noTeardown` World Data & `world-manifest.json` Contract

- Integration tests run against a **throwaway certification database** with
  `Configuration.noTeardown: true` so seeded records persist for downstream
  OpenApps and UI regression tests. Never set `noTeardown: true` against a
  shared or production database.
- Each layer consumes its upstream manifest (`world-manifest.core-mj.json` or a
  dependency app's manifest) and emits an additive
  `world-manifest.<appSlug>.json` matching
  [`world-manifest.template.json`](../../world-manifest.template.json):
  - `layer`: `{ appSlug, version, gitSha, hasNewCommitsSincePriorEdge, dependsOn }`
  - `identities`: principals used for standard and negative security checks (`admin`, `standardUser`, `noGrant`, `rlsTenantB`)
  - `records`: logical keys mapping to seeded UUIDs (referenced in regression tests via `{{world.<app>.records.<key>}}`, never hardcoded)
  - `securityExpectations`: expected denials / tenant isolation invariants
  - `uiCoverageMap`: Explorer routes / `DriverClass` entries mapped to `REG-*` IDs

### Enforcing With `check:test-ids`

```sh
pnpm run check:test-ids                                          # format, uniqueness, deprecation reason
node ./.github/scripts/check-test-ids.mjs --base origin/next     # also block deleted/renamed IDs vs base
node ./.github/scripts/check-test-ids.mjs --allow-legacy         # opt-in for legacy T<N> / IT<N> IDs
```

`check:test-ids` scans `metadata-optional/integration-test/`,
`metadata-optional/regression-test/`, and `metadata/tests/` (skipping missing
directories cleanly) and runs automatically in `.github/workflows/build.yml`.

## MJ's deep-dive guides

- [`guides/ANGULAR_TESTING_GUIDE.md`](https://github.com/MemberJunction/MJ/blob/next/guides/ANGULAR_TESTING_GUIDE.md) — testing Angular components the way MJ does
- [`guides/INTEGRATION_TESTING_QUICKSTART.md`](https://github.com/MemberJunction/MJ/blob/next/guides/INTEGRATION_TESTING_QUICKSTART.md) — MJ's integration-test framework, including the config seam an app uses to register its own check bundles
