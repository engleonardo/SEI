import { readFileSync } from 'node:fs';
import { defineConfig } from 'wxt';

const packageVersion = (
  JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
    version: string;
  }
).version;

// Hotfix só do Firefox enquanto o pacote estiver em 1.8.2. Em versões futuras,
// o WXT volta a derivar a versão do package.json normalmente.
const FIREFOX_MANIFEST_VERSION = packageVersion === '1.8.2' ? '1.8.2.1' : null;

export default defineConfig({
  srcDir: 'src',
  manifestVersion: 3,
  modules: ['@wxt-dev/module-react'],
  // Atalhos do Windows não fazem parte do projeto e não devem entrar no zip de fontes.
  zip: {
    excludeSources: ['*.lnk'],
  },
  manifest: ({ browser }) => ({
    // Correção só do Firefox para o 115 (a 1.8.2 já está publicada na AMO).
    ...(browser === 'firefox' && FIREFOX_MANIFEST_VERSION
      ? { version: FIREFOX_MANIFEST_VERSION }
      : {}),
    name: '__MSG_extensionName__',
    short_name: 'SEI Flow',
    description: '__MSG_extensionDescription__',
    default_locale: 'pt_BR',
    author: 'Engenheiro Leonardo Almeida de Oliveira',
    homepage_url: 'https://github.com/engleonardo/SEI',
    permissions: ['storage', 'scripting', 'activeTab', 'alarms'],
    // O Firefox mantém `optional_permissions` para hosts opcionais; o mínimo
    // agora é 128 (Android 142+), mas o formato antigo segue compatível.
    ...(browser === 'firefox'
      ? { optional_permissions: ['*://*/*'] }
      : {
          optional_host_permissions: [
            '*://*/*',
            'https://engleonardo.github.io/SEI/*',
          ],
        }),
    host_permissions: [
      'https://api.trello.com/*',
      'https://auth.atlassian.com/*',
      ...(browser === 'firefox' ? ['https://engleonardo.github.io/SEI/*'] : []),
    ],
    web_accessible_resources: [
      {
        resources: ['icon-128.png'],
        matches: ['*://*/*'],
      },
    ],
    action: {
      default_title: 'SEI Flow',
    },
    icons: {
      16: 'icon-16.png',
      32: 'icon-32.png',
      48: 'icon-48.png',
      128: 'icon-128.png',
    },
    ...(browser === 'firefox'
      ? {
          browser_specific_settings: {
            gecko: {
              id: 'sei-flow@engleonardo',
              // O mínimo desktop é 115 (ESR): o Firefox 115 ainda recebe
              // assinaturas de extensão. O login por aba depende do content
              // script da callback; em versões anteriores ao 127 o host pode
              // exigir liberação manual, então o APP-KEY/TOKEN segue como
              // alternativa. O Android continua com mínimo 142.
              strict_min_version: '115.0',
              data_collection_permissions: {
                required: ['none'],
                optional: [],
              },
            },
            gecko_android: {
              strict_min_version: '142.0',
            },
          },
        }
      : {}),
  }),
});
