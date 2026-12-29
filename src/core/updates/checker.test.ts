import { beforeEach, describe, expect, it, vi } from 'vitest';
import { compareVersions, getChangelogForVersion, getRecentChangelog } from './changelog';
import {
  DEFAULT_STORE_URLS,
  checkForRemoteUpdate,
  detectBrowserStore,
  dismissRemoteUpdate,
  getStoreUrl,
  getUpdateStatus,
  markWhatsNewSeen,
  recordFreshInstall,
  recordInstalledUpdate,
  sanitizeRemoteVersion,
} from './checker';

const memoryStorage = new Map<string, unknown>();

vi.mock('wxt/browser', () => ({
  browser: {
    runtime: {
      getManifest: () => ({ version: '1.9.1' }),
    },
    storage: {
      local: {
        get: async (key: string) => (memoryStorage.has(key) ? { [key]: memoryStorage.get(key) } : {}),
        set: async (items: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(items)) memoryStorage.set(key, value);
        },
      },
    },
  },
}));

describe('updates changelog & checker', () => {
  beforeEach(() => {
    memoryStorage.clear();
  });

  it('compara versões numéricas corretamente', () => {
    expect(compareVersions('1.9.1', '1.9.1')).toBe(0);
    expect(compareVersions('1.8.2.1', '1.9.1')).toBe(-1);
    expect(compareVersions('2.0.0', '1.9.9')).toBe(1);
    expect(compareVersions('v1.10.0', '1.9.5')).toBe(1);
    expect(getChangelogForVersion('1.9.1')?.version).toBe('1.9.1');
    expect(getRecentChangelog(2)).toHaveLength(2);
  });

  it('registra atualização instalada, marca como vista e respeita instalação nova', async () => {
    const fresh = await recordFreshInstall('1.9.0');
    expect(fresh.showWhatsNew).toBe(false);

    const updated = await recordInstalledUpdate('1.9.0', '1.9.1');
    expect(updated.showWhatsNew).toBe(true);
    expect(updated.previousVersion).toBe('1.9.0');

    const seen = await markWhatsNewSeen('1.9.1');
    expect(seen.showWhatsNew).toBe(false);
  });

  it('valida versão remota, ignora URLs inseguras e controla dispensa', async () => {
    expect(sanitizeRemoteVersion({ version: 'invalida' })).toBeNull();
    const sanitized = sanitizeRemoteVersion({
      version: '2.0.0',
      changelogUrl: 'javascript:alert(1)',
      manualUrl: 'https://engleonardo.github.io/SEI/manual/',
      stores: { chrome: 'https://chromewebstore.google.com/detail/x', edge: 'http://inseguro' },
      highlights: [' Novidade 1 ', ''],
    });
    expect(sanitized).toEqual({
      version: '2.0.0',
      releaseDate: undefined,
      changelogUrl: undefined,
      manualUrl: 'https://engleonardo.github.io/SEI/manual/',
      stores: { chrome: 'https://chromewebstore.google.com/detail/x' },
      highlights: ['Novidade 1'],
    });

    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          version: '2.0.0',
          highlights: ['Nova versão'],
        }),
        { status: 200 },
      ),
    );
    const checked = await checkForRemoteUpdate({ force: true, currentVersion: '1.9.1', fetcher });
    expect(checked.updateAvailable).toBe(true);
    expect(checked.remote?.version).toBe('2.0.0');

    const dismissed = await dismissRemoteUpdate('2.0.0', '1.9.1');
    expect(dismissed.updateAvailable).toBe(false);

    const offline = await checkForRemoteUpdate({
      force: true,
      currentVersion: '1.9.1',
      fetcher: vi.fn<typeof fetch>().mockRejectedValue(new Error('offline')),
    });
    expect(offline.remote?.version).toBe('2.0.0');
    expect((await getUpdateStatus('1.9.1')).remote?.version).toBe('2.0.0');
  });

  it('detecta navegador e resolve URL da loja com fallback', () => {
    expect(detectBrowserStore('Mozilla/5.0 Edg/130.0')).toBe('edge');
    expect(detectBrowserStore('Mozilla/5.0 Firefox/115.0')).toBe('firefox');
    expect(detectBrowserStore('Mozilla/5.0 Chrome/130.0')).toBe('chrome');
    expect(getStoreUrl(null, 'chrome')).toBe(DEFAULT_STORE_URLS.chrome);
    expect(getStoreUrl(null, 'firefox')).toBe(DEFAULT_STORE_URLS.firefox);
    expect(getStoreUrl(null, 'edge')).toBe(DEFAULT_STORE_URLS.edge);
  });
});
