#!/usr/bin/env node
/**
 * check-test-ids.mjs
 *
 * Append-only Test ID guard for MemberJunction Open Apps (Release Fortress).
 *
 * Scans:
 *   - metadata-optional/integration-test/
 *   - metadata-optional/regression-test/
 *   - metadata/tests/
 *
 * Enforces:
 *   1. Universal test ID format: ^(?:IT|REG|EVAL)-[A-Z0-9]+-\d{4,}$
 *      (legacy T\d+ / IT\d+ allowed only with --allow-legacy or a documented
 *      Configuration.legacyAlias / Configuration.legacyId string).
 *   2. Global uniqueness across all scanned JSON files (no duplicate IDs).
 *   3. Status & retirement rule: MJ: Tests CK_Test_Status allows only
 *      'Pending', 'Active', or 'Disabled' (rejects 'Deprecated' and other
 *      illegal statuses). Retiring a test requires Status === "Disabled" (or
 *      Configuration.deprecated === true) with a non-empty
 *      Configuration.deprecatedReason (optional Configuration.supersededBy
 *      must be a valid non-empty test ID when supplied).
 *   4. Append-only immutability: rejects any record carrying mj-sync's
 *      deleteRecord directive (with or without --base). When --base <ref> is
 *      supplied, compares against <ref> and fails closed if any existing test
 *      ID was deleted, renamed, or reused. Missing scan directories pass cleanly.
 *
 * Usage:
 *   node ./.github/scripts/check-test-ids.mjs
 *   node ./.github/scripts/check-test-ids.mjs --base origin/next
 *   node ./.github/scripts/check-test-ids.mjs --root <dir> --base <ref>
 *   node ./.github/scripts/check-test-ids.mjs --allow-legacy
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RED = '\x1b[0;31m';
const YELLOW = '\x1b[0;33m';
const GREEN = '\x1b[0;32m';
const DIM = '\x1b[2m';
const NC = '\x1b[0m';

export const SCAN_DIRS = [
  'metadata-optional/integration-test',
  'metadata-optional/regression-test',
  'metadata/tests',
];

export const TEST_ID_RE = /^(?:IT|REG|EVAL)-[A-Z0-9]+-\d{4,}$/;
export const LEGACY_TEST_ID_RE = /^(?:T|IT)\d+$/;
export const LEGAL_STATUSES = new Set(['Pending', 'Active', 'Disabled']);
export const TEST_ID_NAME_SEPARATORS = [' - ', ' — ', '--', ':'];
const LEADING_TEST_ID_RE = new RegExp(
  `^([A-Za-z0-9_-]+?)(?:${TEST_ID_NAME_SEPARATORS.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')}).*$`,
);
const BASE_FATAL_ERROR_CODES = new Set([
  'UNRESOLVABLE_BASE_REF',
  'BASE_LIST_ERROR',
  'BASE_READ_ERROR',
]);
const BASE_CONTENT_ERROR_CODES = new Set([
  'INVALID_CONFIGURATION',
  'INVALID_RECORD_SHAPE',
  'BASE_JSON_PARSE_ERROR',
]);
const GIT_MAX_BUFFER = Number(process.env.MJ_GIT_MAX_BUFFER) || 64 * 1024 * 1024;
// Constructed from parts so init-template.mjs plain-text replacement does not
// rewrite the guard script itself when initializing a new app from the template.
const TEMPLATE_APP_NAME = ['mj', 'sample', 'app'].join('-');
const TEMPLATE_PLACEHOLDER_IDS = new Set([
  ['IT', 'SAMPLE', '0001'].join('-'),
  ['REG', 'SAMPLE', '0001'].join('-'),
]);

function isRecordObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseConfiguration(rawConfig, sourceLabel) {
  if (rawConfig === undefined || rawConfig === null) {
    return { config: {}, error: null };
  }
  if (isRecordObject(rawConfig)) {
    return { config: rawConfig, error: null };
  }
  if (typeof rawConfig === 'string') {
    const trimmed = rawConfig.trim();
    if (!trimmed) {
      return { config: {}, error: null };
    }
    try {
      const parsed = JSON.parse(trimmed);
      if (isRecordObject(parsed)) {
        return { config: parsed, error: null };
      }
      return {
        config: {},
        error: `${sourceLabel}: fields.Configuration JSON must be an object`,
      };
    } catch (err) {
      return {
        config: {},
        error: `${sourceLabel}: invalid JSON in fields.Configuration (${err.message})`,
      };
    }
  }
  return {
    config: {},
    error: `${sourceLabel}: fields.Configuration must be an object or JSON string`,
  };
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Derive a test ID string from an MJ: Tests metadata record.
 */
function resolveTestId(fields, config) {
  const explicit =
    nonEmptyString(config.testId) ??
    nonEmptyString(config.TestID) ??
    nonEmptyString(fields.TestID) ??
    nonEmptyString(fields.TestId) ??
    nonEmptyString(fields.ExternalID);
  if (explicit) return explicit;

  const rawName = nonEmptyString(fields.Name);
  if (!rawName) return null;

  // Support the same separator set as nameMatchesTestId (' - ', ' — ', '--', ':')
  // while preserving arbitrary bad names so format validation catches them.
  const leadingMatch = rawName.match(LEADING_TEST_ID_RE);
  return leadingMatch ? leadingMatch[1] : rawName;
}

function nameMatchesTestId(name, configTestId) {
  if (!name) return false;
  if (name === configTestId) return true;
  if (!name.startsWith(configTestId)) return false;
  const rest = name.slice(configTestId.length);
  return TEST_ID_NAME_SEPARATORS.some((sep) => rest.startsWith(sep));
}

function hasDocumentedLegacyAlias(config) {
  return Boolean(nonEmptyString(config.legacyAlias) ?? nonEmptyString(config.legacyId));
}

function isValidTestId(id, { allowLegacy = false, hasLegacyAlias = false } = {}) {
  if (TEST_ID_RE.test(id)) return true;
  if ((allowLegacy || hasLegacyAlias) && LEGACY_TEST_ID_RE.test(id)) return true;
  return false;
}

/**
 * Extract normalized test entries from a parsed JSON document.
 * Accepts either an array of MJ: Tests records or a single record object.
 */
export function extractTestRecords(parsed, filePath) {
  const records = [];
  const errors = [];

  const items = Array.isArray(parsed)
    ? parsed
    : isRecordObject(parsed)
      ? [parsed]
      : null;

  if (items === null) {
    errors.push({
      code: 'INVALID_JSON_SHAPE',
      file: filePath,
      message: `${filePath}: expected a JSON array of test records or a single test record object`,
    });
    return { records, errors };
  }

  items.forEach((item, index) => {
    const label = `${filePath}[${index}]`;
    if (!isRecordObject(item)) {
      errors.push({
        code: 'INVALID_RECORD_SHAPE',
        file: filePath,
        message: `${label}: expected a record object`,
      });
      return;
    }

    const fields = isRecordObject(item.fields) ? item.fields : item;
    const { config, error: cfgError } = parseConfiguration(fields.Configuration, label);
    if (cfgError) {
      errors.push({
        code: 'INVALID_CONFIGURATION',
        file: filePath,
        message: cfgError,
      });
    }

    const testId = resolveTestId(fields, config);
    const configTestId = nonEmptyString(config.testId);
    const name = nonEmptyString(fields.Name);
    const primaryKeyId = isRecordObject(item.primaryKey)
      ? nonEmptyString(item.primaryKey.ID)
      : nonEmptyString(item.ID);
    const status = nonEmptyString(fields.Status) ?? '';
    const deprecatedReason = nonEmptyString(config.deprecatedReason);
    const supersededBy = config.supersededBy === undefined || config.supersededBy === null
      ? null
      : typeof config.supersededBy === 'string'
        ? config.supersededBy.trim()
        : '';

    const hasDeleteRecord =
      item.deleteRecord === true ||
      (isRecordObject(item.deleteRecord) && item.deleteRecord.delete === true);

    records.push({
      file: filePath,
      index,
      label,
      testId,
      configTestId,
      name,
      primaryKeyId,
      status,
      hasDeleteRecord,
      isDeprecatedFlag: config.deprecated === true,
      deprecatedReason,
      supersededBy,
      hasSupersededByField: config.supersededBy !== undefined && config.supersededBy !== null,
      hasLegacyAlias: hasDocumentedLegacyAlias(config),
    });
  });

  return { records, errors };
}

/**
 * Recursively collect candidate JSON files inside a directory, skipping .mj-sync.json.
 */
function walkJsonFiles(dirPath) {
  const results = [];
  if (!existsSync(dirPath)) return results;

  const entries = readdirSync(dirPath, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'test-suites') continue;
    const fullPath = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkJsonFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.json') && entry.name !== '.mj-sync.json') {
      results.push(fullPath);
    }
  }
  return results;
}

function toPosix(relPath) {
  return relPath.replace(/\\/g, '/');
}

function readWorkingTreeRecords(rootDir, scanDirs = SCAN_DIRS) {
  const records = [];
  const errors = [];
  const scannedFiles = [];

  for (const dir of scanDirs) {
    const absDir = join(rootDir, dir);
    if (!existsSync(absDir)) continue;

    for (const absFile of walkJsonFiles(absDir)) {
      const relFile = toPosix(relative(rootDir, absFile));
      scannedFiles.push(relFile);
      let parsed;
      try {
        parsed = JSON.parse(readFileSync(absFile, 'utf8'));
      } catch (err) {
        errors.push({
          code: 'JSON_PARSE_ERROR',
          file: relFile,
          message: `${relFile}: failed to parse JSON (${err.message})`,
        });
        continue;
      }
      const extracted = extractTestRecords(parsed, relFile);
      records.push(...extracted.records);
      errors.push(...extracted.errors);
    }
  }

  return { records, errors, scannedFiles };
}

function readJsonFromBaseRef(rootDir, baseRef, relPath) {
  try {
    const raw = execFileSync('git', ['show', `${baseRef}:${relPath}`], {
      cwd: rootDir,
      encoding: 'utf8',
      maxBuffer: GIT_MAX_BUFFER,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function readJsonFileSafe(absPath) {
  if (!existsSync(absPath)) return null;
  try {
    return JSON.parse(readFileSync(absPath, 'utf8'));
  } catch {
    return null;
  }
}

function isTemplateInitTransition(rootDir, baseRef) {
  if (!baseRef) return false;
  const baseManifest = readJsonFromBaseRef(rootDir, baseRef, 'mj-app.json');
  const currentManifest = readJsonFileSafe(join(rootDir, 'mj-app.json'));
  const baseName = nonEmptyString(baseManifest?.name);
  const currentName = nonEmptyString(currentManifest?.name);
  return baseName === TEMPLATE_APP_NAME && currentName !== null && currentName !== TEMPLATE_APP_NAME;
}

function readBaseRefRecords(rootDir, baseRef, scanDirs = SCAN_DIRS) {
  const errors = [];
  const records = [];

  try {
    execFileSync('git', ['rev-parse', '--verify', `${baseRef}^{commit}`], {
      cwd: rootDir,
      encoding: 'utf8',
      maxBuffer: GIT_MAX_BUFFER,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    const detail = err.stderr?.toString().trim() || err.message;
    errors.push({
      code: 'UNRESOLVABLE_BASE_REF',
      file: null,
      message: `Could not resolve base ref '${baseRef}': ${detail}. Fetch the ref or pass a valid --base <ref>.`,
    });
    return { records, errors };
  }

  let listedFiles = [];
  try {
    const out = execFileSync(
      'git',
      ['ls-tree', '-z', '-r', '--name-only', baseRef, '--', ...scanDirs],
      {
        cwd: rootDir,
        encoding: 'utf8',
        maxBuffer: GIT_MAX_BUFFER,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    listedFiles = out
      .split('\0')
      .filter(
        (line) =>
          line.length > 0 &&
          line.endsWith('.json') &&
          basename(line) !== '.mj-sync.json' &&
          !line.split('/').includes('test-suites'),
      )
      .sort();
  } catch (err) {
    const detail = err.stderr?.toString().trim() || err.message;
    errors.push({
      code: 'BASE_LIST_ERROR',
      file: null,
      message: `Failed to list files at '${baseRef}': ${detail}`,
    });
    return { records, errors };
  }

  for (const relFile of listedFiles) {
    let raw;
    try {
      raw = execFileSync('git', ['show', `${baseRef}:${relFile}`], {
        cwd: rootDir,
        encoding: 'utf8',
        maxBuffer: GIT_MAX_BUFFER,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      const detail = err.stderr?.toString().trim() || err.message;
      errors.push({
        code: 'BASE_READ_ERROR',
        file: relFile,
        message: `Failed to read '${baseRef}:${relFile}': ${detail}`,
      });
      continue;
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      errors.push({
        code: 'BASE_JSON_PARSE_ERROR',
        file: relFile,
        message: `${baseRef}:${relFile}: failed to parse JSON (${err.message})`,
      });
      continue;
    }

    const extracted = extractTestRecords(parsed, relFile);
    records.push(...extracted.records);
    errors.push(...extracted.errors);
  }

  return { records, errors };
}

/**
 * Pure validator over extracted current records (and optional base records).
 */
export function validateTestRecords({
  currentRecords,
  baseRecords = null,
  allowLegacy = false,
  exemptTestIds = null,
}) {
  const errors = [];
  const byId = new Map();
  const currentByPk = new Map();

  for (const rec of currentRecords) {
    if (rec.hasDeleteRecord) {
      const idLabel = rec.testId ?? rec.primaryKeyId ?? 'unknown';
      errors.push({
        code: 'TEST_ID_DELETED',
        file: rec.file,
        ...(rec.testId ? { testId: rec.testId } : {}),
        message: `${rec.label}: record '${idLabel}' uses mj-sync deleteRecord directive. Test IDs are append-only — remove deleteRecord and retire the test with Status: "Disabled" and Configuration.deprecatedReason (plus optional Configuration.supersededBy) instead.`,
      });
    }

    if (!rec.testId) {
      if (!rec.hasDeleteRecord) {
        errors.push({
          code: 'MISSING_TEST_ID',
          file: rec.file,
          message: `${rec.label}: missing test ID (expected fields.Configuration.testId or fields.Name)`,
        });
      }
      continue;
    }

    if (!isValidTestId(rec.testId, { allowLegacy, hasLegacyAlias: rec.hasLegacyAlias })) {
      errors.push({
        code: 'INVALID_TEST_ID_FORMAT',
        file: rec.file,
        testId: rec.testId,
        message: `${rec.label}: invalid test ID '${rec.testId}' (expected ^(?:IT|REG|EVAL)-[A-Z0-9]+-\\d{4,}$, or legacy T\\d+/IT\\d+ with --allow-legacy or Configuration.legacyAlias)`,
      });
    }

    if (rec.configTestId && !nameMatchesTestId(rec.name, rec.configTestId)) {
      errors.push({
        code: 'TEST_ID_NAME_MISMATCH',
        file: rec.file,
        testId: rec.configTestId,
        message: `${rec.label}: fields.Name '${rec.name ?? ''}' does not match Configuration.testId '${rec.configTestId}' (must equal it or start with it followed by ' - ', ' — ', '--', or ':')`,
      });
    }

    const list = byId.get(rec.testId) ?? [];
    list.push(rec);
    byId.set(rec.testId, list);

    if (rec.primaryKeyId) {
      currentByPk.set(rec.primaryKeyId.toUpperCase(), rec);
    }

    if (rec.status !== '' && !LEGAL_STATUSES.has(rec.status)) {
      errors.push({
        code: 'INVALID_STATUS',
        file: rec.file,
        testId: rec.testId,
        message: `${rec.label}: invalid Status '${rec.status}' on '${rec.testId}'. MJ: Tests CK_Test_Status allows only 'Pending', 'Active', or 'Disabled'. Retire obsolete tests with Status: "Disabled" and a non-empty Configuration.deprecatedReason.`,
      });
    }

    if (rec.status === 'Disabled' || rec.isDeprecatedFlag) {
      if (!rec.deprecatedReason) {
        errors.push({
          code: 'DEPRECATED_MISSING_REASON',
          file: rec.file,
          testId: rec.testId,
          message: `${rec.label}: retired/disabled test '${rec.testId}' (Status: "${rec.status || 'Active'}") must provide a non-empty Configuration.deprecatedReason`,
        });
      }
      if (rec.hasSupersededByField) {
        if (!rec.supersededBy) {
          errors.push({
            code: 'INVALID_SUPERSEDED_BY',
            file: rec.file,
            testId: rec.testId,
            message: `${rec.label}: Configuration.supersededBy on '${rec.testId}' must be a non-empty test ID when provided`,
          });
        } else if (!isValidTestId(rec.supersededBy, { allowLegacy, hasLegacyAlias: false })) {
          errors.push({
            code: 'INVALID_SUPERSEDED_BY',
            file: rec.file,
            testId: rec.testId,
            message: `${rec.label}: Configuration.supersededBy '${rec.supersededBy}' on '${rec.testId}' does not match ^(?:IT|REG|EVAL)-[A-Z0-9]+-\\d{4,}$`,
          });
        }
      }
    }
  }

  for (const [testId, entries] of byId.entries()) {
    if (entries.length > 1) {
      const locations = entries.map((e) => e.label).join(', ');
      errors.push({
        code: 'DUPLICATE_TEST_ID',
        file: entries[0].file,
        testId,
        message: `Duplicate test ID '${testId}' found in: ${locations}`,
      });
    }
  }

  if (Array.isArray(baseRecords)) {
    const seenBaseIds = new Set();
    for (const baseRec of baseRecords) {
      if (!baseRec.testId || seenBaseIds.has(baseRec.testId)) continue;
      seenBaseIds.add(baseRec.testId);

      if (exemptTestIds?.has(baseRec.testId)) continue;

      if (byId.has(baseRec.testId)) {
        if (baseRec.primaryKeyId) {
          const basePk = baseRec.primaryKeyId.toUpperCase();
          for (const currRec of byId.get(baseRec.testId)) {
            if (currRec.primaryKeyId && currRec.primaryKeyId.toUpperCase() !== basePk) {
              errors.push({
                code: 'TEST_ID_REUSED',
                file: currRec.file,
                testId: baseRec.testId,
                message: `Test ID '${baseRec.testId}' (from base ${baseRec.file}, ID '${baseRec.primaryKeyId}') was reused on a different record in ${currRec.file} (ID '${currRec.primaryKeyId}'). Test IDs are append-only — assign a new test ID and keep the original record (or retire it with Status: "Disabled" and Configuration.deprecatedReason).`,
              });
            }
          }
        }
        continue;
      }

      const pkMatch = baseRec.primaryKeyId
        ? currentByPk.get(baseRec.primaryKeyId.toUpperCase())
        : null;

      if (pkMatch && pkMatch.testId && pkMatch.testId !== baseRec.testId) {
        errors.push({
          code: 'TEST_ID_RENAMED',
          file: pkMatch.file,
          testId: baseRec.testId,
          message: `Test ID '${baseRec.testId}' (from base ${baseRec.file}) was renamed to '${pkMatch.testId}' in ${pkMatch.file}. Test IDs are append-only — keep '${baseRec.testId}' and mark it Status: "Disabled" with Configuration.deprecatedReason (and optional Configuration.supersededBy).`,
        });
      } else {
        errors.push({
          code: 'TEST_ID_DELETED',
          file: baseRec.file,
          testId: baseRec.testId,
          message: `Test ID '${baseRec.testId}' (from base ${baseRec.file}) was deleted. Test IDs are append-only — restore '${baseRec.testId}' and mark it Status: "Disabled" with Configuration.deprecatedReason instead of deleting it.`,
        });
      }
    }
  }

  return {
    passed: errors.length === 0,
    errors,
    totalCount: currentRecords.length,
    uniqueCount: byId.size,
  };
}

/**
 * Full check entry point usable by tests and the CLI.
 */
export function checkTestIds({
  rootDir = process.cwd(),
  baseRef = null,
  allowLegacy = false,
  scanDirs = SCAN_DIRS,
} = {}) {
  const absRoot = resolve(rootDir);
  const working = readWorkingTreeRecords(absRoot, scanDirs);
  const allErrors = [...working.errors];
  const warnings = [];

  let baseRecords = null;
  let exemptTestIds = null;
  let baseErrors = [];
  if (baseRef) {
    const base = readBaseRefRecords(absRoot, baseRef, scanDirs);
    baseErrors = base.errors;
    if (base.errors.every((e) => !BASE_FATAL_ERROR_CODES.has(e.code))) {
      baseRecords = base.records;
      if (isTemplateInitTransition(absRoot, baseRef)) {
        exemptTestIds = TEMPLATE_PLACEHOLDER_IDS;
      }
    }
  }

  const validation = validateTestRecords({
    currentRecords: working.records,
    baseRecords,
    allowLegacy,
    exemptTestIds,
  });

  // Base-side content errors are downgraded to warnings only when the
  // corresponding working-tree file exists and passes validation cleanly.
  const baseComparisonCodes = new Set(['TEST_ID_DELETED', 'TEST_ID_RENAMED', 'TEST_ID_REUSED']);
  const workingFiles = new Set(working.scannedFiles);
  const workingInvalidFiles = new Set();
  for (const err of working.errors) {
    if (err.file) workingInvalidFiles.add(err.file);
  }
  for (const err of validation.errors) {
    if (err.file && !baseComparisonCodes.has(err.code)) {
      workingInvalidFiles.add(err.file);
    }
  }

  for (const err of baseErrors) {
    if (
      BASE_CONTENT_ERROR_CODES.has(err.code) &&
      err.file &&
      workingFiles.has(err.file) &&
      !workingInvalidFiles.has(err.file)
    ) {
      warnings.push(err);
    } else {
      allErrors.push(err);
    }
  }

  allErrors.push(...validation.errors);

  return {
    passed: allErrors.length === 0,
    errors: allErrors,
    warnings,
    scannedFiles: working.scannedFiles,
    totalCount: validation.totalCount,
    uniqueCount: validation.uniqueCount,
    baseChecked: Boolean(baseRef),
    baseCount: Array.isArray(baseRecords) ? baseRecords.length : 0,
  };
}

function parseCliArgs(argv) {
  let rootDir = null;
  let baseRef = null;
  let allowLegacy = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--allow-legacy') {
      allowLegacy = true;
    } else if (arg === '--root') {
      const next = argv[++i];
      if (!next) throw new Error('Missing value for --root');
      rootDir = next;
    } else if (arg.startsWith('--root=')) {
      rootDir = arg.slice('--root='.length);
      if (!rootDir) throw new Error('Missing value for --root');
    } else if (arg === '--base') {
      const next = argv[++i];
      if (!next) throw new Error('Missing value for --base');
      baseRef = next;
    } else if (arg.startsWith('--base=')) {
      baseRef = arg.slice('--base='.length);
      if (!baseRef) throw new Error('Missing value for --base');
    } else if (arg === '--help' || arg === '-h') {
      console.log(`Usage: node ./.github/scripts/check-test-ids.mjs [--root <dir>] [--base <ref>] [--allow-legacy]`);
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    rootDir: rootDir ?? process.cwd(),
    baseRef,
    allowLegacy,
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

  const result = checkTestIds(opts);

  if (result.warnings.length > 0) {
    console.warn(`${YELLOW}⚠ Test ID guard warnings (${result.warnings.length}):${NC}`);
    for (const warn of result.warnings) {
      console.warn(`  ${YELLOW}[${warn.code}]${NC} ${warn.message}`);
    }
  }

  if (!result.passed) {
    console.error(`${RED}✗ Test ID guard failed (${result.errors.length} issue(s)):${NC}`);
    for (const err of result.errors) {
      console.error(`  ${YELLOW}[${err.code}]${NC} ${err.message}`);
    }
    process.exit(1);
  }

  const baseNote = result.baseChecked
    ? ` ${DIM}(compared against ${opts.baseRef}: ${result.baseCount} base record(s))${NC}`
    : '';
  console.log(
    `${GREEN}✓ Test ID guard passed:${NC} ${result.uniqueCount} unique test ID(s) across ${result.scannedFiles.length} file(s)${baseNote}`,
  );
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
