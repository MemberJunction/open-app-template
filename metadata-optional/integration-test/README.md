# integration-test — Release Fortress Starter

Optional `MJ: Tests` metadata starter for **seeded cross-stack integration tests**
(`IntegrationTestDriver`). It lives under `metadata-optional/` so it is **not**
pushed automatically by `mj sync push --dir=metadata` until you opt in.

## Current Driver Execution Status

> **Important:** `IntegrationTestDriver` executes **only** `Configuration.checks`
> (an ordered array of registered check bundle selectors). An empty or missing
> `checks` array would execute 0 checks and report `Passed`.
>
> This starter declares `"checks": [{ "type": "sample-app-security" }]` so that
> running it before you register your app's check bundle **fails loudly** with
> `Unknown integration check bundle 'sample-app-security'` instead of passing
> vacuously. To run it:
>
> 1. Implement and register your check bundle (e.g. `sample-app-security`) via
>    `mj.config.cjs` `testing.checkModules` (or the `--checks-module` CLI flag),
>    **or** replace the selector with a real upstream bundle such as
>    `rls-isolation` (which requires `@memberjunction/integration-test-suite` to
>    be loaded via `testing.checkModules`).
> 2. The descriptor fields `Configuration.noTeardown`,
>    `Configuration.worldManifestInput`, `Configuration.worldManifestOutput`,
>    and `Configuration.securityChecks.negativeChecks` are **forward-looking
>    Release Fortress contract metadata** — no driver in the current MJ checkout
>    reads or executes them yet.

## Core Release Fortress Rules

1. **`noTeardown: true` on throwaway certification DBs:**
   Integration tests run against an ephemeral certification database and leave
   their seeded records intact (`Configuration.noTeardown: true`) so downstream
   layers and Pillar 4 UI regression tests can inspect and interact with the
   persisted world state. Never enable `noTeardown: true` against a shared or
   production database.

2. **Consume upstream `world-manifest.core-mj.json`, emit additive `world-manifest.<appSlug>.json`:**
   - The canonical lowercase layer key `<appSlug>` MUST match `mj-app.json`'s
     `name` verbatim (matching `/^[a-z0-9]+(?:-[a-z0-9]+)*$/`; do **not** strip
     a leading `mj-` prefix). Keep `Layer.AppSlug`, the filename
     (`world-manifest.<appSlug>.json`), `mj-app.json`'s
     `certification.worldManifestPath` (when non-null), and the record key
     prefix (`Records["<appSlug>.<key>"]`, referenced via
     `{{world.records.<appSlug>.<key>}}`) identical.
   - `Layer.GitSha` MUST be a strict 40-character hexadecimal git commit SHA
     (`/^[0-9a-fA-F]{40}$/`).
   - Input: `Configuration.worldManifestInput` points to the upstream layer
     manifest (`world-manifest.core-mj.json`, or a dependency OpenApp's manifest).
   - Output: write your app's additive layer manifest (`world-manifest.<appSlug>.json`)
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
   existing test ID (and never commit `deleteRecord: { delete: true }`). Retire
   obsolete tests with `Status: "Disabled"` (per `CK_Test_Status`, which allows
   only `Pending`, `Active`, `Disabled`) and a non-empty
   `Configuration.deprecatedReason` (plus optional `Configuration.supersededBy`).
   Verify locally with:

   ```sh
   pnpm run check:test-ids
   ```

## Adopting This Starter

1. Sync explicitly via `mj sync push --dir=metadata-optional/integration-test`
   (the root `.mj-sync.json` sets `"directoryOrder": ["tests", "test-suites"]`,
   `tests/.mj-sync.json` declares `entity: "MJ: Tests"`, and
   `test-suites/.mj-sync.json` declares `entity: "MJ: Test Suites"` for
   `mj-sample-app-integration`). `mj-app.json` declares this directory in
   `certification.testMetadataDirs` so `estate-certify` discovers both the
   starter test and its suite. **Note:** a freshly scaffolded app **fails**
   `estate-certify`'s integration step until `sample-app-security` is replaced
   with (or registered as) a real check bundle. If you instead move the test
   definitions into `metadata/tests/`, you must also create an entity
   `metadata/tests/.mj-sync.json` with a matching `filePattern` (e.g. `"*.json"`,
   or `"**/.*.json"` if you rename files with a leading dot) and add `"tests"`
   to `directoryOrder` in `metadata/.mj-sync.json`.
2. Run `pnpm run init` (which re-mints each starter test's `primaryKey.ID` and
   updates the shipped integration-test ID prefix and `world.*` layer key to
   your app), then rename the starter test file under `tests/` (`*-0001.json`)
   and update `worldManifestOutput` / entity names to match your schema before
   your first commit.
3. Implement and register your `sample-app-security` check bundle (or switch to
   an upstream bundle like `rls-isolation` via `testing.checkModules`), and
   replace the sample `noGrant` / `rlsTenantB` descriptors with real targets from
   your app's permission model.

## Removing Unused Optional Starters

When initializing a new app from this template (`mj-app.json` `name` changes
from the shipped template id to your app id), `check:test-ids` exempts the
shipped template placeholder IDs so you can safely remove unused optional
starter directories right after `pnpm run init`:

```sh
rm -rf metadata-optional/integration-test
```

When removing `metadata-optional/integration-test`, also update `mj-app.json`:

1. Replace `certification.suiteNames` with your app's own `MJ: Test Suites`
   name(s) — keep `suiteNames` **non-empty** (an empty array fails
   `validate-world-manifest.mjs --require-certification`).
2. Update `certification.testMetadataDirs` to point at the directory containing
   your app's test suite metadata (for example `["metadata/tests"]`), **or**
   remove the `testMetadataDirs` key entirely if you do not keep suites in a
   custom directory. Leaving the deleted path in `testMetadataDirs` fails
   validation with `MISSING_TEST_METADATA_DIR`.
3. Verify with:

```sh
node ./.github/scripts/validate-world-manifest.mjs --require-certification
pnpm run check:test-ids
```

After that initial transition commit, all test IDs are strictly append-only —
retire obsolete tests with `Status: "Disabled"` and
`Configuration.deprecatedReason` instead of deleting them.
