import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALL_ZERO_GIT_SHA,
  APP_SLUG_RE,
  GIT_SHA_RE,
  NIL_UUID,
  UUID_RE,
  WORLD_MANIFEST_SCHEMA_VERSION,
  checkWorldManifestContract,
  validateCertificationBlock,
  validateWorldManifest,
  validateWorldTemplateRefs,
} from '../validate-world-manifest.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..', '..', '..');
const SCRIPT = join(HERE, '..', 'validate-world-manifest.mjs');

const VALID_SHA_LOWER = '0123456789abcdef0123456789abcdef01234567';
const VALID_SHA_UPPER = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01';

/**
 * Fixture conforming verbatim to MemberJunction's WorldManifest v1 contract
 * (`packages/TestingFramework/Engine/src/world-manifest/schema.ts`).
 */
function makeManifest(overrides = {}) {
  return {
    SchemaVersion: overrides.SchemaVersion ?? WORLD_MANIFEST_SCHEMA_VERSION,
    Layer: {
      AppSlug: 'mj-acme-crm',
      Version: '1.0.0',
      GitSha: VALID_SHA_LOWER,
      HasNewCommitsSincePriorEdge: true,
      DependsOn: ['core-mj'],
      ...(overrides.Layer ?? {}),
    },
    Identities: overrides.Identities ?? {
      admin: {
        UserId: '00000000-0000-4000-8000-000000000001',
        Email: 'admin@example.test',
        AppSlug: 'mj-acme-crm',
        RoleNames: ['Developer'],
      },
      rlsTenantB: {
        UserId: '00000000-0000-4000-8000-000000000004',
        Email: 'tenant-b@example.test',
        AppSlug: 'mj-acme-crm',
        RoleNames: ['TenantB'],
        TenantKey: 'tenant-b',
      },
    },
    Records: overrides.Records ?? {
      'mj-acme-crm.primary': {
        Entity: 'Acme CRM: Items',
        Id: '11111111-1111-4111-8111-111111111111',
        AppSlug: 'mj-acme-crm',
        CreatedByTestId: 'IT-MJACMECRM-0001',
      },
    },
    SecurityExpectations: overrides.SecurityExpectations ?? [
      {
        Identity: 'rlsTenantB',
        Entity: 'Acme CRM: Items',
        Operation: 'read',
        Expect: 'deny',
      },
    ],
    UiCoverageMap: overrides.UiCoverageMap ?? [
      {
        AppName: 'Acme CRM',
        DashboardOrResource: 'Overview',
        RequiredTestIds: ['REG-MJACMECRM-0001'],
      },
    ],
    GeneratedAt: overrides.GeneratedAt ?? '2026-01-01T00:00:00.000Z',
  };
}

function makeAppManifest(overrides = {}) {
  return {
    name: 'mj-acme-crm',
    certification: {
      suiteNames: ['mj-acme-crm-integration'],
      testMetadataDirs: ['metadata-optional/integration-test'],
      worldSeedScript: null,
      worldManifestPath: null,
      regressionSuiteName: null,
      uiRegressionEnabled: false,
      ...(overrides.certification ?? {}),
    },
    ...(overrides.name !== undefined ? { name: overrides.name } : {}),
  };
}

function writeSuiteFixture(dir, suiteName = 'mj-acme-crm-integration') {
  const suitesDir = join(dir, 'metadata-optional/integration-test/test-suites');
  mkdirSync(suitesDir, { recursive: true });
  writeFileSync(
    join(suitesDir, '.mj-sync.json'),
    JSON.stringify({ entity: 'MJ: Test Suites', filePattern: '*.json' }, null, 2) + '\n',
  );
  writeFileSync(
    join(suitesDir, `${suiteName}.json`),
    JSON.stringify([
      {
        primaryKey: { ID: 'F23508AA-38F0-4CE7-A98A-9616C74EEB40' },
        fields: { Name: suiteName, Status: 'Active' },
      },
    ], null, 2) + '\n',
  );
}

test('repository mj-app.json certification block, shipped suite, template manifest, and world refs pass validation', () => {
  const res = spawnSync(process.execPath, [SCRIPT, '--root', REPO_ROOT, '--require-certification'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stdout + res.stderr);
});

test('template repository mj-app.json and world-manifest.template.json carry expected starter defaults', (t) => {
  const manifestPath = join(REPO_ROOT, 'mj-app.json');
  if (!existsSync(manifestPath)) {
    t.skip('mj-app.json not found; skipping template-only starter assertion test');
    return;
  }
  const appManifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (appManifest.name !== 'mj-sample-app') {
    t.skip(`repo already initialized as "${appManifest.name}" (expected "mj-sample-app")`);
    return;
  }

  const worldManifest = JSON.parse(readFileSync(join(REPO_ROOT, 'world-manifest.template.json'), 'utf8'));
  assert.ok(APP_SLUG_RE.test(appManifest.name));
  assert.equal(worldManifest.SchemaVersion, 1);
  assert.equal(worldManifest.Layer.AppSlug, appManifest.name);
  assert.ok(GIT_SHA_RE.test(worldManifest.Layer.GitSha));
  assert.equal(appManifest.certification.worldManifestPath, null);
  assert.equal(appManifest.certification.regressionSuiteName, null);
  assert.equal(appManifest.certification.uiRegressionEnabled, false);
  assert.deepEqual(appManifest.certification.testMetadataDirs, ['metadata-optional/integration-test']);
  assert.deepEqual(appManifest.certification.suiteNames, [`${appManifest.name}-integration`]);
  assert.ok('worldSeedScript' in appManifest.certification);
  assert.ok(Object.prototype.hasOwnProperty.call(worldManifest.Records, `${appManifest.name}.primary`));
  assert.ok(UUID_RE.test(worldManifest.Records[`${appManifest.name}.primary`].Id));
  assert.notEqual(worldManifest.Records[`${appManifest.name}.primary`].Id, NIL_UUID);
  assert.match(worldManifest.$comment, /replace/i);
});

test('validateWorldManifest accepts MJ WorldManifest v1 fixture with lowercase/uppercase 40-hex GitSha', () => {
  assert.equal(
    validateWorldManifest(makeManifest({ Layer: { GitSha: VALID_SHA_LOWER } }), { expectedAppSlug: 'mj-acme-crm' }).passed,
    true,
  );
  assert.equal(
    validateWorldManifest(makeManifest({ Layer: { GitSha: VALID_SHA_UPPER } }), { expectedAppSlug: 'mj-acme-crm' }).passed,
    true,
  );
});

test('validateWorldManifest rejects legacy camelCase schema (non-MJ WorldManifest shape)', () => {
  const legacy = {
    layer: {
      appSlug: 'mj-acme-crm',
      version: '1.0.0',
      gitSha: VALID_SHA_LOWER,
      hasNewCommitsSincePriorEdge: true,
      dependsOn: ['core-mj'],
    },
    identities: {},
    records: {},
    securityExpectations: {},
    uiCoverageMap: {},
  };
  const result = validateWorldManifest(legacy, { expectedAppSlug: 'mj-acme-crm' });
  assert.equal(result.passed, false);
  const codes = new Set(result.errors.map((e) => e.code));
  assert.ok(codes.has('INVALID_SCHEMA_VERSION'));
  assert.ok(codes.has('MISSING_LAYER'));
  assert.ok(codes.has('INVALID_IDENTITIES'));
  assert.ok(codes.has('INVALID_RECORDS'));
  assert.ok(codes.has('INVALID_SECURITY_EXPECTATIONS'));
  assert.ok(codes.has('INVALID_UI_COVERAGE_MAP'));
  assert.ok(codes.has('INVALID_GENERATED_AT'));
});

test('validateWorldManifest rejects non-40-hex and placeholder GitSha strings', () => {
  const badShas = [
    '',
    'HEAD',
    'abc123',
    '<GIT_SHA>',
    '0123456789abcdef0123456789abcdef0123456',
    '0123456789abcdef0123456789abcdef012345678',
    'gggggggggggggggggggggggggggggggggggggggg',
    `${VALID_SHA_LOWER} `,
    null,
  ];
  for (const GitSha of badShas) {
    const result = validateWorldManifest(makeManifest({ Layer: { GitSha } }));
    assert.equal(result.passed, false, `expected GitSha ${JSON.stringify(GitSha)} to fail`);
    assert.ok(result.errors.some((e) => e.code === 'INVALID_GIT_SHA'));
  }

  const zeroStrict = validateWorldManifest(makeManifest({ Layer: { GitSha: ALL_ZERO_GIT_SHA } }), {
    rejectAllZeroSha: true,
  });
  assert.equal(zeroStrict.passed, false);
  assert.ok(zeroStrict.errors.some((e) => e.code === 'PLACEHOLDER_GIT_SHA'));
});

test('validateWorldManifest rejects non-canonical AppSlug and mismatch against mj-app.json name', () => {
  const badSlugs = ['', 'MJ-Acme-CRM', 'mj_acme_crm', 'mj/acme-crm', '-mj-acme', 'mj-acme-', 'mj acme'];
  for (const AppSlug of badSlugs) {
    const result = validateWorldManifest(makeManifest({ Layer: { AppSlug } }));
    assert.equal(result.passed, false, `expected AppSlug ${JSON.stringify(AppSlug)} to fail`);
    assert.ok(result.errors.some((e) => e.code === 'INVALID_APP_SLUG'));
  }

  const mismatch = validateWorldManifest(makeManifest({ Layer: { AppSlug: 'acme-crm' } }), {
    expectedAppSlug: 'mj-acme-crm',
  });
  assert.equal(mismatch.passed, false);
  assert.ok(mismatch.errors.some((e) => e.code === 'APP_SLUG_MISMATCH'));
});

test('validateWorldManifest rejects non-UUID, non-RFC-4122, and nil UUIDs on UserId and Records.Id (F-7)', () => {
  const badUuids = [
    '',
    'not-a-uuid',
    '<UUID-written-by-IT-SAMPLE-0001>',
    NIL_UUID,
    '00000000-0000-0000-8000-000000000001', // version nibble 0 (not RFC-4122 1-5)
    '00000000-0000-4000-0000-000000000001', // variant nibble 0 (not RFC-4122 8/9/a/b)
    '11111111-1111-4111-8111-111111111111 ', // trailing whitespace
    null,
  ];
  for (const badId of badUuids) {
    const badIdentity = validateWorldManifest(
      makeManifest({
        Identities: {
          admin: {
            UserId: badId,
            Email: 'admin@example.test',
            AppSlug: 'mj-acme-crm',
          },
        },
      }),
    );
    assert.equal(badIdentity.passed, false, `expected Identity UserId ${JSON.stringify(badId)} to fail`);
    assert.ok(
      badIdentity.errors.some((e) => e.code === 'INVALID_IDENTITY_USER_ID'),
      `expected INVALID_IDENTITY_USER_ID for ${JSON.stringify(badId)}`,
    );

    const badRecord = validateWorldManifest(
      makeManifest({
        Records: {
          'mj-acme-crm.primary': {
            Entity: 'Acme CRM: Items',
            Id: badId,
            AppSlug: 'mj-acme-crm',
          },
        },
      }),
    );
    assert.equal(badRecord.passed, false, `expected Record Id ${JSON.stringify(badId)} to fail`);
    assert.ok(
      badRecord.errors.some((e) => e.code === 'INVALID_RECORD_ID'),
      `expected INVALID_RECORD_ID for ${JSON.stringify(badId)}`,
    );
  }
});

test('validateWorldManifest allows non-UUID non-empty Ids on Scratch records while rejecting empty/non-boolean Scratch (F-7)', () => {
  for (const scratchId of ['scratch-record-1', NIL_UUID, 'not-a-uuid']) {
    const res = validateWorldManifest(
      makeManifest({
        Records: {
          'mj-acme-crm.scratch': {
            Entity: 'Acme CRM: Items',
            Id: scratchId,
            AppSlug: 'mj-acme-crm',
            Scratch: true,
          },
        },
      }),
    );
    assert.equal(res.passed, true, `expected Scratch Id ${JSON.stringify(scratchId)} to pass`);
  }

  for (const emptyId of ['', '   ', null]) {
    const res = validateWorldManifest(
      makeManifest({
        Records: {
          'mj-acme-crm.scratch': {
            Entity: 'Acme CRM: Items',
            Id: emptyId,
            AppSlug: 'mj-acme-crm',
            Scratch: true,
          },
        },
      }),
    );
    assert.equal(res.passed, false, `expected Scratch Id ${JSON.stringify(emptyId)} to fail`);
    assert.ok(res.errors.some((e) => e.code === 'INVALID_RECORD_ID'));
  }

  const nonScratch = validateWorldManifest(
    makeManifest({
      Records: {
        'mj-acme-crm.primary': {
          Entity: 'Acme CRM: Items',
          Id: 'scratch-record-1',
          AppSlug: 'mj-acme-crm',
          Scratch: false,
        },
      },
    }),
  );
  assert.equal(nonScratch.passed, false);
  assert.ok(nonScratch.errors.some((e) => e.code === 'INVALID_RECORD_ID'));

  const badScratchFlag = validateWorldManifest(
    makeManifest({
      Records: {
        'mj-acme-crm.scratch': {
          Entity: 'Acme CRM: Items',
          Id: 'scratch-record-1',
          AppSlug: 'mj-acme-crm',
          Scratch: 'true',
        },
      },
    }),
  );
  assert.equal(badScratchFlag.passed, false);
  assert.ok(badScratchFlag.errors.some((e) => e.code === 'INVALID_RECORD_SCRATCH'));
  assert.ok(badScratchFlag.errors.some((e) => e.code === 'INVALID_RECORD_ID'));
});

test('validateWorldTemplateRefs accepts MJ namespaces, walks sub-fields case-insensitively, and rejects invalid refs (F-9)', () => {
  const manifest = makeManifest({
    Records: {
      'mj-acme-crm.primary': {
        Entity: 'Acme CRM: Items',
        Id: '11111111-1111-4111-8111-111111111111',
        AppSlug: 'mj-acme-crm',
        KeyFields: { TenantCode: 'tenant-a' },
      },
      'mj-sample-app.primary': {
        Entity: 'Sample App: Items',
        Id: '00000000-0000-4000-8000-000000000101',
        AppSlug: 'mj-sample-app',
      },
    },
  });
  const valid = [
    '{{world.records.mj-acme-crm.primary}}',
    '{{world.records.mj-acme-crm.primary.Entity}}',
    '{{world.records.mj-acme-crm.primary.entity}}',
    '{{world.records.mj-acme-crm.primary.KeyFields.tenantcode}}',
    '{{world.identities.admin}}',
    '{{world.identities.admin.Email}}',
    '{{world.identities.admin.email}}',
    '{{world.layer.AppSlug}}',
    '{{world.schemaVersion}}',
    '{{world.generatedAt}}',
  ];
  for (const ref of valid) {
    assert.deepEqual(validateWorldTemplateRefs(ref, manifest, 'test.json'), [], `expected ${ref} to be valid`);
  }

  const badNamespace = validateWorldTemplateRefs('{{world.mj-acme-crm.records.primary}}', manifest, 'test.json');
  assert.ok(badNamespace.some((e) => e.code === 'INVALID_WORLD_NAMESPACE'));

  const missingRecord = validateWorldTemplateRefs('{{world.records.mj-acme-crm.missing}}', manifest, 'test.json');
  assert.ok(missingRecord.some((e) => e.code === 'UNKNOWN_WORLD_RECORD_KEY'));

  const missingSubField = validateWorldTemplateRefs(
    '{{world.records.mj-sample-app.primary.NoSuchField}}',
    manifest,
    'test.json',
  );
  assert.ok(missingSubField.some((e) => e.code === 'UNKNOWN_WORLD_RECORD_KEY'));

  const nestedNonObject = validateWorldTemplateRefs(
    '{{world.records.mj-sample-app.primary.Entity.Sub}}',
    manifest,
    'test.json',
  );
  assert.ok(nestedNonObject.some((e) => e.code === 'UNKNOWN_WORLD_RECORD_KEY'));

  const missingIdentity = validateWorldTemplateRefs('{{world.identities.nobody}}', manifest, 'test.json');
  assert.ok(missingIdentity.some((e) => e.code === 'UNKNOWN_WORLD_IDENTITY_KEY'));

  const missingIdentityField = validateWorldTemplateRefs(
    '{{world.identities.admin.NoSuchField}}',
    manifest,
    'test.json',
  );
  assert.ok(missingIdentityField.some((e) => e.code === 'UNKNOWN_WORLD_IDENTITY_KEY'));
});

test('validateCertificationBlock enforces F-1 null/matching manifest path and F-3 uiRegressionEnabled coupling', () => {
  assert.equal(validateCertificationBlock(makeAppManifest(), { requireBlock: true }).passed, true);
  assert.equal(
    validateCertificationBlock(
      makeAppManifest({
        certification: { uiRegressionEnabled: true, regressionSuiteName: 'mj-acme-crm-regression' },
      }),
      { requireBlock: true },
    ).passed,
    true,
  );
  assert.equal(
    validateCertificationBlock(
      makeAppManifest({ certification: { worldManifestPath: 'world-manifest.mj-acme-crm.json' } }),
      { requireBlock: true },
    ).passed,
    true,
  );

  const missing = validateCertificationBlock({ name: 'mj-acme-crm' }, { requireBlock: true });
  assert.equal(missing.passed, false);
  assert.ok(missing.errors.some((e) => e.code === 'MISSING_CERTIFICATION_BLOCK'));

  const badPath = validateCertificationBlock(
    makeAppManifest({ certification: { worldManifestPath: 'world-manifest.acme-crm.json' } }),
    { requireBlock: true },
  );
  assert.equal(badPath.passed, false);
  assert.ok(badPath.errors.some((e) => e.code === 'WORLD_MANIFEST_PATH_MISMATCH'));

  const nonNullWhenDisabled = validateCertificationBlock(
    makeAppManifest({ certification: { uiRegressionEnabled: false, regressionSuiteName: 'mj-acme-crm-regression' } }),
    { requireBlock: true },
  );
  assert.equal(nonNullWhenDisabled.passed, false);
  assert.ok(nonNullWhenDisabled.errors.some((e) => e.code === 'REGRESSION_SUITE_MUST_BE_NULL_WHEN_DISABLED'));

  const nullWhenEnabled = validateCertificationBlock(
    makeAppManifest({ certification: { uiRegressionEnabled: true, regressionSuiteName: null } }),
    { requireBlock: true },
  );
  assert.equal(nullWhenEnabled.passed, false);
  assert.ok(nullWhenEnabled.errors.some((e) => e.code === 'INVALID_REGRESSION_SUITE_NAME'));

  const badUiFlag = validateCertificationBlock(
    makeAppManifest({ certification: { uiRegressionEnabled: 'yes' } }),
    { requireBlock: true },
  );
  assert.equal(badUiFlag.passed, false);
  assert.ok(badUiFlag.errors.some((e) => e.code === 'INVALID_UI_REGRESSION_ENABLED'));

  const badSuites = validateCertificationBlock(
    makeAppManifest({ certification: { suiteNames: [] } }),
    { requireBlock: true },
  );
  assert.equal(badSuites.passed, false);
  assert.ok(badSuites.errors.some((e) => e.code === 'INVALID_SUITE_NAMES'));
});

test('checkWorldManifestContract enforces non-null worldManifestPath source (F-1) and shipped suites (F-2)', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'world-manifest-src-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeSuiteFixture(dir, 'mj-acme-crm-integration');
  writeFileSync(
    join(dir, 'world-manifest.template.json'),
    JSON.stringify(makeManifest(), null, 2) + '\n',
  );

  // Non-null worldManifestPath with no file and no seed script must fail.
  writeFileSync(
    join(dir, 'mj-app.json'),
    JSON.stringify(
      makeAppManifest({
        certification: { worldManifestPath: 'world-manifest.mj-acme-crm.json', worldSeedScript: null },
      }),
      null,
      2,
    ) + '\n',
  );
  const missingSrc = checkWorldManifestContract({ rootDir: dir, requireCertification: true });
  assert.equal(missingSrc.passed, false);
  assert.ok(missingSrc.errors.some((e) => e.code === 'MISSING_WORLD_MANIFEST_SOURCE'));

  // Declaring a worldSeedScript satisfies F-1.
  writeFileSync(
    join(dir, 'mj-app.json'),
    JSON.stringify(
      makeAppManifest({
        certification: {
          worldManifestPath: 'world-manifest.mj-acme-crm.json',
          worldSeedScript: 'scripts/seed-world.mjs',
        },
      }),
      null,
      2,
    ) + '\n',
  );
  assert.equal(checkWorldManifestContract({ rootDir: dir, requireCertification: true }).passed, true);

  // Shipping the declared manifest file on disk also satisfies F-1 without a seed script.
  writeFileSync(
    join(dir, 'world-manifest.mj-acme-crm.json'),
    JSON.stringify(makeManifest(), null, 2) + '\n',
  );
  writeFileSync(
    join(dir, 'mj-app.json'),
    JSON.stringify(
      makeAppManifest({
        certification: { worldManifestPath: 'world-manifest.mj-acme-crm.json', worldSeedScript: null },
      }),
      null,
      2,
    ) + '\n',
  );
  assert.equal(checkWorldManifestContract({ rootDir: dir, requireCertification: true }).passed, true);

  // Declaring a suite name without a matching MJ: Test Suites record must fail F-2.
  writeFileSync(
    join(dir, 'mj-app.json'),
    JSON.stringify(
      makeAppManifest({ certification: { suiteNames: ['does-not-exist-suite'] } }),
      null,
      2,
    ) + '\n',
  );
  const missingSuite = checkWorldManifestContract({ rootDir: dir, requireCertification: true });
  assert.equal(missingSuite.passed, false);
  assert.ok(missingSuite.errors.some((e) => e.code === 'MISSING_DECLARED_SUITE'));
});

test('CLI fails closed with --reject-zero-sha on all-zero GitSha in temp dir', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'world-manifest-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeSuiteFixture(dir, 'mj-acme-crm-integration');
  writeFileSync(join(dir, 'mj-app.json'), JSON.stringify(makeAppManifest(), null, 2) + '\n');
  writeFileSync(
    join(dir, 'world-manifest.template.json'),
    JSON.stringify(makeManifest({ Layer: { GitSha: ALL_ZERO_GIT_SHA } }), null, 2) + '\n',
  );

  const permissive = checkWorldManifestContract({ rootDir: dir, requireCertification: true });
  assert.equal(permissive.passed, true);

  const strict = spawnSync(
    process.execPath,
    [SCRIPT, '--root', dir, '--reject-zero-sha', '--require-certification'],
    { cwd: dir, encoding: 'utf8' },
  );
  assert.equal(strict.status, 1);
  assert.match(strict.stderr, /PLACEHOLDER_GIT_SHA/);
});

test('init-template.mjs + documented integration starter removal passes validate-world-manifest.mjs --require-certification (F-6, F-8)', (t) => {
  const manifestPath = join(REPO_ROOT, 'mj-app.json');
  if (!existsSync(manifestPath)) {
    t.skip('mj-app.json not found; skipping template-only starter removal test');
    return;
  }
  const repoManifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (repoManifest.name !== 'mj-sample-app') {
    t.skip(`repo already initialized as "${repoManifest.name}" (expected "mj-sample-app")`);
    return;
  }

  const cloneDir = mkdtempSync(join(tmpdir(), 'starter-removal-'));
  t.after(() => rmSync(cloneDir, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: cloneDir });
  execFileSync('git', ['config', 'user.email', 'test@test.com'], { cwd: cloneDir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: cloneDir });

  const trackedFiles = execFileSync('git', ['ls-files', '-z'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  })
    .split('\0')
    .filter(Boolean);
  for (const relPath of trackedFiles) {
    mkdirSync(dirname(join(cloneDir, relPath)), { recursive: true });
    cpSync(join(REPO_ROOT, relPath), join(cloneDir, relPath));
  }
  execFileSync('git', ['add', '-A'], { cwd: cloneDir });
  execFileSync('git', ['commit', '-q', '-m', 'template snapshot'], { cwd: cloneDir });

  const initRes = spawnSync(
    process.execPath,
    [
      'scripts/init-template.mjs',
      '--name', 'mj-acme-crm',
      '--display', 'Acme CRM',
      '--description', 'Acme CRM application for MemberJunction',
      '--first-party',
      '--scope', '@acme/crm',
      '--schema', '__mj_AcmeCrm',
      '--prefix', 'Acme CRM',
      '--repo', 'https://github.com/acme/mj-acme-crm',
      '--publisher', 'Acme Corp',
      '--email', 'dev@acme.com',
      '--id-min', '10000001',
      '--id-max', '10099999',
      '--yes',
    ],
    { cwd: cloneDir, encoding: 'utf8' },
  );
  assert.equal(initRes.status, 0, initRes.stdout + initRes.stderr);

  // Verify init output, starter README, and 09-testing.md document both F-6 and F-8.
  assert.match(initRes.stdout, /certification\.suiteNames/);
  assert.match(initRes.stdout, /certification\.testMetadataDirs/);
  assert.match(initRes.stdout, /estate-certify/);
  const itReadme = readFileSync(join(cloneDir, 'metadata-optional/integration-test/README.md'), 'utf8');
  assert.match(itReadme, /certification\.suiteNames/);
  assert.match(itReadme, /certification\.testMetadataDirs/);
  assert.match(itReadme, /fails[\s*`]+estate-certify/i);
  const testingDoc = readFileSync(join(cloneDir, 'docs/claude/09-testing.md'), 'utf8');
  assert.match(testingDoc, /certification\.suiteNames/);
  assert.match(testingDoc, /certification\.testMetadataDirs/);
  assert.match(testingDoc, /estate-certify/);

  // Remove the optional integration starter directory.
  rmSync(join(cloneDir, 'metadata-optional/integration-test'), { recursive: true, force: true });

  // Before updating mj-app.json, validation must fail loudly.
  const stale = spawnSync(
    process.execPath,
    [SCRIPT, '--root', cloneDir, '--require-certification'],
    { cwd: cloneDir, encoding: 'utf8' },
  );
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /MISSING_TEST_METADATA_DIR/);

  // Empty suiteNames must fail validation.
  const appPath = join(cloneDir, 'mj-app.json');
  const appManifest = JSON.parse(readFileSync(appPath, 'utf8'));
  appManifest.certification.suiteNames = [];
  delete appManifest.certification.testMetadataDirs;
  writeFileSync(appPath, JSON.stringify(appManifest, null, 2) + '\n');
  const emptySuites = spawnSync(
    process.execPath,
    [SCRIPT, '--root', cloneDir, '--require-certification'],
    { cwd: cloneDir, encoding: 'utf8' },
  );
  assert.equal(emptySuites.status, 1);
  assert.match(emptySuites.stderr, /INVALID_SUITE_NAMES/);

  // Option A: replace suiteNames with app's own suite and drop testMetadataDirs.
  appManifest.certification.suiteNames = ['mj-acme-crm-own-integration'];
  delete appManifest.certification.testMetadataDirs;
  writeFileSync(appPath, JSON.stringify(appManifest, null, 2) + '\n');
  const droppedDirs = spawnSync(
    process.execPath,
    [SCRIPT, '--root', cloneDir, '--require-certification'],
    { cwd: cloneDir, encoding: 'utf8' },
  );
  assert.equal(droppedDirs.status, 0, droppedDirs.stdout + droppedDirs.stderr);

  // Option B: replace suiteNames and update testMetadataDirs to a real directory with a matching suite.
  const customSuitesDir = join(cloneDir, 'metadata/tests/test-suites');
  mkdirSync(customSuitesDir, { recursive: true });
  writeFileSync(
    join(customSuitesDir, '.mj-sync.json'),
    JSON.stringify({ entity: 'MJ: Test Suites', filePattern: '*.json' }, null, 2) + '\n',
  );
  writeFileSync(
    join(customSuitesDir, 'mj-acme-crm-own-integration.json'),
    JSON.stringify([
      {
        primaryKey: { ID: '11111111-1111-4111-8111-111111111111' },
        fields: { Name: 'mj-acme-crm-own-integration', Status: 'Active' },
      },
    ], null, 2) + '\n',
  );
  appManifest.certification.testMetadataDirs = ['metadata/tests'];
  writeFileSync(appPath, JSON.stringify(appManifest, null, 2) + '\n');
  const updatedDirs = spawnSync(
    process.execPath,
    [SCRIPT, '--root', cloneDir, '--require-certification'],
    { cwd: cloneDir, encoding: 'utf8' },
  );
  assert.equal(updatedDirs.status, 0, updatedDirs.stdout + updatedDirs.stderr);
});
