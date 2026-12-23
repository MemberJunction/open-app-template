# integration-test — Release Fortress Starter

Optional `MJ: Tests` metadata starter for **seeded cross-stack integration tests**
(`IntegrationTestDriver`). It lives under `metadata-optional/` so it is **not**
pushed automatically by `mj sync push --dir=metadata` until you opt in.

## Core Release Fortress Rules

1. **`noTeardown: true` on throwaway certification DBs:**
   Integration tests run against an ephemeral certification database and leave
   their seeded records intact (`Configuration.noTeardown: true`) so downstream
   layers and Pillar 4 UI regression tests can inspect and interact with the
   persisted world state. Never enable `noTeardown: true` against a shared or
   production database.

2. **Consume upstream `world-manifest.core-mj.json`, emit additive `world-manifest.<app>.json`:**
   - Input: `Configuration.worldManifestInput` points to the upstream layer
     manifest (`world-manifest.core-mj.json`, or a dependency OpenApp's manifest).
   - Output: write your app's additive layer manifest (`world-manifest.<app>.json`)
     following [`../../world-manifest.template.json`](../../world-manifest.template.json)
     so dependent apps and regression tests resolve seeded identities and records
     dynamically instead of hardcoding UUIDs.

3. **RLS / FLS negative security checks:**
   Every integration test suite that introduces or modifies entities, permissions,
   or row-level security policies should include negative checks for:
   - **`noGrant`** — a principal with no role grant on the entity (expects `denied`).
   - **`rlsTenantB`** — a principal scoped to a separate tenant (expects `empty_or_denied`
     when attempting to read or mutate Tenant A records seeded in the manifest).

4. **Append-only test IDs:**
   Follow `<TIER>-<APP>-<NUMBER>` (`IT-<APP>-NNNN`). Never delete or rename an
   existing test ID; retire obsolete tests with `Status: "Deprecated"` and a
   non-empty `Configuration.deprecatedReason` (plus optional `Configuration.supersededBy`).
   Verify locally with:

   ```sh
   pnpm run check:test-ids
   ```

## Adopting This Starter

1. Copy or enable `metadata-optional/integration-test/` (sync explicitly via
   `mj sync push --dir=metadata-optional/integration-test`, or move its test
   definitions into `metadata/tests/` and register that folder in
   `metadata/.mj-sync.json`).
2. Rename `IT-SAMPLE-0001` to your app's prefix (e.g. `IT-ACMECRM-0001`) before
   your first commit, and update `worldManifestOutput` / entity names to match
   your schema.
3. Replace the sample `noGrant` / `rlsTenantB` descriptors with real targets from
   your app's permission model.
