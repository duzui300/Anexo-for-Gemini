import { readFile, readdir, stat } from 'node:fs/promises';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = fileURLToPath(new URL('..', import.meta.url));
const BUILT_OUTPUT_REL = '.output/chrome-mv3';
const BUILT_MANIFEST_REL = `${BUILT_OUTPUT_REL}/manifest.json`;

/**
 * Brand/endpoint strings that must not ship. Documentation may mention the original project for
 * provenance, so only executable source, assets, and the built MV3 output are scanned.
 */
const FORBIDDEN = [
  'api.gptmaster.app',
  'gptmaster',
  'gpt-master',
  'chatgpt.com',
  'chat.openai.com',
  'google-analytics.com',
  'googletagmanager.com',
  'stripe.com',
  'checkout.stripe',
  'review_prompt',
  'upsell',
];

const FORBIDDEN_BUILT_PATTERNS = [
  {
    label: 'open Shadow DOM attachShadow({ mode: "open" })',
    regex: /attachShadow\s*\(\s*\{[^}]*\bmode\s*:\s*['"`]open['"`][^}]*\}\s*\)/,
  },
];

const FORBIDDEN_BUILT_FILE_PATTERNS = [
  {
    label: 'forbidden sourcemap file in production build',
    test: (builtRel) => builtRel.toLowerCase().endsWith('.map'),
  },
  {
    label: 'forbidden internal lab asset in production build',
    test: (builtRel) =>
      /(?:^|\/)lab\.html$/i.test(builtRel) ||
      /^(?:chunks|assets)\/lab(?:[.-].*)?\.(?:js|css)$/i.test(builtRel),
  },
];

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.wxt',
  'coverage',
  'playwright-report',
  'test-results',
  'reference-local',
]);

const SKIP_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.avif',
  '.bmp',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
]);

const SCAN_ROOTS = ['src', 'scripts', 'tests', 'public'];
const SCAN_FILES = ['wxt.config.ts', 'package.json'];

const ALLOWED_PERMISSIONS = ['storage'];
const ALLOWED_HOST_PERMISSIONS = ['https://gemini.google.com/*'];
const ALLOWED_OPTIONAL_HOST_PERMISSIONS = [
  'https://api.openai.com/*',
  'https://api.anthropic.com/*',
  'https://openrouter.ai/*',
  'https://api.groq.com/*',
  'https://*/*',
  'http://localhost/*',
  'http://127.0.0.1/*',
];
const ALLOWED_CONTENT_SCRIPT_MATCHES = ['https://gemini.google.com/*'];
const ALLOWED_CSP_EXTENSION_PAGES = "script-src 'self'; object-src 'self'";

function isSelf(rootDir, file) {
  return relative(rootDir, file).replaceAll('\\', '/') === 'scripts/scan-forbidden.mjs';
}

function arraysEqual(actual, expected) {
  return (
    Array.isArray(actual) &&
    actual.length === expected.length &&
    actual.every((item, index) => item === expected[index])
  );
}

function isAbsentOrEmptyArray(value) {
  return value === undefined || (Array.isArray(value) && value.length === 0);
}

function isAbsentOrEmptyObject(value) {
  return (
    value === undefined ||
    (typeof value === 'object' &&
      value !== null &&
      !Array.isArray(value) &&
      Object.keys(value).length === 0)
  );
}

function isAbsentOrEmptyString(value) {
  return value === undefined || value === '';
}

async function* walk(dir, { required = false } = {}) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (required) throw error;
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      yield* walk(full, { required });
      continue;
    }
    if (SKIP_EXTENSIONS.has(extname(entry.name).toLowerCase())) continue;
    yield full;
  }
}

export function validateManifest(manifest) {
  const findings = [];

  if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)) {
    findings.push(`${BUILT_MANIFEST_REL}: manifest must be a JSON object`);
    return findings;
  }

  if (!arraysEqual(manifest.permissions, ALLOWED_PERMISSIONS)) {
    findings.push(
      `${BUILT_MANIFEST_REL}: permissions must equal ${JSON.stringify(ALLOWED_PERMISSIONS)}, got ${JSON.stringify(manifest.permissions)}`,
    );
  }

  if (!arraysEqual(manifest.host_permissions, ALLOWED_HOST_PERMISSIONS)) {
    findings.push(
      `${BUILT_MANIFEST_REL}: host_permissions must equal ${JSON.stringify(ALLOWED_HOST_PERMISSIONS)}, got ${JSON.stringify(manifest.host_permissions)}`,
    );
  }

  if (!arraysEqual(manifest.optional_host_permissions, ALLOWED_OPTIONAL_HOST_PERMISSIONS)) {
    findings.push(
      `${BUILT_MANIFEST_REL}: optional_host_permissions must equal ${JSON.stringify(ALLOWED_OPTIONAL_HOST_PERMISSIONS)}, got ${JSON.stringify(manifest.optional_host_permissions)}`,
    );
  }

  if (!Array.isArray(manifest.content_scripts) || manifest.content_scripts.length === 0) {
    findings.push(
      `${BUILT_MANIFEST_REL}: content_scripts must be a non-empty array matching only ${JSON.stringify(ALLOWED_CONTENT_SCRIPT_MATCHES)}`,
    );
  } else {
    manifest.content_scripts.forEach((entry, index) => {
      const isEntryObject = typeof entry === 'object' && entry !== null && !Array.isArray(entry);
      const matches = isEntryObject ? entry.matches : undefined;
      if (!arraysEqual(matches, ALLOWED_CONTENT_SCRIPT_MATCHES)) {
        findings.push(
          `${BUILT_MANIFEST_REL}: content_scripts[${index}].matches must equal ${JSON.stringify(ALLOWED_CONTENT_SCRIPT_MATCHES)}, got ${JSON.stringify(matches)}`,
        );
      }

      if (isEntryObject && entry.all_frames !== undefined && entry.all_frames !== false) {
        findings.push(
          `${BUILT_MANIFEST_REL}: content_scripts[${index}].all_frames must be absent or false, got ${JSON.stringify(entry.all_frames)}`,
        );
      }

      if (isEntryObject && entry.world !== undefined && entry.world !== 'ISOLATED') {
        findings.push(
          `${BUILT_MANIFEST_REL}: content_scripts[${index}].world must be absent or "ISOLATED", got ${JSON.stringify(entry.world)}`,
        );
      }
    });
  }

  const extensionPagesCsp =
    typeof manifest.content_security_policy === 'object' &&
    manifest.content_security_policy !== null &&
    !Array.isArray(manifest.content_security_policy)
      ? manifest.content_security_policy.extension_pages
      : undefined;
  if (extensionPagesCsp !== ALLOWED_CSP_EXTENSION_PAGES) {
    findings.push(
      `${BUILT_MANIFEST_REL}: content_security_policy.extension_pages must equal ${JSON.stringify(ALLOWED_CSP_EXTENSION_PAGES)}, got ${JSON.stringify(extensionPagesCsp)}`,
    );
  }

  if (!isAbsentOrEmptyArray(manifest.optional_permissions)) {
    findings.push(
      `${BUILT_MANIFEST_REL}: optional_permissions must be absent or empty, got ${JSON.stringify(manifest.optional_permissions)}`,
    );
  }

  if (!isAbsentOrEmptyArray(manifest.web_accessible_resources)) {
    findings.push(
      `${BUILT_MANIFEST_REL}: web_accessible_resources must be absent or empty, got ${JSON.stringify(manifest.web_accessible_resources)}`,
    );
  }

  if (!isAbsentOrEmptyObject(manifest.externally_connectable)) {
    findings.push(
      `${BUILT_MANIFEST_REL}: externally_connectable must be absent or empty, got ${JSON.stringify(manifest.externally_connectable)}`,
    );
  }

  if (!isAbsentOrEmptyObject(manifest.sandbox)) {
    findings.push(
      `${BUILT_MANIFEST_REL}: sandbox must be absent or empty, got ${JSON.stringify(manifest.sandbox)}`,
    );
  }

  if (!isAbsentOrEmptyString(manifest.devtools_page)) {
    findings.push(
      `${BUILT_MANIFEST_REL}: devtools_page must be absent or empty, got ${JSON.stringify(manifest.devtools_page)}`,
    );
  }

  return findings;
}

export async function scanForbidden(rootDir = DEFAULT_ROOT) {
  const files = [];
  const findings = [];

  for (const root of SCAN_ROOTS) {
    for await (const file of walk(join(rootDir, root))) {
      if (!isSelf(rootDir, file)) files.push(file);
    }
  }
  for (const file of SCAN_FILES) {
    files.push(join(rootDir, file));
  }

  const builtDir = join(rootDir, '.output', 'chrome-mv3');
  let builtDirExists = false;
  try {
    const builtStat = await stat(builtDir);
    if (!builtStat.isDirectory()) {
      findings.push(`${BUILT_OUTPUT_REL}/: build output path is not a directory`);
    } else {
      builtDirExists = true;
    }
  } catch (error) {
    findings.push(
      `${BUILT_OUTPUT_REL}/: missing or unreadable build output directory (${error instanceof Error ? error.message : String(error)}). Run "npm run build" first.`,
    );
  }

  if (builtDirExists) {
    try {
      for await (const file of walk(builtDir, { required: true })) {
        files.push(file);
      }
    } catch (error) {
      findings.push(
        `${BUILT_OUTPUT_REL}/: failed to read build output directory (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  }

  for (const file of files) {
    const rel = relative(rootDir, file).replaceAll('\\', '/');
    let text;
    try {
      text = await readFile(file, 'utf8');
    } catch (error) {
      findings.push(
        `${rel}: unreadable file (${error instanceof Error ? error.message : String(error)})`,
      );
      continue;
    }
    const lower = text.toLowerCase();
    for (const needle of FORBIDDEN) {
      if (lower.includes(needle)) findings.push(`${rel}: contains "${needle}"`);
    }
    if (rel.startsWith(`${BUILT_OUTPUT_REL}/`)) {
      const builtRel = rel.slice(`${BUILT_OUTPUT_REL}/`.length);
      for (const fileRule of FORBIDDEN_BUILT_FILE_PATTERNS) {
        if (fileRule.test(builtRel)) findings.push(`${rel}: ${fileRule.label}`);
      }
      for (const pattern of FORBIDDEN_BUILT_PATTERNS) {
        if (pattern.regex.test(text)) findings.push(`${rel}: contains ${pattern.label}`);
      }
    }
  }

  const builtManifest = join(builtDir, 'manifest.json');
  let manifestText;
  try {
    manifestText = await readFile(builtManifest, 'utf8');
  } catch (error) {
    findings.push(
      `${BUILT_MANIFEST_REL}: missing or unreadable manifest (${error instanceof Error ? error.message : String(error)})`,
    );
  }

  if (manifestText !== undefined) {
    let manifest;
    try {
      manifest = JSON.parse(manifestText);
    } catch (error) {
      findings.push(
        `${BUILT_MANIFEST_REL}: invalid JSON (${error instanceof Error ? error.message : String(error)})`,
      );
    }
    if (manifest !== undefined) {
      findings.push(...validateManifest(manifest));
    }
  }

  return { files, findings };
}

function parseRootArg(argv) {
  const index = argv.indexOf('--root');
  if (index === -1) return DEFAULT_ROOT;
  const value = argv[index + 1];
  if (!value) {
    throw new Error('Missing directory argument after --root');
  }
  return resolve(value);
}

const isDirectRun =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const rootDir = parseRootArg(process.argv.slice(2));
  const { files, findings } = await scanForbidden(rootDir);

  if (findings.length > 0) {
    console.error('Forbidden-string scan failed:\n');
    for (const finding of findings) console.error(`  - ${finding}`);
    process.exit(1);
  }

  console.log(`Forbidden-string scan passed (${files.length} files).`);
}
