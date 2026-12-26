import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { cwd, execPath } from 'node:process';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT_PATH = resolve(cwd(), 'scripts', 'scan-forbidden.mjs');
const FORBIDDEN_ANALYTICS = ['google', 'analytics.com'].join('-');
const FORBIDDEN_BRAND = ['gpt', 'master'].join('');

const tempDirs: string[] = [];

async function writeFixtureFile(rootDir: string, relPath: string, content: string): Promise<void> {
  const fullPath = join(rootDir, relPath);
  await mkdir(dirname(fullPath), { recursive: true });
  await writeFile(fullPath, content, 'utf8');
}

function createValidManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    manifest_version: 3,
    name: 'Anexo for Gemini',
    version: '0.4.0',
    permissions: ['storage'],
    host_permissions: ['https://gemini.google.com/*'],
    optional_host_permissions: [
      'https://api.openai.com/*',
      'https://api.anthropic.com/*',
      'https://openrouter.ai/*',
      'https://api.groq.com/*',
      'https://*/*',
      'http://localhost/*',
      'http://127.0.0.1/*',
    ],
    content_scripts: [
      {
        matches: ['https://gemini.google.com/*'],
        js: ['content-scripts/gemini.js'],
      },
    ],
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'self'",
    },
    ...overrides,
  };
}

async function createFixtureRepo(manifestOverrides?: Record<string, unknown>): Promise<string> {
  const rootDir = await mkdtemp(join(tmpdir(), 'anexo-scan-forbidden-'));
  tempDirs.push(rootDir);

  await writeFixtureFile(rootDir, 'package.json', JSON.stringify({ name: 'anexo-test' }));
  await writeFixtureFile(rootDir, 'wxt.config.ts', 'export default {};\n');
  await writeFixtureFile(rootDir, 'src/index.ts', 'export const ok = true;\n');
  await writeFixtureFile(
    rootDir,
    'public/logo.svg',
    '<svg xmlns="http://www.w3.org/2000/svg" />\n',
  );
  await writeFixtureFile(
    rootDir,
    '.output/chrome-mv3/manifest.json',
    JSON.stringify(createValidManifest(manifestOverrides)),
  );
  await writeFixtureFile(rootDir, '.output/chrome-mv3/background.js', 'console.log("ok");\n');
  await writeFixtureFile(rootDir, '.output/chrome-mv3/popup.html', '<!doctype html><html></html>');
  await writeFixtureFile(rootDir, '.output/chrome-mv3/assets/popup.css', 'body { color: black; }');
  await writeFixtureFile(rootDir, '.output/chrome-mv3/logo.svg', '<svg></svg>');

  return rootDir;
}

function runScanner(rootDir: string): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(execPath, [SCRIPT_PATH, '--root', rootDir], {
    encoding: 'utf8',
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('scripts/scan-forbidden.mjs', () => {
  it('passes on a clean production fixture and preserves optional_host_permissions', async () => {
    const rootDir = await createFixtureRepo();
    const result = runScanner(rootDir);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Forbidden-string scan passed');
  });

  it('scans compiled .output/chrome-mv3/ JS, CSS, HTML, and SVG assets', async () => {
    const assetPaths = [
      '.output/chrome-mv3/content-scripts/gemini.js',
      '.output/chrome-mv3/assets/popup.css',
      '.output/chrome-mv3/popup.html',
      '.output/chrome-mv3/logo.svg',
    ];

    for (const relPath of assetPaths) {
      const rootDir = await createFixtureRepo();
      await writeFixtureFile(rootDir, relPath, `/* ${FORBIDDEN_ANALYTICS} */`);

      const result = runScanner(rootDir);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`${relPath}: contains "${FORBIDDEN_ANALYTICS}"`);
    }
  });

  it('skips binary image/font assets and excluded directories', async () => {
    const rootDir = await createFixtureRepo();
    await writeFixtureFile(rootDir, '.output/chrome-mv3/icon/16.png', FORBIDDEN_BRAND);
    await writeFixtureFile(rootDir, '.output/chrome-mv3/fonts/app.woff2', FORBIDDEN_BRAND);
    await writeFixtureFile(rootDir, 'src/node_modules/pkg/index.js', FORBIDDEN_BRAND);
    await writeFixtureFile(rootDir, '.output/chrome-mv3/.wxt/cache.js', FORBIDDEN_BRAND);

    const result = runScanner(rootDir);
    expect(result.status).toBe(0);
  });

  it('fails closed when .output/chrome-mv3/ is missing', async () => {
    const rootDir = await createFixtureRepo();
    await rm(join(rootDir, '.output', 'chrome-mv3'), { recursive: true, force: true });

    const result = runScanner(rootDir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('.output/chrome-mv3/: missing or unreadable');
    expect(result.stderr).toContain('.output/chrome-mv3/manifest.json: missing or unreadable');
  });

  it('fails closed when .output/chrome-mv3/manifest.json is missing', async () => {
    const rootDir = await createFixtureRepo();
    await rm(join(rootDir, '.output', 'chrome-mv3', 'manifest.json'));

    const result = runScanner(rootDir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('.output/chrome-mv3/manifest.json: missing or unreadable');
  });

  it('fails closed when .output/chrome-mv3/manifest.json is invalid JSON', async () => {
    const rootDir = await createFixtureRepo();
    await writeFixtureFile(rootDir, '.output/chrome-mv3/manifest.json', '{ invalid json');

    const result = runScanner(rootDir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('.output/chrome-mv3/manifest.json: invalid JSON');
  });

  it('rejects E2E=1 host_permissions containing http://127.0.0.1/*', async () => {
    const rootDir = await createFixtureRepo({
      host_permissions: ['https://gemini.google.com/*', 'http://127.0.0.1/*'],
    });

    const result = runScanner(rootDir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('host_permissions must equal ["https://gemini.google.com/*"]');
  });

  it('enforces strict MV3 allowlists for permissions, content_scripts, CSP, and restricted fields', async () => {
    const cases: Array<{
      name: string;
      overrides: Record<string, unknown>;
      expectedError: string;
    }> = [
      {
        name: 'extra permission',
        overrides: { permissions: ['storage', 'alarms'] },
        expectedError: 'permissions must equal ["storage"]',
      },
      {
        name: 'non-Gemini content script match',
        overrides: {
          content_scripts: [{ matches: ['https://gemini.google.com/*', 'https://example.com/*'] }],
        },
        expectedError: 'content_scripts[0].matches must equal ["https://gemini.google.com/*"]',
      },
      {
        name: 'altered CSP extension_pages',
        overrides: {
          content_security_policy: {
            extension_pages: "script-src 'self' 'unsafe-eval'; object-src 'self'",
          },
        },
        expectedError:
          "content_security_policy.extension_pages must equal \"script-src 'self'; object-src 'self'\"",
      },
      {
        name: 'non-empty optional_permissions',
        overrides: { optional_permissions: ['tabs'] },
        expectedError: 'optional_permissions must be absent or empty',
      },
      {
        name: 'non-empty web_accessible_resources',
        overrides: {
          web_accessible_resources: [
            { resources: ['logo.svg'], matches: ['https://gemini.google.com/*'] },
          ],
        },
        expectedError: 'web_accessible_resources must be absent or empty',
      },
      {
        name: 'non-empty externally_connectable',
        overrides: {
          externally_connectable: { matches: ['https://gemini.google.com/*'] },
        },
        expectedError: 'externally_connectable must be absent or empty',
      },
      {
        name: 'extra optional_host_permissions entry',
        overrides: {
          optional_host_permissions: [
            'https://api.openai.com/*',
            'https://api.anthropic.com/*',
            'https://openrouter.ai/*',
            'https://api.groq.com/*',
            'https://*/*',
            'http://localhost/*',
            'http://127.0.0.1/*',
            'http://*/*',
          ],
        },
        expectedError: 'optional_host_permissions must equal',
      },
      {
        name: 'missing optional_host_permissions entry',
        overrides: {
          optional_host_permissions: ['https://api.openai.com/*'],
        },
        expectedError: 'optional_host_permissions must equal',
      },
      {
        name: 'content_scripts all_frames set to true',
        overrides: {
          content_scripts: [
            {
              matches: ['https://gemini.google.com/*'],
              js: ['content-scripts/gemini.js'],
              all_frames: true,
            },
          ],
        },
        expectedError: 'content_scripts[0].all_frames must be absent or false',
      },
      {
        name: 'content_scripts world set to MAIN',
        overrides: {
          content_scripts: [
            {
              matches: ['https://gemini.google.com/*'],
              js: ['content-scripts/gemini.js'],
              world: 'MAIN',
            },
          ],
        },
        expectedError: 'content_scripts[0].world must be absent or "ISOLATED"',
      },
      {
        name: 'non-empty sandbox',
        overrides: {
          sandbox: { pages: ['sandbox.html'] },
        },
        expectedError: 'sandbox must be absent or empty',
      },
      {
        name: 'non-empty devtools_page',
        overrides: {
          devtools_page: 'devtools.html',
        },
        expectedError: 'devtools_page must be absent or empty',
      },
    ];

    for (const testCase of cases) {
      const rootDir = await createFixtureRepo(testCase.overrides);
      const result = runScanner(rootDir);

      expect(result.status, testCase.name).toBe(1);
      expect(result.stderr, testCase.name).toContain(testCase.expectedError);
    }
  });

  it('allows explicitly empty optional_permissions, web_accessible_resources, externally_connectable, sandbox, devtools_page, and safe content_scripts flags', async () => {
    const rootDir = await createFixtureRepo({
      optional_permissions: [],
      web_accessible_resources: [],
      externally_connectable: {},
      sandbox: {},
      devtools_page: '',
      content_scripts: [
        {
          matches: ['https://gemini.google.com/*'],
          js: ['content-scripts/gemini.js'],
          all_frames: false,
          world: 'ISOLATED',
        },
      ],
    });

    const result = runScanner(rootDir);
    expect(result.status).toBe(0);
  });

  it('rejects .map sourcemap files in built .output/chrome-mv3/ output', async () => {
    for (const relPath of [
      '.output/chrome-mv3/background.js.map',
      '.output/chrome-mv3/chunks/popup-abc123.js.map',
      '.output/chrome-mv3/assets/popup.css.map',
    ]) {
      const rootDir = await createFixtureRepo();
      await writeFixtureFile(rootDir, relPath, '{"version":3,"sources":[]}');

      const result = runScanner(rootDir);
      expect(result.status, relPath).toBe(1);
      expect(result.stderr, relPath).toContain(
        `${relPath}: forbidden sourcemap file in production build`,
      );
    }
  });

  it('rejects internal lab entrypoint assets in built .output/chrome-mv3/ output', async () => {
    for (const relPath of [
      '.output/chrome-mv3/lab.html',
      '.output/chrome-mv3/chunks/lab-abc123.js',
      '.output/chrome-mv3/assets/lab-abc123.css',
    ]) {
      const rootDir = await createFixtureRepo();
      await writeFixtureFile(rootDir, relPath, '/* internal lab */');

      const result = runScanner(rootDir);
      expect(result.status, relPath).toBe(1);
      expect(result.stderr, relPath).toContain(
        `${relPath}: forbidden internal lab asset in production build`,
      );
    }
  });

  it('rejects open Shadow DOM attachShadow calls in built .output/chrome-mv3/ bundles while allowing closed mode', async () => {
    for (const snippet of [
      'host.attachShadow({mode:"open"})',
      "host.attachShadow({ mode: 'open' })",
      'host.attachShadow({mode:`open`})',
    ]) {
      const rootDir = await createFixtureRepo();
      await writeFixtureFile(rootDir, '.output/chrome-mv3/content-scripts/gemini.js', snippet);

      const result = runScanner(rootDir);
      expect(result.status, snippet).toBe(1);
      expect(result.stderr, snippet).toContain(
        '.output/chrome-mv3/content-scripts/gemini.js: contains open Shadow DOM attachShadow({ mode: "open" })',
      );
    }

    const closedRoot = await createFixtureRepo();
    await writeFixtureFile(
      closedRoot,
      '.output/chrome-mv3/content-scripts/gemini.js',
      'host.attachShadow({mode:"closed"})',
    );
    const closedResult = runScanner(closedRoot);
    expect(closedResult.status).toBe(0);
  });
});
