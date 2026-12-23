#!/usr/bin/env node
/**
 * validate-world-manifest.mjs
 *
 * Validates the OpenApp Release Fortress world-manifest contract and the
 * canonical `certification` block in `mj-app.json` (zero external deps).
 *
 * Enforces:
 *   1. Strict canonical lowercase `appSlug` matching /^[a-z0-9]+(?:-[a-z0-9]+)*$/
 *      on `layer.appSlug` and every `layer.dependsOn[]` entry.
 *   2. Exact `layer.appSlug === mj-app.json.name` equality (never stripped of
 *      a leading `mj-` prefix).
 *   3. Strict 40-character hexadecimal `layer.gitSha` matching /^[0-9a-fA-F]{40}$/
 *      (rejects placeholders such as "HEAD", "<GIT_SHA>", short SHAs, non-hex).
 *      Pass `--reject-zero-sha` for live emitted manifests to reject all-zero SHAs.
 *   4. Consistent `{{world.<appSlug>.*}}` namespace inside `securityExpectations`.
 *   5. Canonical `mj-app.json` `certification` block shape when present:
 *      `suiteNames`, `worldSeedScript`, `worldManifestPath`, `regressionSuiteName`,
 *      and `uiRegressionEnabled` — and verifies `worldManifestPath` matches
 *      `world-manifest.<appSlug>.json`.
 *
 * Usage:
 *   node ./.github/scripts/validate-world-manifest.mjs
 *   node ./.github/scripts/validate-world-manifest.mjs --root <dir>
 *   node ./.github/scripts/validate-world-manifest.mjs --manifest <file> --app-manifest <file>
 *   node ./.github/scripts/validate-world-manifest.mjs --reject-zero-sha
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RED = '\x1b[0;31m';
const YELLOW = '\x1b[0;33m';
const GREEN = '\x1b[0;32m';
const NC = '\x1b[0m';

export const APP_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const GIT_SHA_RE = /^[0-9a-fA-F]{40}$/;
export const ALL_ZERO_GIT_SHA = '0000000000000000000000000000000000000000';
const WORLD_TEMPLATE_REF_RE = /\{\{\s*world\.([A-Za-z0-9_-]+)\./g;

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Pure validator for a parsed `mj-app.json` `certification` block.
 */
export function validateCertificationBlock(appManifest, { requireBlock = false } = {}) {
  const errors = [];
  if (!isPlainObject(appManifest)) {
    return {
      passed: false,
      errors: [{ code: 'INVALID_APP_MANIFEST', message: 'mj-app.json must be a JSON object' }],
    };
  }

  const appName = isNonEmptyString(appManifest.name) ? appManifest.name : null;
  if (!appName || !APP_SLUG_RE.test(appName)) {
    errors.push({
      code: 'INVALID_APP_NAME',
      message: `mj-app.json name '${appManifest.name ?? ''}' must be a canonical lowercase slug matching ${APP_SLUG_RE.source}`,
    });
  }

  const cert = appManifest.certification;
  if (cert === undefined || cert === null) {
    if (requireBlock) {
      errors.push({
        code: 'MISSING_CERTIFICATION_BLOCK',
        message: 'mj-app.json is missing the canonical certification block',
      });
    }
    return { passed: errors.length === 0, errors };
  }

  if (!isPlainObject(cert)) {
    errors.push({
      code: 'INVALID_CERTIFICATION_BLOCK',
      message: 'mj-app.json certification must be a JSON object',
    });
    return { passed: false, errors };
  }

  if (
    !Array.isArray(cert.suiteNames) ||
    cert.suiteNames.length === 0 ||
    !cert.suiteNames.every(isNonEmptyString)
  ) {
    errors.push({
      code: 'INVALID_SUITE_NAMES',
      message: 'certification.suiteNames must be a non-empty array of non-empty strings',
    });
  }

  if (!('worldSeedScript' in cert)) {
    errors.push({
      code: 'MISSING_WORLD_SEED_SCRIPT',
      message: 'certification.worldSeedScript must be declared (non-empty path string or null)',
    });
  } else if (cert.worldSeedScript !== null && !isNonEmptyString(cert.worldSeedScript)) {
    errors.push({
      code: 'INVALID_WORLD_SEED_SCRIPT',
      message: 'certification.worldSeedScript must be null or a non-empty string path',
    });
  }

  if (!isNonEmptyString(cert.worldManifestPath)) {
    errors.push({
      code: 'INVALID_WORLD_MANIFEST_PATH',
      message: 'certification.worldManifestPath must be a non-empty string',
    });
  } else if (appName && cert.worldManifestPath !== `world-manifest.${appName}.json`) {
    errors.push({
      code: 'WORLD_MANIFEST_PATH_MISMATCH',
      message: `certification.worldManifestPath '${cert.worldManifestPath}' must match 'world-manifest.${appName}.json'`,
    });
  }

  if (!isNonEmptyString(cert.regressionSuiteName)) {
    errors.push({
      code: 'INVALID_REGRESSION_SUITE_NAME',
      message: 'certification.regressionSuiteName must be a non-empty string',
    });
  }

  if (typeof cert.uiRegressionEnabled !== 'boolean') {
    errors.push({
      code: 'INVALID_UI_REGRESSION_ENABLED',
      message: 'certification.uiRegressionEnabled must be a boolean',
    });
  }

  return { passed: errors.length === 0, errors };
}

/**
 * Pure validator for a parsed `world-manifest.template.json` (or emitted layer manifest).
 */
export function validateWorldManifest(
  manifest,
  { expectedAppSlug = null, rejectAllZeroSha = false } = {},
) {
  const errors = [];
  if (!isPlainObject(manifest)) {
    return {
      passed: false,
      errors: [{ code: 'INVALID_MANIFEST', message: 'World manifest must be a JSON object' }],
    };
  }

  const layer = manifest.layer;
  if (!isPlainObject(layer)) {
    errors.push({
      code: 'MISSING_LAYER',
      message: 'World manifest layer must be a JSON object',
    });
    return { passed: false, errors };
  }

  if (typeof layer.appSlug !== 'string' || !APP_SLUG_RE.test(layer.appSlug)) {
    errors.push({
      code: 'INVALID_APP_SLUG',
      message: `layer.appSlug '${layer.appSlug ?? ''}' must be a canonical lowercase slug matching ${APP_SLUG_RE.source}`,
    });
  } else if (expectedAppSlug !== null && layer.appSlug !== expectedAppSlug) {
    errors.push({
      code: 'APP_SLUG_MISMATCH',
      message: `layer.appSlug '${layer.appSlug}' does not match expected mj-app.json name '${expectedAppSlug}'`,
    });
  }

  if (!isNonEmptyString(layer.version)) {
    errors.push({
      code: 'INVALID_VERSION',
      message: 'layer.version must be a non-empty string',
    });
  }

  if (typeof layer.gitSha !== 'string' || !GIT_SHA_RE.test(layer.gitSha)) {
    errors.push({
      code: 'INVALID_GIT_SHA',
      message: `layer.gitSha '${layer.gitSha ?? ''}' must be a strict 40-character hexadecimal git commit SHA matching ${GIT_SHA_RE.source}`,
    });
  } else if (rejectAllZeroSha && layer.gitSha === ALL_ZERO_GIT_SHA) {
    errors.push({
      code: 'PLACEHOLDER_GIT_SHA',
      message: `layer.gitSha '${layer.gitSha}' is the all-zero template placeholder; emit a real 40-hex commit SHA`,
    });
  }

  if (typeof layer.hasNewCommitsSincePriorEdge !== 'boolean') {
    errors.push({
      code: 'INVALID_HAS_NEW_COMMITS',
      message: 'layer.hasNewCommitsSincePriorEdge must be a boolean',
    });
  }

  if (!Array.isArray(layer.dependsOn) || !layer.dependsOn.every((dep) => typeof dep === 'string' && APP_SLUG_RE.test(dep))) {
    errors.push({
      code: 'INVALID_DEPENDS_ON',
      message: `layer.dependsOn must be an array of canonical lowercase slugs matching ${APP_SLUG_RE.source}`,
    });
  }

  if (typeof layer.appSlug === 'string' && APP_SLUG_RE.test(layer.appSlug)) {
    const cannotAccess = manifest.securityExpectations?.rlsTenantB?.cannotAccessRecords;
    if (Array.isArray(cannotAccess)) {
      for (const entry of cannotAccess) {
        if (typeof entry !== 'string') continue;
        WORLD_TEMPLATE_REF_RE.lastIndex = 0;
        let match;
        while ((match = WORLD_TEMPLATE_REF_RE.exec(entry)) !== null) {
          if (match[1] !== layer.appSlug) {
            errors.push({
              code: 'WORLD_NAMESPACE_MISMATCH',
              message: `World template reference '${entry}' uses namespace '${match[1]}', expected '${layer.appSlug}'`,
            });
          }
        }
      }
    }
  }

  return { passed: errors.length === 0, errors };
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

/**
 * Validates `mj-app.json` and `world-manifest.template.json` in a repository root.
 */
export function checkWorldManifestContract({
  rootDir = process.cwd(),
  manifestPath = null,
  appManifestPath = null,
  rejectAllZeroSha = false,
  requireCertification = false,
} = {}) {
  const absRoot = resolve(rootDir);
  const absAppManifest = appManifestPath ? resolve(appManifestPath) : join(absRoot, 'mj-app.json');
  const absManifest = manifestPath ? resolve(manifestPath) : join(absRoot, 'world-manifest.template.json');

  const errors = [];
  let expectedAppSlug = null;

  if (existsSync(absAppManifest)) {
    let appManifest;
    try {
      appManifest = readJson(absAppManifest);
    } catch (err) {
      errors.push({
        code: 'APP_MANIFEST_PARSE_ERROR',
        message: `${absAppManifest}: failed to parse JSON (${err.message})`,
      });
    }
    if (appManifest !== undefined) {
      if (isPlainObject(appManifest) && isNonEmptyString(appManifest.name)) {
        expectedAppSlug = appManifest.name;
      }
      const certResult = validateCertificationBlock(appManifest, { requireBlock: requireCertification });
      errors.push(...certResult.errors);
    }
  } else if (appManifestPath) {
    errors.push({
      code: 'APP_MANIFEST_MISSING',
      message: `Specified app manifest not found: ${absAppManifest}`,
    });
  }

  if (existsSync(absManifest)) {
    let manifest;
    try {
      manifest = readJson(absManifest);
    } catch (err) {
      errors.push({
        code: 'MANIFEST_PARSE_ERROR',
        message: `${absManifest}: failed to parse JSON (${err.message})`,
      });
    }
    if (manifest !== undefined) {
      const wmResult = validateWorldManifest(manifest, {
        expectedAppSlug,
        rejectAllZeroSha,
      });
      errors.push(...wmResult.errors);
    }
  } else if (manifestPath) {
    errors.push({
      code: 'MANIFEST_MISSING',
      message: `Specified world manifest not found: ${absManifest}`,
    });
  }

  return {
    passed: errors.length === 0,
    errors,
    expectedAppSlug,
    checkedManifest: existsSync(absManifest),
    checkedAppManifest: existsSync(absAppManifest),
  };
}

function parseCliArgs(argv) {
  let rootDir = null;
  let manifestPath = null;
  let appManifestPath = null;
  let rejectAllZeroSha = false;
  let requireCertification = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--reject-zero-sha') {
      rejectAllZeroSha = true;
    } else if (arg === '--require-certification') {
      requireCertification = true;
    } else if (arg === '--root') {
      const next = argv[++i];
      if (!next) throw new Error('Missing value for --root');
      rootDir = next;
    } else if (arg.startsWith('--root=')) {
      rootDir = arg.slice('--root='.length);
      if (!rootDir) throw new Error('Missing value for --root');
    } else if (arg === '--manifest') {
      const next = argv[++i];
      if (!next) throw new Error('Missing value for --manifest');
      manifestPath = next;
    } else if (arg.startsWith('--manifest=')) {
      manifestPath = arg.slice('--manifest='.length);
      if (!manifestPath) throw new Error('Missing value for --manifest');
    } else if (arg === '--app-manifest') {
      const next = argv[++i];
      if (!next) throw new Error('Missing value for --app-manifest');
      appManifestPath = next;
    } else if (arg.startsWith('--app-manifest=')) {
      appManifestPath = arg.slice('--app-manifest='.length);
      if (!appManifestPath) throw new Error('Missing value for --app-manifest');
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node ./.github/scripts/validate-world-manifest.mjs [--root <dir>] [--manifest <file>] [--app-manifest <file>] [--reject-zero-sha] [--require-certification]',
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    rootDir: rootDir ?? process.cwd(),
    manifestPath,
    appManifestPath,
    rejectAllZeroSha,
    requireCertification,
  };
}

function main() {
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`${RED}✗ ${err.message}${NC}`);
    process.exit(2);
  }

  const result = checkWorldManifestContract(opts);
  if (!result.passed) {
    console.error(`${RED}✗ World manifest validation failed (${result.errors.length} issue(s)):${NC}`);
    for (const err of result.errors) {
      console.error(`  ${YELLOW}[${err.code}]${NC} ${err.message}`);
    }
    process.exit(1);
  }

  const slugNote = result.expectedAppSlug ? ` for '${result.expectedAppSlug}'` : '';
  console.log(`${GREEN}✓ World manifest & certification contract passed${slugNote}${NC}`);
}

const isEntry = () => {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};

if (isEntry()) {
  main();
}
