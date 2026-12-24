import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateReleaseContract, validateRepoReleaseContract } from '../validate-release-contract.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

describe('open-app-template validate-release-contract', () => {
  let tempDir;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'oat-release-contract-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('validates the template mj-app.json release block and referenced docs/RELEASE_RUNBOOK.md', () => {
    const res = validateRepoReleaseContract(REPO_ROOT);
    assert.equal(res.ok, true, res.errors.join('\n'));
  });

  it('validates a third-party external Open App using standalone mj-release.json', () => {
    mkdirSync(path.join(tempDir, 'docs'), { recursive: true });
    writeFileSync(path.join(tempDir, 'docs', 'RELEASE_RUNBOOK.md'), '# Runbook\n');
    writeFileSync(
      path.join(tempDir, 'mj-release.json'),
      JSON.stringify({
        schemaVersion: '1.0',
        repoType: 'open-app',
        appName: 'acme-erp',
        schema: 'acme_erp',
        topoDependencies: ['core-mj'],
        metadataSync: {
          enabled: true,
          includedDirs: ['metadata'],
          migrationsDir: 'migrations',
          pgMigrationsDir: 'migrations-pg',
          pgConvert: true,
          verifyCodeGenNoDrift: true,
        },
        certification: { enabled: true },
        publish: {
          strategy: 'changesets-npm',
          dryRunOnly: true,
          hitlPolicy: { edge: 'github-issue', lts: 'github-issue' },
        },
        backport: { enabled: false, ltsBranches: [] },
        runbookPath: 'docs/RELEASE_RUNBOOK.md',
      }),
    );

    const res = validateRepoReleaseContract(tempDir);
    assert.equal(res.ok, true, res.errors.join('\n'));
  });

  it('M8: init-template.mjs fresh run and re-run keep mj-app.json release block valid and update deterministic suite name', () => {
    cpSync(REPO_ROOT, tempDir, {
      recursive: true,
      filter: (src) => !src.includes(`${path.sep}.git`) && !src.includes(`${path.sep}node_modules`),
    });
    execFileSync('git', ['init'], { cwd: tempDir, stdio: 'pipe' });
    execFileSync('git', ['add', '.'], { cwd: tempDir, stdio: 'pipe' });

    execFileSync(
      process.execPath,
      [
        'scripts/init-template.mjs',
        '--third-party',
        '--name', 'acme-erp',
        '--display', 'Acme ERP',
        '--description', 'Third-party ERP Open App for testing.',
        '--publisher', 'Acme Corp',
        '--email', 'eng@acme.example',
        '--repo', 'https://github.com/acme/acme-erp',
        '--schema', 'acme_erp',
        '--scope', '@acme/erp',
        '--prefix', 'Acme ERP',
        '--id-min', '20000001',
        '--id-max', '20099999',
        '--yes',
      ],
      { cwd: tempDir, stdio: 'pipe' },
    );

    const afterInit = JSON.parse(readFileSync(path.join(tempDir, 'mj-app.json'), 'utf8'));
    assert.equal(afterInit.release.certification.testSuites.deterministic, 'acme-erp-integration');
    assert.deepEqual(afterInit.release.topoDependencies, ['core-mj']);
    assert.equal(validateRepoReleaseContract(tempDir).ok, true);

    // Re-run renaming the app to acme-ops and confirm deterministic suite tracks the new slug
    execFileSync(
      process.execPath,
      [
        'scripts/init-template.mjs',
        '--third-party',
        '--name', 'acme-ops',
        '--display', 'Acme Ops',
        '--description', 'Renamed third-party Ops Open App for testing.',
        '--publisher', 'Acme Corp',
        '--email', 'eng@acme.example',
        '--repo', 'https://github.com/acme/acme-ops',
        '--schema', 'acme_ops',
        '--scope', '@acme/ops',
        '--prefix', 'Acme Ops',
        '--id-min', '20000001',
        '--id-max', '20099999',
        '--yes',
      ],
      { cwd: tempDir, stdio: 'pipe' },
    );

    const afterRerun = JSON.parse(readFileSync(path.join(tempDir, 'mj-app.json'), 'utf8'));
    assert.equal(afterRerun.release.certification.testSuites.deterministic, 'acme-ops-integration');
    assert.equal(validateRepoReleaseContract(tempDir).ok, true);
  });

  it('rejects missing runbookPath, mismatched schema/appName, path traversal, and invalid LTS policy', () => {
    writeFileSync(
      path.join(tempDir, 'mj-app.json'),
      JSON.stringify({
        name: 'acme-erp',
        schema: { name: 'acme_erp' },
        release: {
          schemaVersion: '1.0',
          appName: 'wrong-app',
          schema: 'wrong_schema',
          topoDependencies: ['@bad/scope'],
          metadataSync: { enabled: true, includedDirs: [], migrationsDir: '../escape' },
          certification: { enabled: false },
          publish: { strategy: 'changesets-npm', hitlPolicy: { edge: 'pr-approval', lts: 'pr-approval' } },
          backport: { enabled: false, ltsBranches: [] },
          runbookPath: 'docs/MISSING.md',
        },
      }),
    );

    const res = validateRepoReleaseContract(tempDir);
    assert.equal(res.ok, false);
    const joined = res.errors.join('\n');
    assert.match(joined, /release\.appName/);
    assert.match(joined, /release\.schema/);
    assert.match(joined, /topoDependencies/);
    assert.match(joined, /includedDirs/);
    assert.match(joined, /migrationsDir/);
    assert.match(joined, /hitlPolicy\.lts/);
    assert.match(joined, /MISSING\.md/);
  });

  it('rejects unexpected/typo keys strictly', () => {
    const errors = validateReleaseContract({
      schemaVersion: '1.0',
      repoType: 'open-app',
      schema: 'acme_erp',
      topoDependencies: [],
      extraBadKey: true,
      metadataSync: { enabled: false, includedDirs: [], migrationsDir: 'migrations' },
      certification: { enabled: false },
      publish: { strategy: 'none', hitlPolicy: { edge: 'pr-approval', lts: 'github-issue' } },
      backport: { enabled: false, ltsBranches: [] },
    });
    assert.ok(errors.some((e) => e.includes('extraBadKey')));
  });
});
