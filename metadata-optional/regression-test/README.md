# regression-test — Release Fortress Starter

Optional `MJ: Tests` metadata starter for **Pillar 4 UI regression tests**. It
lives under `metadata-optional/` so it is **not** pushed automatically by
`mj sync push --dir=metadata` until you opt in.

## Dual-Lane Execution Model

Regression tests use a **dual-lane** execution model:

- **Script lane (`PlaywrightTestDriver`):** Fast, deterministic Playwright
  replay scripts that run on every qualifying UI/app change against the live app
  backed by the persisted integration-test world database.
- **Agent lane (`ComputerUse`):** Exploratory/fallback visual interaction lane
  used to author, repair, or validate flows when selectors evolve or layout
  regressions need multimodal inspection.

## World Template Variables (Zero Hardcoded IDs)

- **Never hardcode record UUIDs, emails, or tenant IDs** in regression tests.
- Reference seeded data from the persisted integration-test world DB using
  `{{world.*}}` template variables resolved from the additive
  `world-manifest.<app>.json` DAG:
  - Example: `{{world.sample.records.primary}}` resolves to `records.primary`
    in the `sample` layer's manifest (see
    [`../../world-manifest.template.json`](../../world-manifest.template.json)).
- Before running regression tests, ensure the upstream integration-test world
  pass has completed with `noTeardown: true` on the throwaway certification DB.

## Append-Only Test IDs

Follow `<TIER>-<APP>-<NUMBER>` (`REG-<APP>-NNNN`). Never delete or rename an
existing test ID; retire obsolete tests with `Status: "Deprecated"` and a
non-empty `Configuration.deprecatedReason` (plus optional `Configuration.supersededBy`).
Verify locally with:

```sh
pnpm run check:test-ids
```

## Adopting This Starter

1. Copy or enable `metadata-optional/regression-test/` (sync explicitly via
   `mj sync push --dir=metadata-optional/regression-test`, or move its test
   definitions into `metadata/tests/`).
2. Rename `REG-SAMPLE-0001` to your app's prefix (e.g. `REG-ACMECRM-0001`)
   before your first commit.
3. Update `worldManifestInput`, route paths, selectors, and `{{world.*}}`
   references to match your app's real entities and views.
