import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..', '..', '..');
const SCRIPT = join(HERE, '..', 'check-test-ids.mjs');

function makeTempRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'check-test-ids-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@test.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  return dir;
}

function writeTestFile(root, relPath, records) {
  const abs = join(root, relPath);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, JSON.stringify(records, null, 2) + '\n');
}

function commitAll(dir, message) {
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '--allow-empty', '-m', message], { cwd: dir });
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
}

function runGuard(args = [], cwd = REPO_ROOT) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd,
    encoding: 'utf8',
  });
}

function makeRecord({ id, pk, status = 'Active', configuration = {} }) {
  return {
    primaryKey: { ID: pk },
    fields: {
      Name: id,
      Status: status,
      Configuration: {
        testId: id,
        ...configuration,
      },
    },
  };
}

test('passes on the repository starter metadata', () => {
  const res = runGuard(['--root', REPO_ROOT]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
});

test('passes cleanly when all scanned directories are missing', (t) => {
  const dir = makeTempRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const res = runGuard(['--root', dir]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /0 unique test ID\(s\)/);
});

test('accepts valid IT, REG, and EVAL IDs and skips .mj-sync.json', (t) => {
  const dir = makeTempRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeTestFile(dir, 'metadata-optional/integration-test/.mj-sync.json', {
    entity: 'MJ: Tests',
    filePattern: 'tests/*.json',
  });
  writeTestFile(dir, 'metadata-optional/integration-test/tests/IT-ACME-0001.json', [
    makeRecord({ id: 'IT-ACME-0001', pk: '11111111-1111-4111-8111-111111111111' }),
  ]);
  writeTestFile(dir, 'metadata-optional/regression-test/tests/REG-ACME-0002.json', [
    makeRecord({ id: 'REG-ACME-0002', pk: '22222222-2222-4222-8222-222222222222' }),
  ]);
  writeTestFile(dir, 'metadata/tests/.evals.json', [
    makeRecord({ id: 'EVAL-ACME2-10001', pk: '33333333-3333-4333-8333-333333333333' }),
  ]);

  const res = runGuard(['--root', dir]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /3 unique test ID\(s\)/);
});

test('fails on invalid test ID format', (t) => {
  const dir = makeTempRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeTestFile(dir, 'metadata-optional/integration-test/tests/bad.json', [
    makeRecord({ id: 'it-sample-0001', pk: '11111111-1111-4111-8111-111111111111' }),
    makeRecord({ id: 'IT-SAMPLE-12', pk: '22222222-2222-4222-8222-222222222222' }),
    makeRecord({ id: 'UNIT-SAMPLE-0001', pk: '33333333-3333-4333-8333-333333333333' }),
  ]);

  const res = runGuard(['--root', dir]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /INVALID_TEST_ID_FORMAT.*it-sample-0001/);
  assert.match(res.stderr, /INVALID_TEST_ID_FORMAT.*IT-SAMPLE-12/);
  assert.match(res.stderr, /INVALID_TEST_ID_FORMAT.*UNIT-SAMPLE-0001/);
});

test('rejects legacy IDs by default and allows them with --allow-legacy or legacyAlias', (t) => {
  const dir = makeTempRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeTestFile(dir, 'metadata/tests/.legacy.json', [
    makeRecord({ id: 'T123', pk: '11111111-1111-4111-8111-111111111111' }),
    makeRecord({
      id: 'IT45',
      pk: '22222222-2222-4222-8222-222222222222',
      configuration: { legacyAlias: 'IT-LEGACY-0045' },
    }),
  ]);

  const strict = runGuard(['--root', dir]);
  assert.equal(strict.status, 1);
  assert.match(strict.stderr, /INVALID_TEST_ID_FORMAT.*T123/);
  assert.doesNotMatch(strict.stderr, /INVALID_TEST_ID_FORMAT.*IT45/);

  const allowed = runGuard(['--root', dir, '--allow-legacy']);
  assert.equal(allowed.status, 0, allowed.stdout + allowed.stderr);
});

test('fails on duplicate test IDs across scanned directories', (t) => {
  const dir = makeTempRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeTestFile(dir, 'metadata-optional/integration-test/tests/IT-SAMPLE-0001.json', [
    makeRecord({ id: 'IT-SAMPLE-0001', pk: '11111111-1111-4111-8111-111111111111' }),
  ]);
  writeTestFile(dir, 'metadata/tests/.copy.json', [
    makeRecord({ id: 'IT-SAMPLE-0001', pk: '22222222-2222-4222-8222-222222222222' }),
  ]);

  const res = runGuard(['--root', dir]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /DUPLICATE_TEST_ID/);
  assert.match(res.stderr, /IT-SAMPLE-0001/);
});

test('fails when an existing test ID is deleted compared to --base', (t) => {
  const dir = makeTempRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeTestFile(dir, 'metadata-optional/integration-test/tests/IT-SAMPLE-0001.json', [
    makeRecord({ id: 'IT-SAMPLE-0001', pk: '11111111-1111-4111-8111-111111111111' }),
  ]);
  writeTestFile(dir, 'metadata-optional/integration-test/tests/IT-SAMPLE-0002.json', [
    makeRecord({ id: 'IT-SAMPLE-0002', pk: '22222222-2222-4222-8222-222222222222' }),
  ]);
  const baseSha = commitAll(dir, 'base tests');

  rmSync(join(dir, 'metadata-optional/integration-test/tests/IT-SAMPLE-0002.json'));

  const res = runGuard(['--root', dir, '--base', baseSha]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /TEST_ID_DELETED/);
  assert.match(res.stderr, /IT-SAMPLE-0002/);
});

test('fails when an existing test ID is renamed compared to --base', (t) => {
  const dir = makeTempRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeTestFile(dir, 'metadata-optional/regression-test/tests/REG-SAMPLE-0001.json', [
    makeRecord({ id: 'REG-SAMPLE-0001', pk: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' }),
  ]);
  const baseSha = commitAll(dir, 'base regression test');

  rmSync(join(dir, 'metadata-optional/regression-test/tests/REG-SAMPLE-0001.json'));
  writeTestFile(dir, 'metadata-optional/regression-test/tests/REG-SAMPLE-0099.json', [
    makeRecord({ id: 'REG-SAMPLE-0099', pk: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' }),
  ]);

  const res = runGuard(['--root', dir, '--base', baseSha]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /TEST_ID_RENAMED/);
  assert.match(res.stderr, /REG-SAMPLE-0001/);
  assert.match(res.stderr, /REG-SAMPLE-0099/);
});

test('fails with TEST_ID_REUSED when an existing test ID moves to a different primaryKeyId compared to --base', (t) => {
  const dir = makeTempRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeTestFile(dir, 'metadata-optional/integration-test/tests/IT-SAMPLE-0001.json', [
    makeRecord({ id: 'IT-SAMPLE-0001', pk: '11111111-1111-4111-8111-111111111111' }),
  ]);
  const baseSha = commitAll(dir, 'base test with pk');

  // Case-only difference in primaryKeyId must pass.
  writeTestFile(dir, 'metadata-optional/integration-test/tests/IT-SAMPLE-0001.json', [
    makeRecord({ id: 'IT-SAMPLE-0001', pk: '11111111-1111-4111-8111-111111111111'.toUpperCase() }),
  ]);
  const samePkCase = runGuard(['--root', dir, '--base', baseSha]);
  assert.equal(samePkCase.status, 0, samePkCase.stdout + samePkCase.stderr);

  // Missing primaryKeyId on working-tree record must pass.
  writeTestFile(dir, 'metadata-optional/integration-test/tests/IT-SAMPLE-0001.json', [
    {
      fields: {
        Name: 'IT-SAMPLE-0001',
        Status: 'Active',
        Configuration: { testId: 'IT-SAMPLE-0001' },
      },
    },
  ]);
  const missingCurrPk = runGuard(['--root', dir, '--base', baseSha]);
  assert.equal(missingCurrPk.status, 0, missingCurrPk.stdout + missingCurrPk.stderr);

  // Different primaryKeyId must fail with TEST_ID_REUSED.
  writeTestFile(dir, 'metadata-optional/integration-test/tests/IT-SAMPLE-0001.json', [
    makeRecord({ id: 'IT-SAMPLE-0001', pk: '22222222-2222-4222-8222-222222222222' }),
  ]);
  const reused = runGuard(['--root', dir, '--base', baseSha]);
  assert.equal(reused.status, 1);
  assert.match(reused.stderr, /TEST_ID_REUSED/);
  assert.match(reused.stderr, /IT-SAMPLE-0001/);
  assert.match(reused.stderr, /11111111-1111-4111-8111-111111111111/);
  assert.match(reused.stderr, /22222222-2222-4222-8222-222222222222/);
});

test('passes when an existing test is retired with Status Disabled, non-empty deprecatedReason, and optional supersededBy', (t) => {
  const dir = makeTempRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeTestFile(dir, 'metadata-optional/integration-test/tests/IT-SAMPLE-0001.json', [
    makeRecord({ id: 'IT-SAMPLE-0001', pk: '11111111-1111-4111-8111-111111111111' }),
  ]);
  const baseSha = commitAll(dir, 'base active test');

  writeTestFile(dir, 'metadata-optional/integration-test/tests/IT-SAMPLE-0001.json', [
    makeRecord({
      id: 'IT-SAMPLE-0001',
      pk: '11111111-1111-4111-8111-111111111111',
      status: 'Disabled',
      configuration: {
        deprecatedReason: 'Replaced by expanded multi-tenant RLS check.',
        supersededBy: 'IT-SAMPLE-0002',
      },
    }),
  ]);
  writeTestFile(dir, 'metadata-optional/integration-test/tests/IT-SAMPLE-0002.json', [
    makeRecord({ id: 'IT-SAMPLE-0002', pk: '22222222-2222-4222-8222-222222222222' }),
  ]);

  const res = runGuard(['--root', dir, '--base', baseSha]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /2 unique test ID\(s\)/);
});

test('fails when a test uses illegal Status Deprecated (CK_Test_Status allows Pending, Active, Disabled)', (t) => {
  const dir = makeTempRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeTestFile(dir, 'metadata-optional/integration-test/tests/IT-SAMPLE-0001.json', [
    makeRecord({
      id: 'IT-SAMPLE-0001',
      pk: '11111111-1111-4111-8111-111111111111',
      status: 'Deprecated',
      configuration: {
        deprecatedReason: 'Testing invalid status value.',
      },
    }),
  ]);

  const res = runGuard(['--root', dir]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /INVALID_STATUS/);
  assert.match(res.stderr, /Deprecated/);
  assert.match(res.stderr, /IT-SAMPLE-0001/);
});

test('fails when a Disabled test omits or blanks Configuration.deprecatedReason', (t) => {
  const dir = makeTempRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeTestFile(dir, 'metadata-optional/integration-test/tests/IT-SAMPLE-0001.json', [
    makeRecord({ id: 'IT-SAMPLE-0001', pk: '11111111-1111-4111-8111-111111111111' }),
  ]);
  const baseSha = commitAll(dir, 'base active test');

  writeTestFile(dir, 'metadata-optional/integration-test/tests/IT-SAMPLE-0001.json', [
    makeRecord({
      id: 'IT-SAMPLE-0001',
      pk: '11111111-1111-4111-8111-111111111111',
      status: 'Disabled',
      configuration: {
        deprecatedReason: '   ',
      },
    }),
  ]);

  const res = runGuard(['--root', dir, '--base', baseSha]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /DEPRECATED_MISSING_REASON/);
  assert.match(res.stderr, /IT-SAMPLE-0001/);

  // Also fails without --base
  const standalone = runGuard(['--root', dir]);
  assert.equal(standalone.status, 1);
  assert.match(standalone.stderr, /DEPRECATED_MISSING_REASON/);
});

test('fails when a test record sets mj-sync deleteRecord directive (with or without --base)', (t) => {
  const dir = makeTempRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeTestFile(dir, 'metadata-optional/integration-test/tests/IT-SAMPLE-0001.json', [
    makeRecord({ id: 'IT-SAMPLE-0001', pk: '11111111-1111-4111-8111-111111111111' }),
  ]);
  const baseSha = commitAll(dir, 'base active test');

  const tombstone = makeRecord({ id: 'IT-SAMPLE-0001', pk: '11111111-1111-4111-8111-111111111111' });
  tombstone.deleteRecord = { delete: true };
  writeTestFile(dir, 'metadata-optional/integration-test/tests/IT-SAMPLE-0001.json', [tombstone]);

  const withBase = runGuard(['--root', dir, '--base', baseSha]);
  assert.equal(withBase.status, 1);
  assert.match(withBase.stderr, /TEST_ID_DELETED/);
  assert.match(withBase.stderr, /IT-SAMPLE-0001/);

  const standalone = runGuard(['--root', dir]);
  assert.equal(standalone.status, 1);
  assert.match(standalone.stderr, /TEST_ID_DELETED/);
  assert.match(standalone.stderr, /IT-SAMPLE-0001/);
});

test('fails closed when --base ref cannot be resolved', (t) => {
  const dir = makeTempRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  commitAll(dir, 'init');

  const res = runGuard(['--root', dir, '--base', 'refs/heads/does-not-exist']);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /UNRESOLVABLE_BASE_REF/);
  assert.doesNotMatch(res.stderr, /node:internal/);
});

test('exempts shipped template placeholders during mj-sample-app init transition', (t) => {
  const dir = makeTempRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeTestFile(dir, 'mj-app.json', { name: 'mj-sample-app' });
  writeTestFile(dir, 'metadata-optional/integration-test/tests/IT-SAMPLE-0001.json', [
    makeRecord({ id: 'IT-SAMPLE-0001', pk: '11111111-1111-4111-8111-111111111111' }),
  ]);
  writeTestFile(dir, 'metadata-optional/regression-test/tests/REG-SAMPLE-0001.json', [
    makeRecord({ id: 'REG-SAMPLE-0001', pk: '22222222-2222-4222-8222-222222222222' }),
  ]);
  const baseSha = commitAll(dir, 'template baseline');

  // Simulate init-template.mjs renaming the app and replacing/removing placeholders
  writeTestFile(dir, 'mj-app.json', { name: 'acme-crm' });
  rmSync(join(dir, 'metadata-optional/integration-test/tests/IT-SAMPLE-0001.json'));
  rmSync(join(dir, 'metadata-optional/regression-test/tests/REG-SAMPLE-0001.json'));
  writeTestFile(dir, 'metadata-optional/integration-test/tests/IT-ACMECRM-0001.json', [
    makeRecord({ id: 'IT-ACMECRM-0001', pk: '11111111-1111-4111-8111-111111111111' }),
  ]);

  const res = runGuard(['--root', dir, '--base', baseSha]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /1 unique test ID\(s\)/);
});

test('still fails on deletion after init transition (non-template base)', (t) => {
  const dir = makeTempRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeTestFile(dir, 'mj-app.json', { name: 'acme-crm' });
  writeTestFile(dir, 'metadata-optional/integration-test/tests/IT-SAMPLE-0001.json', [
    makeRecord({ id: 'IT-SAMPLE-0001', pk: '11111111-1111-4111-8111-111111111111' }),
  ]);
  writeTestFile(dir, 'metadata-optional/integration-test/tests/IT-ACMECRM-0001.json', [
    makeRecord({ id: 'IT-ACMECRM-0001', pk: '22222222-2222-4222-8222-222222222222' }),
  ]);
  const baseSha = commitAll(dir, 'post-init baseline');

  rmSync(join(dir, 'metadata-optional/integration-test/tests/IT-SAMPLE-0001.json'));
  rmSync(join(dir, 'metadata-optional/integration-test/tests/IT-ACMECRM-0001.json'));

  const res = runGuard(['--root', dir, '--base', baseSha]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /TEST_ID_DELETED.*IT-SAMPLE-0001/);
  assert.match(res.stderr, /TEST_ID_DELETED.*IT-ACMECRM-0001/);
});

test('still fails when deleting a non-placeholder test during init transition', (t) => {
  const dir = makeTempRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeTestFile(dir, 'mj-app.json', { name: 'mj-sample-app' });
  writeTestFile(dir, 'metadata-optional/integration-test/tests/IT-SAMPLE-0001.json', [
    makeRecord({ id: 'IT-SAMPLE-0001', pk: '11111111-1111-4111-8111-111111111111' }),
  ]);
  writeTestFile(dir, 'metadata/tests/IT-CUSTOM-0001.json', [
    makeRecord({ id: 'IT-CUSTOM-0001', pk: '33333333-3333-4333-8333-333333333333' }),
  ]);
  const baseSha = commitAll(dir, 'template with custom test');

  writeTestFile(dir, 'mj-app.json', { name: 'acme-crm' });
  rmSync(join(dir, 'metadata-optional/integration-test/tests/IT-SAMPLE-0001.json'));
  rmSync(join(dir, 'metadata/tests/IT-CUSTOM-0001.json'));

  const res = runGuard(['--root', dir, '--base', baseSha]);
  assert.equal(res.status, 1);
  assert.doesNotMatch(res.stderr, /IT-SAMPLE-0001/);
  assert.match(res.stderr, /TEST_ID_DELETED.*IT-CUSTOM-0001/);
});

test('detects deletion of a test stored under a non-ASCII filename', (t) => {
  const dir = makeTempRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const relPath = 'metadata/tests/.IT-X-0001 — é.json';
  writeTestFile(dir, relPath, [
    makeRecord({ id: 'IT-X-0001', pk: '44444444-4444-4444-8444-444444444444' }),
  ]);
  const baseSha = commitAll(dir, 'non-ascii filename test');

  rmSync(join(dir, relPath));

  const res = runGuard(['--root', dir, '--base', baseSha]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /TEST_ID_DELETED/);
  assert.match(res.stderr, /IT-X-0001/);
});

test('enforces Configuration.testId consistency with Name and allows valid separators', (t) => {
  const dir = makeTempRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeTestFile(dir, 'metadata/tests/valid.json', [
    {
      primaryKey: { ID: '11111111-1111-4111-8111-111111111111' },
      fields: { Name: 'IT-ACME-0001', Status: 'Active', Configuration: { testId: 'IT-ACME-0001' } },
    },
    {
      primaryKey: { ID: '22222222-2222-4222-8222-222222222222' },
      fields: { Name: 'IT-ACME-0002 - Dash title', Status: 'Active', Configuration: { testId: 'IT-ACME-0002' } },
    },
    {
      primaryKey: { ID: '33333333-3333-4333-8333-333333333333' },
      fields: { Name: 'IT-ACME-0003 — Em dash title', Status: 'Active', Configuration: { testId: 'IT-ACME-0003' } },
    },
    {
      primaryKey: { ID: '44444444-4444-4444-8444-444444444444' },
      fields: { Name: 'IT-ACME-0004--Double dash', Status: 'Active', Configuration: { testId: 'IT-ACME-0004' } },
    },
    {
      primaryKey: { ID: '55555555-5555-4555-8555-555555555555' },
      fields: { Name: 'IT-ACME-0005: Colon title', Status: 'Active', Configuration: { testId: 'IT-ACME-0005' } },
    },
  ]);

  const ok = runGuard(['--root', dir]);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);

  writeTestFile(dir, 'metadata/tests/mismatch.json', [
    {
      primaryKey: { ID: '66666666-6666-4666-8666-666666666666' },
      fields: { Name: 'IT-ACME-0099: Wrong prefix', Status: 'Active', Configuration: { testId: 'IT-ACME-0006' } },
    },
    {
      primaryKey: { ID: '77777777-7777-4777-8777-777777777777' },
      fields: { Name: 'IT-ACME-0007 missing separator', Status: 'Active', Configuration: { testId: 'IT-ACME-0007' } },
    },
  ]);

  const bad = runGuard(['--root', dir]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /TEST_ID_NAME_MISMATCH.*IT-ACME-0006/);
  assert.match(bad.stderr, /TEST_ID_NAME_MISMATCH.*IT-ACME-0007/);
});

test('resolves Name-only records using the unified separator set and detects deletions', (t) => {
  const dir = makeTempRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeTestFile(dir, 'metadata/tests/name-only.json', [
    { primaryKey: { ID: '11111111-1111-4111-8111-111111111111' }, fields: { Name: 'IT-X-0001', Status: 'Active' } },
    { primaryKey: { ID: '22222222-2222-4222-8222-222222222222' }, fields: { Name: 'IT-X-0002 - Dash title', Status: 'Active' } },
    { primaryKey: { ID: '33333333-3333-4333-8333-333333333333' }, fields: { Name: 'IT-X-0003 — Em dash title', Status: 'Active' } },
    { primaryKey: { ID: '44444444-4444-4444-8444-444444444444' }, fields: { Name: 'IT-X-0004--Double dash title', Status: 'Active' } },
    { primaryKey: { ID: '55555555-5555-4555-8555-555555555555' }, fields: { Name: 'IT-X-0005: Colon title', Status: 'Active' } },
    { primaryKey: { ID: '66666666-6666-4666-8666-666666666666' }, fields: { Name: 'IT-X-0006:Compact colon', Status: 'Active' } },
  ]);

  const ok = runGuard(['--root', dir]);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /6 unique test ID\(s\)/);

  const baseSha = commitAll(dir, 'name-only base');

  // Verify base extraction also uses the unified separator set (e.g. IT-X-0004--title).
  writeTestFile(dir, 'metadata/tests/name-only.json', [
    { primaryKey: { ID: '11111111-1111-4111-8111-111111111111' }, fields: { Name: 'IT-X-0001', Status: 'Active' } },
    { primaryKey: { ID: '22222222-2222-4222-8222-222222222222' }, fields: { Name: 'IT-X-0002 - Dash title', Status: 'Active' } },
    { primaryKey: { ID: '33333333-3333-4333-8333-333333333333' }, fields: { Name: 'IT-X-0003 — Em dash title', Status: 'Active' } },
    { primaryKey: { ID: '55555555-5555-4555-8555-555555555555' }, fields: { Name: 'IT-X-0005: Colon title', Status: 'Active' } },
    { primaryKey: { ID: '66666666-6666-4666-8666-666666666666' }, fields: { Name: 'IT-X-0006:Compact colon', Status: 'Active' } },
  ]);

  const deleted = runGuard(['--root', dir, '--base', baseSha]);
  assert.equal(deleted.status, 1);
  assert.match(deleted.stderr, /TEST_ID_DELETED.*IT-X-0004/);

  // Invalid separators must still fail format validation.
  writeTestFile(dir, 'metadata/tests/name-only-bad.json', [
    { primaryKey: { ID: '77777777-7777-4777-8777-777777777777' }, fields: { Name: 'IT-X-0007-single-dash', Status: 'Active' } },
    { primaryKey: { ID: '88888888-8888-4888-8888-888888888888' }, fields: { Name: 'IT-X-0008—em-dash-no-spaces', Status: 'Active' } },
    { primaryKey: { ID: '99999999-9999-4999-8999-999999999999' }, fields: { Name: 'IT-X-0009 missing separator', Status: 'Active' } },
  ]);

  const bad = runGuard(['--root', dir]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /INVALID_TEST_ID_FORMAT.*IT-X-0007-single-dash/);
  assert.match(bad.stderr, /INVALID_TEST_ID_FORMAT.*IT-X-0008—em-dash-no-spaces/);
  assert.match(bad.stderr, /INVALID_TEST_ID_FORMAT.*IT-X-0009 missing separator/);
});

test('reports base-side content errors as warnings when working-tree files are valid, otherwise fails closed', (t) => {
  const dir = makeTempRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const parseFile = join(dir, 'metadata/tests/bad-json.json');
  mkdirSync(dirname(parseFile), { recursive: true });
  writeFileSync(parseFile, '{ not valid json\n');
  writeTestFile(dir, 'metadata/tests/bad-shape.json', [
    null,
    makeRecord({ id: 'IT-ACME-0001', pk: '11111111-1111-4111-8111-111111111111' }),
  ]);
  writeTestFile(dir, 'metadata/tests/bad-config.json', [
    {
      primaryKey: { ID: '22222222-2222-4222-8222-222222222222' },
      fields: { Name: 'IT-ACME-0002', Status: 'Active', Configuration: '{bad-json' },
    },
  ]);
  const baseSha = commitAll(dir, 'malformed base records');

  // Fix all three files in working tree -> warnings only, exit 0.
  writeTestFile(dir, 'metadata/tests/bad-json.json', [
    makeRecord({ id: 'IT-ACME-0003', pk: '33333333-3333-4333-8333-333333333333' }),
  ]);
  writeTestFile(dir, 'metadata/tests/bad-shape.json', [
    makeRecord({ id: 'IT-ACME-0001', pk: '11111111-1111-4111-8111-111111111111' }),
  ]);
  writeTestFile(dir, 'metadata/tests/bad-config.json', [
    makeRecord({ id: 'IT-ACME-0002', pk: '22222222-2222-4222-8222-222222222222' }),
  ]);

  const warned = runGuard(['--root', dir, '--base', baseSha]);
  assert.equal(warned.status, 0, warned.stdout + warned.stderr);
  assert.match(warned.stderr, /warnings/i);
  assert.match(warned.stderr, /\[BASE_JSON_PARSE_ERROR\]/);
  assert.match(warned.stderr, /\[INVALID_RECORD_SHAPE\]/);
  assert.match(warned.stderr, /\[INVALID_CONFIGURATION\]/);

  // Deleting a file that had a base parse error must stay fatal (fail closed).
  rmSync(parseFile);
  const deletedMalformed = runGuard(['--root', dir, '--base', baseSha]);
  assert.equal(deletedMalformed.status, 1);
  assert.match(deletedMalformed.stderr, /\[BASE_JSON_PARSE_ERROR\]/);

  // Restoring bad-json.json but leaving bad-shape.json invalid must stay fatal.
  writeTestFile(dir, 'metadata/tests/bad-json.json', [
    makeRecord({ id: 'IT-ACME-0003', pk: '33333333-3333-4333-8333-333333333333' }),
  ]);
  writeTestFile(dir, 'metadata/tests/bad-shape.json', [
    null,
    makeRecord({ id: 'IT-ACME-0001', pk: '11111111-1111-4111-8111-111111111111' }),
  ]);
  const stillInvalid = runGuard(['--root', dir, '--base', baseSha]);
  assert.equal(stillInvalid.status, 1);
  assert.match(stillInvalid.stderr, /\[INVALID_RECORD_SHAPE\]/);
});

test('init-template.mjs leaves check-test-ids.spec.mjs untouched, rewrites world layer keys, and keeps guard specs green', (t) => {
  const manifestPath = join(REPO_ROOT, 'mj-app.json');
  const itStarterPath = join(REPO_ROOT, 'metadata-optional/integration-test/tests/IT-SAMPLE-0001.json');
  const regStarterPath = join(REPO_ROOT, 'metadata-optional/regression-test/tests/REG-SAMPLE-0001.json');
  if (!existsSync(manifestPath)) {
    t.skip('mj-app.json not found; skipping template-only init-template.mjs regression test');
    return;
  }
  const repoManifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (repoManifest.name !== 'mj-sample-app') {
    t.skip(`repo already initialized as "${repoManifest.name}" (expected "mj-sample-app")`);
    return;
  }
  if (!existsSync(itStarterPath) || !existsSync(regStarterPath)) {
    t.skip('starter test files IT-SAMPLE-0001.json / REG-SAMPLE-0001.json not present');
    return;
  }

  const cloneDir = makeTempRepo();
  t.after(() => rmSync(cloneDir, { recursive: true, force: true }));

  const trackedFiles = execFileSync('git', ['ls-files', '-z'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  })
    .split('\0')
    .filter(Boolean);

  for (const relPath of trackedFiles) {
    const src = join(REPO_ROOT, relPath);
    const dst = join(cloneDir, relPath);
    mkdirSync(dirname(dst), { recursive: true });
    cpSync(src, dst);
  }

  const baseSha = commitAll(cloneDir, 'template snapshot');
  const specRelPath = '.github/scripts/__tests__/check-test-ids.spec.mjs';
  const specBefore = readFileSync(join(cloneDir, specRelPath), 'utf8');

  const suiteBefore = JSON.parse(
    readFileSync(join(cloneDir, 'metadata-optional/integration-test/test-suites/mj-sample-app-integration.json'), 'utf8'),
  );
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
  assert.match(initRes.stdout, /world\.records\.mj-acme-crm\.\* refs updated/);

  // F-1: spec file must remain byte-for-byte identical after init.
  const specAfter = readFileSync(join(cloneDir, specRelPath), 'utf8');
  assert.equal(specAfter, specBefore);

  // F-2: longest-first replacement preserves mj-acme-crm verbatim for AppSlug/world refs while rewriting check bundle/route short slug -> acme-crm.
  const appManifest = JSON.parse(readFileSync(join(cloneDir, 'mj-app.json'), 'utf8'));
  assert.equal(appManifest.name, 'mj-acme-crm');
  assert.deepEqual(appManifest.certification, {
    suiteNames: ['mj-acme-crm-integration'],
    testMetadataDirs: ['metadata-optional/integration-test'],
    worldSeedScript: null,
    worldManifestPath: null,
    regressionSuiteName: null,
    uiRegressionEnabled: false,
  });

  const worldManifest = JSON.parse(readFileSync(join(cloneDir, 'world-manifest.template.json'), 'utf8'));
  assert.equal(worldManifest.SchemaVersion, 1);
  assert.equal(worldManifest.Layer.AppSlug, 'mj-acme-crm');
  assert.ok(Object.prototype.hasOwnProperty.call(worldManifest.Records, 'mj-acme-crm.primary'));
  assert.equal(worldManifest.Records['mj-acme-crm.primary'].AppSlug, 'mj-acme-crm');
  assert.equal(worldManifest.Records['mj-acme-crm.primary'].CreatedByTestId, 'IT-MJACMECRM-0001');
  assert.deepEqual(worldManifest.UiCoverageMap[0].RequiredTestIds, ['REG-MJACMECRM-0001']);

  const suiteAfter = JSON.parse(
    readFileSync(join(cloneDir, 'metadata-optional/integration-test/test-suites/mj-sample-app-integration.json'), 'utf8'),
  );
  assert.equal(suiteAfter[0].fields.Name, 'mj-acme-crm-integration');
  assert.notEqual(suiteAfter[0].primaryKey.ID, suiteBefore[0].primaryKey.ID);
  assert.notEqual(
    suiteAfter[0].relatedEntities['MJ: Test Suite Tests'][0].primaryKey.ID,
    suiteBefore[0].relatedEntities['MJ: Test Suite Tests'][0].primaryKey.ID,
  );
  assert.equal(
    suiteAfter[0].relatedEntities['MJ: Test Suite Tests'][0].fields.TestID,
    '@lookup:MJ: Tests.Name=IT-MJACMECRM-0001',
  );
  const suiteSync = JSON.parse(
    readFileSync(join(cloneDir, 'metadata-optional/integration-test/test-suites/.mj-sync.json'), 'utf8'),
  );
  assert.equal(suiteSync.pull.filter, "Name = 'mj-acme-crm-integration'");

  const itRecords = JSON.parse(
    readFileSync(join(cloneDir, 'metadata-optional/integration-test/tests/IT-SAMPLE-0001.json'), 'utf8'),
  );
  assert.equal(itRecords[0].fields.Configuration.testId, 'IT-MJACMECRM-0001');
  assert.equal(itRecords[0].fields.Configuration.worldManifestOutput, 'world-manifest.mj-acme-crm.json');
  assert.equal(itRecords[0].fields.Configuration.checks[0].type, 'acme-crm-security');

  const regRecords = JSON.parse(
    readFileSync(join(cloneDir, 'metadata-optional/regression-test/tests/REG-SAMPLE-0001.json'), 'utf8'),
  );
  assert.equal(regRecords[0].fields.Configuration.testId, 'REG-MJACMECRM-0001');
  assert.equal(regRecords[0].fields.Configuration.worldManifestInput, 'world-manifest.mj-acme-crm.json');
  assert.equal(regRecords[0].fields.Configuration.targetRecordRef, '{{world.records.mj-acme-crm.primary}}');
  assert.equal(
    regRecords[0].fields.InputDefinition.startUrl,
    '{{baseUrl}}/app/acme-crm/records/{{world.records.mj-acme-crm.primary}}',
  );

  // F-2: starter READMEs must not be corrupted into false statements.
  const itReadme = readFileSync(join(cloneDir, 'metadata-optional/integration-test/README.md'), 'utf8');
  const regReadme = readFileSync(join(cloneDir, 'metadata-optional/regression-test/README.md'), 'utf8');
  assert.match(itReadme, /do \*\*not\*\* strip\s+a leading `mj-` prefix/);
  assert.match(regReadme, /without stripping a leading `mj-` prefix/);
  assert.match(itReadme, /from the shipped template id to your app id/);
  assert.match(regReadme, /from the shipped template id to your app id/);
  assert.doesNotMatch(itReadme, /IT-MJACMECRM-0001\.json/);
  assert.doesNotMatch(regReadme, /REG-MJACMECRM-0001\.json/);
  assert.doesNotMatch(itReadme, /from `mj-acme-crm` to your app id/);
  assert.doesNotMatch(regReadme, /from `mj-acme-crm` to your app id/);

  // Guard passes against template base SHA after init.
  const guardRes = runGuard(['--root', cloneDir, '--base', baseSha], cloneDir);
  assert.equal(guardRes.status, 0, guardRes.stdout + guardRes.stderr);

  // All guard specs pass inside the initialized clone.
  const specFiles = readdirSync(join(cloneDir, '.github/scripts/__tests__'))
    .filter((f) => f.endsWith('.spec.mjs'))
    .sort()
    .map((f) => join('.github/scripts/__tests__', f));
  const nestedEnv = { ...process.env };
  delete nestedEnv.NODE_TEST_CONTEXT;
  const testRes = spawnSync(process.execPath, ['--test', ...specFiles], {
    cwd: cloneDir,
    encoding: 'utf8',
    env: nestedEnv,
  });
  assert.equal(testRes.status, 0, testRes.stdout + testRes.stderr);
  assert.match(testRes.stdout, /tests [1-9]\d*/);
  assert.match(testRes.stdout, /skipped 1\b/);
});
