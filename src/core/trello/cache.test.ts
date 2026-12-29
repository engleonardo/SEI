import { browser } from 'wxt/browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';

beforeEach(async () => {
  await browser.storage.local.clear();
  vi.resetModules();
});

describe('cache do Trello com índice de chaves', () => {
  it('grava, lê, remove e atualiza entradas preservando timestamp original', async () => {
    const cache = await import('./cache');
    await cache.cacheClear();

    const before = Date.now();
    await cache.cacheSet('card:1', { id: '1', name: 'Original' });
    expect(await cache.cacheGet('card:1', 60_000)).toEqual({ id: '1', name: 'Original' });

    const storedBefore = await browser.storage.local.get('sei-flow:cache:v2:card:1');
    const originalAt = (storedBefore['sei-flow:cache:v2:card:1'] as { at: number }).at;
    expect(originalAt).toBeGreaterThanOrEqual(before);

    expect(
      await cache.cacheUpdate<{ id: string; name: string }>('missing', (value) => ({
        ...value,
        name: 'X',
      })),
    ).toBe(false);

    const unchanged = await cache.cacheUpdate<{ id: string; name: string }>('card:1', (value) => value);
    expect(unchanged).toBe(false);

    const updated = await cache.cacheUpdate<{ id: string; name: string }>('card:1', (value) => ({
      ...value,
      name: 'Atualizado',
    }));
    expect(updated).toBe(true);
    expect(await cache.cacheGet('card:1', 60_000)).toEqual({ id: '1', name: 'Atualizado' });

    const storedAfter = await browser.storage.local.get('sei-flow:cache:v2:card:1');
    expect((storedAfter['sei-flow:cache:v2:card:1'] as { at: number }).at).toBe(originalAt);

    await cache.cacheDelete('card:1');
    expect(await cache.cacheGet('card:1', 60_000)).toBeNull();
  });

  it('remove por prefixos usando o índice sem chamar storage.local.get(null)', async () => {
    const cache = await import('./cache');
    await cache.cacheClear();

    await cache.cacheSet('card:1', { id: '1' });
    await cache.cacheSet('card:2', { id: '2' });
    await cache.cacheSet('boardcards:b1', [{ id: '1' }]);
    await cache.cacheSet('boards', [{ id: 'b1' }]);
    await cache.cacheSet('search:abc', [{ id: '1' }]);

    const getSpy = vi.spyOn(browser.storage.local, 'get');
    await cache.cacheDeleteByPrefixes(['card:', 'search:']);

    expect(getSpy).not.toHaveBeenCalledWith(null);
    expect(await cache.cacheGet('card:1', 60_000)).toBeNull();
    expect(await cache.cacheGet('card:2', 60_000)).toBeNull();
    expect(await cache.cacheGet('search:abc', 60_000)).toBeNull();
    expect(await cache.cacheGet('boardcards:b1', 60_000)).toEqual([{ id: '1' }]);
    expect(await cache.cacheGet('boards', 60_000)).toEqual([{ id: 'b1' }]);

    await cache.cacheDeleteByPrefix('boardcards:');
    expect(getSpy).not.toHaveBeenCalledWith(null);
    expect(await cache.cacheGet('boardcards:b1', 60_000)).toBeNull();
    expect(await cache.cacheGet('boards', 60_000)).toEqual([{ id: 'b1' }]);
  });

  it('migra chaves legadas uma única vez e limpa todas no cacheClear', async () => {
    await browser.storage.local.set({
      'sei-flow:cache:v2:card:legado': { at: Date.now(), value: { id: 'legado' } },
      'sei-flow:cache:v2:boards': { at: Date.now(), value: [{ id: 'b1' }] },
      'sei-flow:settings:v1': { theme: 'dark' },
    });

    const cache = await import('./cache');
    await cache.cacheDeleteByPrefix('card:');

    expect(await cache.cacheGet('card:legado', 60_000)).toBeNull();
    expect(await cache.cacheGet('boards', 60_000)).toEqual([{ id: 'b1' }]);

    const getSpy = vi.spyOn(browser.storage.local, 'get');
    await cache.cacheClear();
    expect(getSpy).not.toHaveBeenCalledWith(null);
    expect(await cache.cacheGet('boards', 60_000)).toBeNull();
    const preserved = await browser.storage.local.get('sei-flow:settings:v1');
    expect(preserved['sei-flow:settings:v1']).toEqual({ theme: 'dark' });
  });
});
