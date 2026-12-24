#!/usr/bin/env node
/**
 * validate-world-manifest.mjs
 *
 * Validates the OpenApp Release Fortress world-manifest contract (conforming to
 * MemberJunction's PascalCase WorldManifest v1 schema) and the canonical
 * `certification` block in `mj-app.json` (zero external deps).
 *
 * Enforces:
 *   1. Strict canonical lowercase `AppSlug` matching /^[a-z0-9]+(?:-[a-z0-9]+)*$/
 *      on `Layer.AppSlug`, `Layers[].AppSlug`, `Identities.*.AppSlug`,
 *      `Records.*.AppSlug`, and every `DependsOn[]` entry.
 *   2. Exact `Layer.AppSlug === mj-app.json.name` equality (never stripped of
 *      a leading `mj-` prefix).
 *   3. Strict 40-character hexadecimal `Layer.GitSha` matching /^[0-9a-fA-F]{40}$/
 *      (rejects placeholders such as "HEAD", "<GIT_SHA>", short SHAs, non-hex).
 *      Pass `--reject-zero-sha` for live emitted manifests to reject all-zero SHAs.
 *   4. Full MJ WorldManifest v1 structural conformance: `SchemaVersion: 1`,
 *      `Layer`, `Identities` (valid non-nil RFC-4122 UUID `UserId`), `Records`
 *      (valid non-nil RFC-4122 UUID `Id` for canonical non-scratch records;
 *      non-empty string when `Scratch` is `true`), `SecurityExpectations[]`,
 *      `UiCoverageMap[]`, optional `Layers[]`, and ISO-8601 `GeneratedAt`.
 *   5. `{{world.*}}` template references across tests (and manifest strings)
 *      use only MJ's supported top-level namespaces (`identities`, `records`,
 *      `layer`, `schemaVersion`, `generatedAt`) and reference existing keys in
 *      `Records` / `Identities`.
 *   6. Canonical `mj-app.json` `certification` block shape:
 *      - `suiteNames`: non-empty array; when `testMetadataDirs` is declared,
 *        every suite name must match a shipped `MJ: Test Suites` record.
 *      - `worldSeedScript`: declared (`null` or non-empty path string).
 *      - `worldManifestPath`: declared (`null` or `world-manifest.<appSlug>.json`);
 *        any non-null path must either exist on disk or be produced by a
 *        declared `worldSeedScript`.
 *      - `uiRegressionEnabled`: boolean.
 *      - `regressionSuiteName`: declared; must be `null` when
 *        `uiRegressionEnabled` is `false` and a non-empty string when `true`.
 *
 * Usage:
 *   node ./.github/scripts/validate-world-manifest.mjs
 *   node ./.github/scripts/validate-world-manifest.mjs --root <dir>
 *   node ./.github/scripts/validate-world-manifest.mjs --manifest <file> --app-manifest <file>
 *   node ./.github/scripts/validate-world-manifest.mjs --reject-zero-sha
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RED = '\x1b[0;31m';
const YELLOW = '\x1b[0;33m';
const GREEN = '\x1b[0;32m';
const NC = '\x1b[0m';

export const WORLD_MANIFEST_SCHEMA_VERSION = 1;
export const APP_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const GIT_SHA_RE = /^[0-9a-fA-F]{40}$/;
export const NIL_UUID = '00000000-0000-0000-0000-000000000000';
export const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/;
export const ALL_ZERO_GIT_SHA = '0000000000000000000000000000000000000000';
export const ALLOWED_WORLD_NAMESPACES = new Set([
  'identities',
  'records',
  'layer',
  'schemaversion',
  'generatedat',
]);
const VALID_SECURITY_OPERATIONS = new Set(['read', 'create', 'update', 'delete', 'execute']);
const VALID_SECURITY_EXPECTS = new Set(['allow', 'deny']);
const WORLD_TEMPLATE_REF_RE = /\{\{\s*world\.([A-Za-z0-9_.-]+)\s*\}\}/g;
const TEST_SCAN_DIRS = [
  'metadata-optional/integration-test',
  'metadata-optional/regression-test',
  'metadata/tests',
];

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

export function isValidNonNilRfc4122Uuid(value) {
  return typeof value === 'string' && value !== NIL_UUID && UUID_RE.test(value);
}

function getCaseInsensitiveProp(obj, key) {
  if (Object.prototype.hasOwnProperty.call(obj, key)) {
    return obj[key];
  }
  const lower = key.toLowerCase();
  const matched = Object.keys(obj).find((k) => k.toLowerCase() === lower);
  return matched !== undefined ? obj[matched] : undefined;
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function walkDirs(dirPath) {
  const dirs = [];
  if (!existsSync(dirPath)) return dirs;
  dirs.push(dirPath);
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name === '.git') continue;
    dirs.push(...walkDirs(join(dirPath, entry.name)));
  }
  return dirs;
}

function walkJsonFiles(dirPath) {
  const files = [];
  if (!existsSync(dirPath)) return files;
  const entries = readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkJsonFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.json') && entry.name !== '.mj-sync.json') {
      files.push(full);
    }
  }
  return files;
}

function resolveDottedKeyExists(map, segments) {
  if (!isPlainObject(map)) return false;
  const full = segments.join('.');
  const prefixed = `world.${full}`;
  if (Object.prototype.hasOwnProperty.call(map, prefixed) || Object.prototype.hasOwnProperty.call(map, full)) {
    return true;
  }
  for (let len = segments.length - 1; len >= 1; len--) {
    const candidate = segments.slice(0, len).join('.');
    const prefixedCandidate = `world.${candidate}`;
    const keyToUse = Object.prototype.hasOwnProperty.call(map, prefixedCandidate)
      ? prefixedCandidate
      : Object.prototype.hasOwnProperty.call(map, candidate)
        ? candidate
        : undefined;
    if (keyToUse !== undefined) {
      let current = map[keyToUse];
      for (const prop of segments.slice(len)) {
        if (!isPlainObject(current)) {
          return false;
        }
        current = getCaseInsensitiveProp(current, prop);
      }
      return current !== undefined;
    }
  }
  return false;
}

/**
 * Validates `{{world.<path>}}` template references inside a text string against
 * MJ's supported top-level namespaces and (when provided) a parsed WorldManifest.
 */
export function validateWorldTemplateRefs(text, manifest = null, sourceLabel = 'template') {
  const errors = [];
  if (typeof text !== 'string' || !text.includes('world.')) {
    return errors;
  }
  WORLD_TEMPLATE_REF_RE.lastIndex = 0;
  let match;
  while ((match = WORLD_TEMPLATE_REF_RE.exec(text)) !== null) {
    const rawMatch = match[0];
    const dottedPath = match[1];
    const segments = dottedPath.split('.').filter((s) => s.length > 0);
    if (segments.length === 0) continue;
    const head = segments[0].toLowerCase();
    const rest = segments.slice(1);

    if (!ALLOWED_WORLD_NAMESPACES.has(head)) {
      errors.push({
        code: 'INVALID_WORLD_NAMESPACE',
        message: `${sourceLabel}: '${rawMatch}' uses unsupported top-level namespace '${segments[0]}' (supported: identities, records, layer, schemaVersion, generatedAt). Put app slugs after 'records.' (e.g. '{{world.records.<appSlug>.<key>}}').`,
      });
      continue;
    }

    if (head === 'records' && rest.length === 0) {
      errors.push({
        code: 'INVALID_WORLD_REF',
        message: `${sourceLabel}: '${rawMatch}' must include a record key after 'world.records.'`,
      });
      continue;
    }
    if (head === 'identities' && rest.length === 0) {
      errors.push({
        code: 'INVALID_WORLD_REF',
        message: `${sourceLabel}: '${rawMatch}' must include an identity key after 'world.identities.'`,
      });
      continue;
    }

    if (manifest && isPlainObject(manifest)) {
      if (head === 'records' && !resolveDottedKeyExists(manifest.Records, rest)) {
        errors.push({
          code: 'UNKNOWN_WORLD_RECORD_KEY',
          message: `${sourceLabel}: '${rawMatch}' does not match any key in manifest Records`,
        });
      } else if (head === 'identities' && !resolveDottedKeyExists(manifest.Identities, rest)) {
        errors.push({
          code: 'UNKNOWN_WORLD_IDENTITY_KEY',
          message: `${sourceLabel}: '${rawMatch}' does not match any key in manifest Identities`,
        });
      }
    }
  }
  return errors;
}

/**
 * Collects shipped `MJ: Test Suites` record names from metadata directories
 * (any directory containing `.mj-sync.json` with `entity === 'MJ: Test Suites'`).
 */
export function collectDeclaredTestSuiteNames(absRoot, searchDirs = []) {
  const names = new Set();
  const visitedDirs = new Set();
  for (const relDir of searchDirs) {
    const absSearch = resolve(absRoot, relDir);
    for (const dir of walkDirs(absSearch)) {
      if (visitedDirs.has(dir)) continue;
      visitedDirs.add(dir);
      const syncPath = join(dir, '.mj-sync.json');
      if (!existsSync(syncPath)) continue;
      let syncCfg;
      try {
        syncCfg = readJson(syncPath);
      } catch {
        continue;
      }
      if (!isPlainObject(syncCfg) || syncCfg.entity !== 'MJ: Test Suites') continue;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.json') || entry.name === '.mj-sync.json') continue;
        try {
          const parsed = readJson(join(dir, entry.name));
          const items = Array.isArray(parsed) ? parsed : [parsed];
          for (const rec of items) {
            const suiteName = isPlainObject(rec?.fields) ? rec.fields.Name : rec?.Name;
            if (isNonEmptyString(suiteName)) {
              names.add(suiteName.trim());
            }
          }
        } catch {
          // Malformed JSON is reported separately by metadata tooling.
        }
      }
    }
  }
  return names;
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

  if ('testMetadataDirs' in cert) {
    if (
      !Array.isArray(cert.testMetadataDirs) ||
      cert.testMetadataDirs.length === 0 ||
      !cert.testMetadataDirs.every(isNonEmptyString)
    ) {
      errors.push({
        code: 'INVALID_TEST_METADATA_DIRS',
        message: 'certification.testMetadataDirs must be a non-empty array of non-empty directory strings when declared',
      });
    }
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

  if (!('worldManifestPath' in cert)) {
    errors.push({
      code: 'MISSING_WORLD_MANIFEST_PATH',
      message: 'certification.worldManifestPath must be declared (world-manifest.<appSlug>.json or null)',
    });
  } else if (cert.worldManifestPath !== null) {
    if (!isNonEmptyString(cert.worldManifestPath)) {
      errors.push({
        code: 'INVALID_WORLD_MANIFEST_PATH',
        message: 'certification.worldManifestPath must be null or a non-empty string',
      });
    } else if (appName && cert.worldManifestPath !== `world-manifest.${appName}.json`) {
      errors.push({
        code: 'WORLD_MANIFEST_PATH_MISMATCH',
        message: `certification.worldManifestPath '${cert.worldManifestPath}' must match 'world-manifest.${appName}.json'`,
      });
    }
  }

  if (typeof cert.uiRegressionEnabled !== 'boolean') {
    errors.push({
      code: 'INVALID_UI_REGRESSION_ENABLED',
      message: 'certification.uiRegressionEnabled must be a boolean',
    });
  }

  if (!('regressionSuiteName' in cert)) {
    errors.push({
      code: 'MISSING_REGRESSION_SUITE_NAME',
      message: 'certification.regressionSuiteName must be declared (non-empty string when enabled, null when disabled)',
    });
  } else if (cert.uiRegressionEnabled === true) {
    if (!isNonEmptyString(cert.regressionSuiteName)) {
      errors.push({
        code: 'INVALID_REGRESSION_SUITE_NAME',
        message: 'certification.regressionSuiteName must be a non-empty string when uiRegressionEnabled is true',
      });
    }
  } else if (cert.uiRegressionEnabled === false && cert.regressionSuiteName !== null) {
    errors.push({
      code: 'REGRESSION_SUITE_MUST_BE_NULL_WHEN_DISABLED',
      message: `certification.regressionSuiteName must be null when uiRegressionEnabled is false (got ${JSON.stringify(cert.regressionSuiteName)}); MJ plans a ui-regression step whenever regressionSuiteName is set`,
    });
  } else if (cert.regressionSuiteName !== null && !isNonEmptyString(cert.regressionSuiteName)) {
    errors.push({
      code: 'INVALID_REGRESSION_SUITE_NAME',
      message: 'certification.regressionSuiteName must be null or a non-empty string',
    });
  }

  return { passed: errors.length === 0, errors };
}

function validateLayer(layer, label, errors, { expectedAppSlug = null, rejectAllZeroSha = false } = {}) {
  if (!isPlainObject(layer)) {
    errors.push({
      code: 'MISSING_LAYER',
      message: `World manifest ${label} must be a JSON object`,
    });
    return;
  }

  if (typeof layer.AppSlug !== 'string' || !APP_SLUG_RE.test(layer.AppSlug)) {
    errors.push({
      code: 'INVALID_APP_SLUG',
      message: `${label}.AppSlug '${layer.AppSlug ?? ''}' must be a canonical lowercase slug matching ${APP_SLUG_RE.source}`,
    });
  } else if (expectedAppSlug !== null && layer.AppSlug !== expectedAppSlug) {
    errors.push({
      code: 'APP_SLUG_MISMATCH',
      message: `${label}.AppSlug '${layer.AppSlug}' does not match expected mj-app.json name '${expectedAppSlug}'`,
    });
  }

  if (!isNonEmptyString(layer.Version)) {
    errors.push({
      code: 'INVALID_VERSION',
      message: `${label}.Version must be a non-empty string`,
    });
  }

  if (typeof layer.GitSha !== 'string' || !GIT_SHA_RE.test(layer.GitSha)) {
    errors.push({
      code: 'INVALID_GIT_SHA',
      message: `${label}.GitSha '${layer.GitSha ?? ''}' must be a strict 40-character hexadecimal git commit SHA matching ${GIT_SHA_RE.source}`,
    });
  } else if (rejectAllZeroSha && layer.GitSha === ALL_ZERO_GIT_SHA) {
    errors.push({
      code: 'PLACEHOLDER_GIT_SHA',
      message: `${label}.GitSha '${layer.GitSha}' is the all-zero template placeholder; emit a real 40-hex commit SHA`,
    });
  }

  if (typeof layer.HasNewCommitsSincePriorEdge !== 'boolean') {
    errors.push({
      code: 'INVALID_HAS_NEW_COMMITS',
      message: `${label}.HasNewCommitsSincePriorEdge must be a boolean`,
    });
  }

  if (
    !Array.isArray(layer.DependsOn) ||
    !layer.DependsOn.every((dep) => typeof dep === 'string' && APP_SLUG_RE.test(dep))
  ) {
    errors.push({
      code: 'INVALID_DEPENDS_ON',
      message: `${label}.DependsOn must be an array of canonical lowercase slugs matching ${APP_SLUG_RE.source}`,
    });
  }
}

/**
 * Pure validator for a parsed `world-manifest.template.json` (or emitted layer manifest)
 * conforming to MJ's PascalCase `WorldManifest` v1 schema.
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

  if (manifest.SchemaVersion !== WORLD_MANIFEST_SCHEMA_VERSION) {
    errors.push({
      code: 'INVALID_SCHEMA_VERSION',
      message: `SchemaVersion must be ${WORLD_MANIFEST_SCHEMA_VERSION}`,
    });
  }

  validateLayer(manifest.Layer, 'Layer', errors, { expectedAppSlug, rejectAllZeroSha });

  if (!isPlainObject(manifest.Identities)) {
    errors.push({
      code: 'INVALID_IDENTITIES',
      message: 'Identities must be a JSON object',
    });
  } else {
    for (const [key, entry] of Object.entries(manifest.Identities)) {
      const prefix = `Identities.${key}`;
      if (!isPlainObject(entry)) {
        errors.push({ code: 'INVALID_IDENTITIES', message: `${prefix} must be an object` });
        continue;
      }
      if (!isNonEmptyString(entry.UserId) || !isValidNonNilRfc4122Uuid(entry.UserId)) {
        errors.push({
          code: 'INVALID_IDENTITY_USER_ID',
          message: `${prefix}.UserId must be a valid non-nil RFC-4122 UUID`,
        });
      }
      if (!isNonEmptyString(entry.Email)) {
        errors.push({ code: 'INVALID_IDENTITY_EMAIL', message: `${prefix}.Email must be a non-empty string` });
      }
      if (typeof entry.AppSlug !== 'string' || !APP_SLUG_RE.test(entry.AppSlug)) {
        errors.push({
          code: 'INVALID_APP_SLUG',
          message: `${prefix}.AppSlug '${entry.AppSlug ?? ''}' must be a canonical lowercase slug matching ${APP_SLUG_RE.source}`,
        });
      }
      if (
        entry.RoleNames !== undefined &&
        (!Array.isArray(entry.RoleNames) || !entry.RoleNames.every(isNonEmptyString))
      ) {
        errors.push({ code: 'INVALID_IDENTITY_ROLES', message: `${prefix}.RoleNames must be an array of non-empty strings` });
      }
      if (entry.TenantKey !== undefined && typeof entry.TenantKey !== 'string') {
        errors.push({ code: 'INVALID_IDENTITY_TENANT_KEY', message: `${prefix}.TenantKey must be a string` });
      }
      if (entry.Description !== undefined && typeof entry.Description !== 'string') {
        errors.push({ code: 'INVALID_IDENTITY_DESCRIPTION', message: `${prefix}.Description must be a string` });
      }
    }
  }

  if (!isPlainObject(manifest.Records)) {
    errors.push({
      code: 'INVALID_RECORDS',
      message: 'Records must be a JSON object',
    });
  } else {
    for (const [key, entry] of Object.entries(manifest.Records)) {
      const prefix = `Records.${key}`;
      if (!isPlainObject(entry)) {
        errors.push({ code: 'INVALID_RECORDS', message: `${prefix} must be an object` });
        continue;
      }
      if (!isNonEmptyString(entry.Entity)) {
        errors.push({ code: 'INVALID_RECORD_ENTITY', message: `${prefix}.Entity must be a non-empty string` });
      }
      const isScratch = entry.Scratch === true;
      if (entry.Scratch !== undefined && typeof entry.Scratch !== 'boolean') {
        errors.push({ code: 'INVALID_RECORD_SCRATCH', message: `${prefix}.Scratch must be a boolean` });
      }
      if (isScratch) {
        if (!isNonEmptyString(entry.Id)) {
          errors.push({
            code: 'INVALID_RECORD_ID',
            message: `${prefix}.Id must be a non-empty string`,
          });
        }
      } else if (!isNonEmptyString(entry.Id) || !isValidNonNilRfc4122Uuid(entry.Id)) {
        errors.push({
          code: 'INVALID_RECORD_ID',
          message: `${prefix}.Id must be a valid non-nil RFC-4122 UUID for canonical (non-scratch) records`,
        });
      }
      if (typeof entry.AppSlug !== 'string' || !APP_SLUG_RE.test(entry.AppSlug)) {
        errors.push({
          code: 'INVALID_APP_SLUG',
          message: `${prefix}.AppSlug '${entry.AppSlug ?? ''}' must be a canonical lowercase slug matching ${APP_SLUG_RE.source}`,
        });
      }
      if (entry.CreatedByTestId !== undefined && !isNonEmptyString(entry.CreatedByTestId)) {
        errors.push({ code: 'INVALID_RECORD_TEST_ID', message: `${prefix}.CreatedByTestId must be a non-empty string` });
      }
      if (entry.KeyFields !== undefined) {
        if (!isPlainObject(entry.KeyFields)) {
          errors.push({ code: 'INVALID_RECORD_KEY_FIELDS', message: `${prefix}.KeyFields must be an object` });
        } else {
          for (const [fk, fv] of Object.entries(entry.KeyFields)) {
            const t = typeof fv;
            if (fv !== null && t !== 'string' && t !== 'number' && t !== 'boolean') {
              errors.push({
                code: 'INVALID_RECORD_KEY_FIELDS',
                message: `${prefix}.KeyFields.${fk} must be a string, number, boolean, or null`,
              });
            }
          }
        }
      }
    }
  }

  if (!Array.isArray(manifest.SecurityExpectations)) {
    errors.push({
      code: 'INVALID_SECURITY_EXPECTATIONS',
      message: 'SecurityExpectations must be an array',
    });
  } else {
    manifest.SecurityExpectations.forEach((item, index) => {
      const prefix = `SecurityExpectations[${index}]`;
      if (!isPlainObject(item)) {
        errors.push({ code: 'INVALID_SECURITY_EXPECTATIONS', message: `${prefix} must be an object` });
        return;
      }
      if (!isNonEmptyString(item.Identity)) {
        errors.push({ code: 'INVALID_SECURITY_EXPECTATIONS', message: `${prefix}.Identity must be a non-empty string` });
      }
      if (!isNonEmptyString(item.Entity)) {
        errors.push({ code: 'INVALID_SECURITY_EXPECTATIONS', message: `${prefix}.Entity must be a non-empty string` });
      }
      if (item.Field !== undefined && !isNonEmptyString(item.Field)) {
        errors.push({ code: 'INVALID_SECURITY_EXPECTATIONS', message: `${prefix}.Field must be a non-empty string` });
      }
      if (typeof item.Operation !== 'string' || !VALID_SECURITY_OPERATIONS.has(item.Operation)) {
        errors.push({
          code: 'INVALID_SECURITY_EXPECTATIONS',
          message: `${prefix}.Operation must be one of: ${[...VALID_SECURITY_OPERATIONS].join(', ')}`,
        });
      }
      if (typeof item.Expect !== 'string' || !VALID_SECURITY_EXPECTS.has(item.Expect)) {
        errors.push({
          code: 'INVALID_SECURITY_EXPECTATIONS',
          message: `${prefix}.Expect must be 'allow' or 'deny'`,
        });
      }
    });
  }

  if (!Array.isArray(manifest.UiCoverageMap)) {
    errors.push({
      code: 'INVALID_UI_COVERAGE_MAP',
      message: 'UiCoverageMap must be an array',
    });
  } else {
    manifest.UiCoverageMap.forEach((item, index) => {
      const prefix = `UiCoverageMap[${index}]`;
      if (!isPlainObject(item)) {
        errors.push({ code: 'INVALID_UI_COVERAGE_MAP', message: `${prefix} must be an object` });
        return;
      }
      if (!isNonEmptyString(item.AppName)) {
        errors.push({ code: 'INVALID_UI_COVERAGE_MAP', message: `${prefix}.AppName must be a non-empty string` });
      }
      if (item.DashboardOrResource !== undefined && !isNonEmptyString(item.DashboardOrResource)) {
        errors.push({
          code: 'INVALID_UI_COVERAGE_MAP',
          message: `${prefix}.DashboardOrResource must be a non-empty string`,
        });
      }
      if (!Array.isArray(item.RequiredTestIds) || !item.RequiredTestIds.every(isNonEmptyString)) {
        errors.push({
          code: 'INVALID_UI_COVERAGE_MAP',
          message: `${prefix}.RequiredTestIds must be an array of non-empty strings`,
        });
      }
    });
  }

  if (manifest.Layers !== undefined) {
    if (!Array.isArray(manifest.Layers)) {
      errors.push({ code: 'INVALID_LAYERS', message: 'Layers must be an array when present' });
    } else {
      manifest.Layers.forEach((layer, idx) => {
        validateLayer(layer, `Layers[${idx}]`, errors, { rejectAllZeroSha });
      });
    }
  }

  if (!isNonEmptyString(manifest.GeneratedAt) || Number.isNaN(Date.parse(manifest.GeneratedAt))) {
    errors.push({
      code: 'INVALID_GENERATED_AT',
      message: 'GeneratedAt must be a valid ISO-8601 timestamp string',
    });
  }

  return { passed: errors.length === 0, errors };
}

/**
 * Validates `mj-app.json`, `world-manifest.template.json`, declared manifest
 * source, declared suites, and `{{world.*}}` references in a repository root.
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
  let parsedAppManifest = null;
  let parsedManifest = null;

  if (existsSync(absAppManifest)) {
    try {
      parsedAppManifest = readJson(absAppManifest);
    } catch (err) {
      errors.push({
        code: 'APP_MANIFEST_PARSE_ERROR',
        message: `${absAppManifest}: failed to parse JSON (${err.message})`,
      });
    }
    if (parsedAppManifest !== undefined && parsedAppManifest !== null) {
      if (isPlainObject(parsedAppManifest) && isNonEmptyString(parsedAppManifest.name)) {
        expectedAppSlug = parsedAppManifest.name;
      }
      const certResult = validateCertificationBlock(parsedAppManifest, { requireBlock: requireCertification });
      errors.push(...certResult.errors);

      // F-1: Any non-null worldManifestPath must exist on disk or be produced by a declared worldSeedScript.
      const cert = parsedAppManifest?.certification;
      if (isPlainObject(cert) && isNonEmptyString(cert.worldManifestPath)) {
        const declaredManifestFile = resolve(absRoot, cert.worldManifestPath);
        const hasSeedScript = isNonEmptyString(cert.worldSeedScript);
        if (!existsSync(declaredManifestFile) && !hasSeedScript) {
          errors.push({
            code: 'MISSING_WORLD_MANIFEST_SOURCE',
            message: `certification.worldManifestPath '${cert.worldManifestPath}' does not exist and certification.worldSeedScript is null; set worldManifestPath to null or ship a worldSeedScript that emits it`,
          });
        }
      }

      // F-2: Declared suiteNames must match shipped MJ: Test Suites records when testMetadataDirs is declared.
      if (
        isPlainObject(cert) &&
        Array.isArray(cert.suiteNames) &&
        cert.suiteNames.every(isNonEmptyString) &&
        Array.isArray(cert.testMetadataDirs) &&
        cert.testMetadataDirs.every(isNonEmptyString)
      ) {
        for (const relDir of cert.testMetadataDirs) {
          if (!existsSync(resolve(absRoot, relDir))) {
            errors.push({
              code: 'MISSING_TEST_METADATA_DIR',
              message: `certification.testMetadataDirs entry '${relDir}' does not exist`,
            });
          }
        }
        const searchDirs = [...cert.testMetadataDirs];
        if (existsSync(join(absRoot, 'metadata/test-suites'))) {
          searchDirs.push('metadata/test-suites');
        }
        const shippedSuites = collectDeclaredTestSuiteNames(absRoot, searchDirs);
        for (const suiteName of cert.suiteNames) {
          if (!shippedSuites.has(suiteName)) {
            errors.push({
              code: 'MISSING_DECLARED_SUITE',
              message: `certification.suiteNames entry '${suiteName}' has no matching MJ: Test Suites record in [${searchDirs.join(', ')}]`,
            });
          }
        }
      }
    }
  } else if (appManifestPath) {
    errors.push({
      code: 'APP_MANIFEST_MISSING',
      message: `Specified app manifest not found: ${absAppManifest}`,
    });
  }

  if (existsSync(absManifest)) {
    try {
      parsedManifest = readJson(absManifest);
    } catch (err) {
      errors.push({
        code: 'MANIFEST_PARSE_ERROR',
        message: `${absManifest}: failed to parse JSON (${err.message})`,
      });
    }
    if (parsedManifest !== undefined && parsedManifest !== null) {
      const wmResult = validateWorldManifest(parsedManifest, {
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

  // F-5: Validate {{world.*}} template references across shipped test JSON files.
  const scanDirs = [...TEST_SCAN_DIRS];
  const certDirs = parsedAppManifest?.certification?.testMetadataDirs;
  if (Array.isArray(certDirs)) {
    for (const d of certDirs) {
      if (isNonEmptyString(d) && !scanDirs.includes(d)) scanDirs.push(d);
    }
  }
  for (const relDir of scanDirs) {
    const absDir = resolve(absRoot, relDir);
    if (!existsSync(absDir)) continue;
    for (const jsonFile of walkJsonFiles(absDir)) {
      const relLabel = relative(absRoot, jsonFile).replace(/\\/g, '/');
      if (relLabel.split('/').includes('test-suites')) continue;
      let rawText;
      try {
        rawText = readFileSync(jsonFile, 'utf8');
      } catch {
        continue;
      }
      errors.push(...validateWorldTemplateRefs(rawText, parsedManifest, relLabel));
    }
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
