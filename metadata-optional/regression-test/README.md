# regression-test — Release Fortress Starter

Optional `MJ: Tests` metadata starter for **Pillar 4 UI regression tests**. It
lives under `metadata-optional/` so it is **not** pushed automatically by
`mj sync push --dir=metadata` until you opt in.

## Current Driver Execution Status

> **Important:** `TypeID: "Computer Use"` executes via `ComputerUseTestDriver`,
> which reads `InputDefinition.goal`, `InputDefinition.startUrl`,
> `ExpectedOutcomes.judgeValidationCriteria`, and `Configuration.oracles`.
>
> - **Not yet shipped in MJ:** A standalone `PlaywrightTestDriver` script lane
>   and automatic `world-manifest.<appSlug>.json` variable loading for
>   `{{world.*}}` placeholders are **planned** Release Fortress capabilities and
>   do not exist in the current MJ checkout.
> - **Fail-fast behavior:** Because `startUrl` and `goal` contain `{{baseUrl}}`
>   and `{{world.records.mj-sample-app.primary}}`, `ComputerUseTestDriver`'s unresolved
>   placeholder guard stops the run with an explicit error naming the missing
>   variables unless you supply them via test/suite variables or
>   `MJ_TEST_VAR_*` env vars.
> - **Placeholder route:** This template only ships the `Overview` resource
>   (`SampleAppOverviewResourceComponent`). The route
>   `/app/sample-app/records/{{world.records.mj-sample-app.primary}}` is a placeholder
>   to replace with your app's real route/entity view when adopting the starter.

## Planned Dual-Lane Execution Model

The target Release Fortress regression architecture uses a **dual-lane** model:

- **Agent lane (`ComputerUseTestDriver`, shipped today):** Exploratory and
  judge-validated browser interaction using `goal`, `startUrl`,
  `judgeValidationCriteria`, and oracles (`goal-completion`, `step-count`,
  `url-match`), plus replay scripts (`Configuration.ReplayScript`) when
  recorded.
- **Script lane (`PlaywrightTestDriver`, planned / not yet shipped):** Fast,
  deterministic standalone Playwright replay scripts intended to run on every
  qualifying UI/app change against the persisted integration-test world DB.

## World Template Variables (Zero Hardcoded IDs)

- **Never hardcode record UUIDs, emails, or tenant IDs** in regression tests.
- Reference seeded data from the persisted integration-test world DB using
  MJ's supported `{{world.*}}` top-level namespaces (`identities`, `records`,
  `layer`, `schemaVersion`, `generatedAt`). Never put `<appSlug>` before
  `records.` — include it inside the record key after `records.` instead
  (where `<appSlug>` matches `mj-app.json`'s canonical lowercase `name`
  verbatim — matching `/^[a-z0-9]+(?:-[a-z0-9]+)*$/`,
  without stripping a leading `mj-` prefix):
  - Example: `{{world.records.mj-sample-app.primary}}` resolves
    `Records["mj-sample-app.primary"].Id` in
    `world-manifest.mj-sample-app.json` (see
    [`../../world-manifest.template.json`](../../world-manifest.template.json)).
- Before enabling `certification.uiRegressionEnabled: true` in `mj-app.json`,
  ship a matching `MJ: Test Suites` record and set
  `certification.regressionSuiteName` to that suite name (while disabled,
  `regressionSuiteName` MUST be `null` because MJ's `planner.ts` plans a
  `ui-regression` step whenever `regressionSuiteName` is set).
- Until automatic manifest loading ships, pass values via TestingFramework
  variables (`--var`) or `MJ_TEST_VAR_*` env vars.

## Append-Only Test IDs

Follow `<TIER>-<APP>-<NUMBER>` (`REG-<APP>-NNNN`). Never delete or rename an
existing test ID (and never commit `deleteRecord: { delete: true }`). Retire
obsolete tests with `Status: "Disabled"` (per `CK_Test_Status`, which allows
only `Pending`, `Active`, `Disabled`) and a non-empty
`Configuration.deprecatedReason` (plus optional `Configuration.supersededBy`).
Verify locally with:

```sh
pnpm run check:test-ids
```

## Adopting This Starter

1. Sync explicitly via `mj sync push --dir=metadata-optional/regression-test`
   (the root `.mj-sync.json` sets `"directoryOrder": ["tests"]`, and
   `tests/.mj-sync.json` declares `entity: "MJ: Tests"`, `filePattern: "*.json"`,
   `pull.filter`, and `pull.lookupFields.TypeID`). If you instead move the test
   definitions into `metadata/tests/`, you must also create an entity
   `metadata/tests/.mj-sync.json` with a matching `filePattern` (e.g. `"*.json"`,
   or `"**/.*.json"` if you rename files with a leading dot) and add `"tests"`
   to `directoryOrder` in `metadata/.mj-sync.json`.
2. Run `pnpm run init` (which re-mints each starter test's `primaryKey.ID` and
   updates the shipped regression-test ID prefix and `world.*` layer key to
   your app), then rename the starter test file under `tests/` (`*-0001.json`)
   before your first commit.
3. Update `worldManifestInput`, `InputDefinition.startUrl`,
   `InputDefinition.goal`, `ExpectedOutcomes.judgeValidationCriteria`, and
   `{{world.*}}` references to match your app's real entities and views.

## Removing Unused Optional Starters

When initializing a new app from this template (`mj-app.json` `name` changes
from the shipped template id to your app id), `check:test-ids` exempts the
shipped template placeholder IDs so you can safely remove unused optional
starter directories right after `pnpm run init`:

```sh
rm -rf metadata-optional/regression-test
```

After that initial transition commit, all test IDs are strictly append-only —
retire obsolete tests with `Status: "Disabled"` and
`Configuration.deprecatedReason` instead of deleting them.
