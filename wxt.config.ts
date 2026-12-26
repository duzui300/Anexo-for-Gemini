import { defineConfig } from 'wxt';

const isE2E = process.env.E2E === '1';
const openShadow = process.env.ANEXO_E2E_OPEN_SHADOW === '1' || isE2E;

// Playwright drives an unpacked build; pre-granting the local mock origin keeps
// the optional-permission prompt (a native dialog) out of automated runs.
const hostPermissions = ['https://gemini.google.com/*'];
if (isE2E) hostPermissions.push('http://127.0.0.1/*');

/**
 * Keep the extension surface minimal:
 * - no identity/cookies/tabs/webRequest
 * - Gemini hosts only for content scripts
 * - AI providers are opt-in optional host permissions
 */
export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-react'],
  manifestVersion: 3,
  hooks: {
    'entrypoints:found': (wxt, infos) => {
      if (wxt.config.command !== 'build') return;
      for (let i = infos.length - 1; i >= 0; i -= 1) {
        if (infos[i]?.name === 'lab') {
          infos.splice(i, 1);
        }
      }
    },
  },
  vite: () => ({
    define: {
      __ANEXO_OPEN_SHADOW__: JSON.stringify(openShadow),
    },
  }),
  manifest: {
    name: 'Anexo for Gemini',
    short_name: 'Anexo',
    description:
      'Local-first Gemini companion: folders, bookmarks, notes, minimap, exports, and BYOK AI.',
    icons: {
      16: 'icon/16.png',
      32: 'icon/32.png',
      48: 'icon/48.png',
      96: 'icon/96.png',
      128: 'icon/128.png',
    },
    permissions: ['storage'],
    host_permissions: hostPermissions,
    optional_host_permissions: [
      'https://api.openai.com/*',
      'https://api.anthropic.com/*',
      'https://openrouter.ai/*',
      'https://api.groq.com/*',
      'https://*/*',
      'http://localhost/*',
      'http://127.0.0.1/*',
    ],
    commands: {
      'open-command-center': {
        suggested_key: {
          default: 'Ctrl+Shift+Comma',
          mac: 'Command+Shift+Comma',
        },
        description: 'Open Anexo Command Center',
      },
    },
    action: {
      default_title: 'Anexo',
    },
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'self'",
    },
  },
});
