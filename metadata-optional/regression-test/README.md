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
>   and automatic `world-manifest.<app>.json` variable loading for
>   `{{world.*}}` placeholders are **planned** Release Fortress capabilities and
>   do not exist in the current MJ checkout.
> - **Fail-fast behavior:** Because `startUrl` and `goal` contain `{{baseUrl}}`
>   and `{{world.sample.records.primary}}`, `ComputerUseTestDriver`'s unresolved
>   placeholder guard stops the run with an explicit error naming the missing
>   variables unless you supply them via test/suite variables or
>   `MJ_TEST_VAR_*` env vars.
> - **Placeholder route:** This template only ships the `Overview` resource
>   (`SampleAppOverviewResourceComponent`). The route
>   `/app/sample-app/records/{{world.sample.records.primary}}` is a placeholder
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
  `{{world.*}}` template variables corresponding to the additive
  `world-manifest.<app>.json` DAG:
  - Example: `{{world.sample.records.primary}}` corresponds to `records.primary`
    in the `sample` layer's manifest (see
    [`../../world-manifest.template.json`](../../world-manifest.template.json)).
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

1. Copy or enable `metadata-optional/regression-test/` (sync explicitly via
   `mj sync push --dir=metadata-optional/regression-test`, or move its test
   definitions into `metadata/tests/`).
2. Run `pnpm run init` (which re-mints each starter test's `primaryKey.ID` and
   updates `REG-SAMPLE-` to your app prefix), then rename
   `tests/REG-SAMPLE-0001.json` before your first commit.
3. Update `worldManifestInput`, `InputDefinition.startUrl`,
   `InputDefinition.goal`, `ExpectedOutcomes.judgeValidationCriteria`, and
   `{{world.*}}` references to match your app's real entities and views.
