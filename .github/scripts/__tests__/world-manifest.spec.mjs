import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALL_ZERO_GIT_SHA,
  APP_SLUG_RE,
  GIT_SHA_RE,
  checkWorldManifestContract,
  validateCertificationBlock,
  validateWorldManifest,
} from '../validate-world-manifest.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..', '..', '..');
const SCRIPT = join(HERE, '..', 'validate-world-manifest.mjs');

const VALID_SHA_LOWER = '0123456789abcdef0123456789abcdef01234567';
const VALID_SHA_UPPER = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01';

function makeManifest(overrides = {}) {
  return {
    layer: {
      appSlug: 'mj-acme-crm',
      version: '1.0.0',
      gitSha: VALID_SHA_LOWER,
      hasNewCommitsSincePriorEdge: true,
      dependsOn: ['core-mj'],
      ...(overrides.layer ?? {}),
    },
    securityExpectations: overrides.securityExpectations ?? {
      rlsTenantB: {
        cannotAccessRecords: ['{{world.mj-acme-crm.records.primary}}'],
      },
    },
  };
}

function makeAppManifest(overrides = {}) {
  return {
    name: 'mj-acme-crm',
    certification: {
      suiteNames: ['mj-acme-crm-integration'],
      worldSeedScript: null,
      worldManifestPath: 'world-manifest.mj-acme-crm.json',
      regressionSuiteName: 'mj-acme-crm-regression',
      uiRegressionEnabled: false,
      ...(overrides.certification ?? {}),
    },
    ...(overrides.name !== undefined ? { name: overrides.name } : {}),
  };
}

test('repository mj-app.json certification block and world-manifest.template.json pass contract validation', () => {
  const res = spawnSync(process.execPath, [SCRIPT, '--root', REPO_ROOT, '--require-certification'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stdout + res.stderr);

  const appManifest = JSON.parse(readFileSync(join(REPO_ROOT, 'mj-app.json'), 'utf8'));
  const worldManifest = JSON.parse(readFileSync(join(REPO_ROOT, 'world-manifest.template.json'), 'utf8'));
  assert.ok(APP_SLUG_RE.test(appManifest.name));
  assert.equal(worldManifest.layer.appSlug, appManifest.name);
  assert.ok(GIT_SHA_RE.test(worldManifest.layer.gitSha));
  assert.equal(appManifest.certification.worldManifestPath, `world-manifest.${appManifest.name}.json`);
  assert.ok(Array.isArray(appManifest.certification.suiteNames) && appManifest.certification.suiteNames.length > 0);
  assert.ok('worldSeedScript' in appManifest.certification);
  assert.equal(typeof appManifest.certification.regressionSuiteName, 'string');
  assert.equal(typeof appManifest.certification.uiRegressionEnabled, 'boolean');
});

test('validateWorldManifest accepts valid 40-hex lowercase and uppercase gitSha values', () => {
  assert.equal(
    validateWorldManifest(makeManifest({ layer: { gitSha: VALID_SHA_LOWER } }), { expectedAppSlug: 'mj-acme-crm' }).passed,
    true,
  );
  assert.equal(
    validateWorldManifest(makeManifest({ layer: { gitSha: VALID_SHA_UPPER } }), { expectedAppSlug: 'mj-acme-crm' }).passed,
    true,
  );
});

test('validateWorldManifest rejects non-40-hex and placeholder gitSha strings', () => {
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
  for (const gitSha of badShas) {
    const result = validateWorldManifest(makeManifest({ layer: { gitSha } }));
    assert.equal(result.passed, false, `expected gitSha ${JSON.stringify(gitSha)} to fail`);
    assert.ok(result.errors.some((e) => e.code === 'INVALID_GIT_SHA'));
  }

  const zeroStrict = validateWorldManifest(makeManifest({ layer: { gitSha: ALL_ZERO_GIT_SHA } }), {
    rejectAllZeroSha: true,
  });
  assert.equal(zeroStrict.passed, false);
  assert.ok(zeroStrict.errors.some((e) => e.code === 'PLACEHOLDER_GIT_SHA'));
});

test('validateWorldManifest rejects non-canonical appSlug and mismatch against mj-app.json name', () => {
  const badSlugs = ['', 'MJ-Acme-CRM', 'mj_acme_crm', 'mj/acme-crm', '-mj-acme', 'mj-acme-', 'mj acme'];
  for (const appSlug of badSlugs) {
    const result = validateWorldManifest(makeManifest({ layer: { appSlug } }));
    assert.equal(result.passed, false, `expected appSlug ${JSON.stringify(appSlug)} to fail`);
    assert.ok(result.errors.some((e) => e.code === 'INVALID_APP_SLUG'));
  }

  const mismatch = validateWorldManifest(
    makeManifest({
      layer: { appSlug: 'acme-crm' },
      securityExpectations: { rlsTenantB: { cannotAccessRecords: ['{{world.acme-crm.records.primary}}'] } },
    }),
    { expectedAppSlug: 'mj-acme-crm' },
  );
  assert.equal(mismatch.passed, false);
  assert.ok(mismatch.errors.some((e) => e.code === 'APP_SLUG_MISMATCH'));

  const nsMismatch = validateWorldManifest(
    makeManifest({
      layer: { appSlug: 'mj-acme-crm' },
      securityExpectations: { rlsTenantB: { cannotAccessRecords: ['{{world.acme-crm.records.primary}}'] } },
    }),
    { expectedAppSlug: 'mj-acme-crm' },
  );
  assert.equal(nsMismatch.passed, false);
  assert.ok(nsMismatch.errors.some((e) => e.code === 'WORLD_NAMESPACE_MISMATCH'));
});

test('validateCertificationBlock enforces required fields and worldManifestPath matching mj-app.json name', () => {
  assert.equal(validateCertificationBlock(makeAppManifest(), { requireBlock: true }).passed, true);

  const missing = validateCertificationBlock({ name: 'mj-acme-crm' }, { requireBlock: true });
  assert.equal(missing.passed, false);
  assert.ok(missing.errors.some((e) => e.code === 'MISSING_CERTIFICATION_BLOCK'));

  const badPath = validateCertificationBlock(
    makeAppManifest({ certification: { worldManifestPath: 'world-manifest.acme-crm.json' } }),
    { requireBlock: true },
  );
  assert.equal(badPath.passed, false);
  assert.ok(badPath.errors.some((e) => e.code === 'WORLD_MANIFEST_PATH_MISMATCH'));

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

test('CLI fails closed with --reject-zero-sha on all-zero gitSha in temp dir', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'world-manifest-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeFileSync(join(dir, 'mj-app.json'), JSON.stringify(makeAppManifest(), null, 2) + '\n');
  writeFileSync(
    join(dir, 'world-manifest.template.json'),
    JSON.stringify(makeManifest({ layer: { gitSha: ALL_ZERO_GIT_SHA } }), null, 2) + '\n',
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
