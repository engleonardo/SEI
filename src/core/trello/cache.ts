import { browser } from 'wxt/browser';

const CACHE_PREFIX = 'sei-flow:cache:v2:';
const INDEX_KEY = 'sei-flow:cache:index:v2';
const memory = new Map<string, { at: number; value: unknown }>();
const inFlight = new Map<string, Promise<unknown>>();
let indexedKeys: Set<string> | null = null;
let indexLoadPromise: Promise<Set<string>> | null = null;

export const CACHE_TTL = {
  boards: 2 * 60_000,
  boardLists: 2 * 60_000,
  boardCards: 30_000,
  boardLabels: 2 * 60_000,
  processCards: 30_000,
  allLinkedCards: 30_000,
} as const;

interface StorageAreaWithGetKeys {
  getKeys?: () => Promise<string[]>;
}

function storageKey(key: string): string {
  return `${CACHE_PREFIX}${key}`;
}

async function listStorageKeys(): Promise<string[]> {
  const area = browser.storage.local as unknown as StorageAreaWithGetKeys;
  if (typeof area.getKeys === 'function') {
    try {
      return await area.getKeys();
    } catch {
      // fallback para ambientes sem implementação de getKeys
    }
  }
  const all = await browser.storage.local.get(null);
  return Object.keys(all ?? {});
}

async function saveIndex(keys: Set<string>): Promise<void> {
  try {
    await browser.storage.local.set({ [INDEX_KEY]: Array.from(keys) });
  } catch {
    // ignora quota
  }
}

async function loadIndex(): Promise<Set<string>> {
  if (indexedKeys !== null) return indexedKeys;
  if (indexLoadPromise) return indexLoadPromise;

  indexLoadPromise = (async () => {
    try {
      const stored = await browser.storage.local.get(INDEX_KEY);
      const raw = stored?.[INDEX_KEY];
      if (Array.isArray(raw)) {
        const keys = new Set<string>(raw.filter((item): item is string => typeof item === 'string'));
        for (const key of memory.keys()) keys.add(key);
        indexedKeys = keys;
        return keys;
      }

      // Migração única de chaves antigas pré-índice.
      const storageKeys = await listStorageKeys();
      const keys = new Set<string>();
      for (const fullKey of storageKeys) {
        if (fullKey.startsWith(CACHE_PREFIX)) {
          keys.add(fullKey.slice(CACHE_PREFIX.length));
        }
      }
      for (const key of memory.keys()) keys.add(key);
      indexedKeys = keys;
      await saveIndex(keys);
      return keys;
    } catch {
      const keys = new Set<string>(memory.keys());
      indexedKeys = keys;
      return keys;
    } finally {
      indexLoadPromise = null;
    }
  })();

  return indexLoadPromise;
}

export async function cacheGet<T>(key: string, ttlMs: number): Promise<T | null> {
  const mem = memory.get(key);
  if (mem && Date.now() - mem.at < ttlMs) return mem.value as T;

  try {
    const stored = await browser.storage.local.get(storageKey(key));
    const entry = stored[storageKey(key)] as { at: number; value: T } | undefined;
    if (entry && Date.now() - entry.at < ttlMs) {
      memory.set(key, { at: entry.at, value: entry.value });
      return entry.value;
    }
  } catch {
    // cache é otimização; falhas não devem quebrar a extensão
  }
  return null;
}

export async function cacheSet<T>(key: string, value: T): Promise<void> {
  const entry = { at: Date.now(), value };
  memory.set(key, entry);
  try {
    const keys = await loadIndex();
    if (!keys.has(key)) {
      keys.add(key);
      await browser.storage.local.set({
        [storageKey(key)]: entry,
        [INDEX_KEY]: Array.from(keys),
      });
    } else {
      await browser.storage.local.set({ [storageKey(key)]: entry });
    }
  } catch {
    // ignora quota
  }
}

export async function cacheUpdate<T>(key: string, updater: (current: T) => T): Promise<boolean> {
  let entry = memory.get(key) as { at: number; value: T } | undefined;
  if (!entry) {
    try {
      const stored = await browser.storage.local.get(storageKey(key));
      entry = stored[storageKey(key)] as { at: number; value: T } | undefined;
    } catch {
      return false;
    }
  }
  if (!entry) return false;

  const next = updater(entry.value);
  if (Object.is(next, entry.value)) return false;

  const updated = { at: entry.at, value: next };
  memory.set(key, updated);
  try {
    const keys = await loadIndex();
    if (!keys.has(key)) {
      keys.add(key);
      await browser.storage.local.set({
        [storageKey(key)]: updated,
        [INDEX_KEY]: Array.from(keys),
      });
    } else {
      await browser.storage.local.set({ [storageKey(key)]: updated });
    }
  } catch {
    // ignora quota
  }
  return true;
}

export async function cacheGetOrSet<T>(key: string, ttlMs: number, factory: () => Promise<T>): Promise<T> {
  const cached = await cacheGet<T>(key, ttlMs);
  if (cached !== null) return cached;

  const pending = inFlight.get(key);
  if (pending) return pending as Promise<T>;

  const promise = factory()
    .then(async (value) => {
      await cacheSet(key, value);
      return value;
    })
    .finally(() => {
      inFlight.delete(key);
    });

  inFlight.set(key, promise);
  return promise;
}

export async function cacheDelete(key: string): Promise<void> {
  memory.delete(key);
  try {
    const keys = await loadIndex();
    await browser.storage.local.remove(storageKey(key));
    if (keys.delete(key)) await saveIndex(keys);
  } catch {
    // ignora
  }
}

export async function cacheDeleteByPrefixes(prefixes: string[]): Promise<void> {
  const active = prefixes.filter((prefix) => prefix.length > 0);
  if (active.length === 0) return;

  for (const key of Array.from(memory.keys())) {
    if (active.some((prefix) => key.startsWith(prefix))) memory.delete(key);
  }

  try {
    const keys = await loadIndex();
    const matched: string[] = [];
    for (const key of keys) {
      if (active.some((prefix) => key.startsWith(prefix))) {
        matched.push(key);
      }
    }
    if (matched.length > 0) {
      for (const key of matched) keys.delete(key);
      await browser.storage.local.remove(matched.map(storageKey));
      await saveIndex(keys);
    }
  } catch {
    // ignora
  }
}

export async function cacheDeleteByPrefix(prefix: string): Promise<void> {
  return cacheDeleteByPrefixes([prefix]);
}

export async function cacheClear(): Promise<void> {
  memory.clear();
  inFlight.clear();
  indexLoadPromise = null;
  try {
    const area = browser.storage.local as unknown as StorageAreaWithGetKeys;
    let toRemove: string[];
    if (typeof area.getKeys === 'function') {
      try {
        toRemove = (await area.getKeys()).filter((key) => key.startsWith(CACHE_PREFIX));
      } catch {
        const keys = await loadIndex();
        toRemove = Array.from(keys).map(storageKey);
      }
    } else {
      const keys = await loadIndex();
      toRemove = Array.from(keys).map(storageKey);
    }
    if (toRemove.length > 0) await browser.storage.local.remove(toRemove);
    indexedKeys = new Set();
    await browser.storage.local.set({ [INDEX_KEY]: [] });
  } catch {
    indexedKeys = new Set();
  }
}

export function cacheStats(): { entries: number } {
  return { entries: memory.size };
}
