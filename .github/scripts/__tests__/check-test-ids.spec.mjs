import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
