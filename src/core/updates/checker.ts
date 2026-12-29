import { browser } from 'wxt/browser';
import { compareVersions } from './changelog';

const UPDATES_KEY = 'sei-flow:updates:v1';
const CHECK_TTL_MS = 12 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 8_000;

export const REMOTE_VERSION_URL = 'https://engleonardo.github.io/SEI/version.json';

export type BrowserStore = 'chrome' | 'firefox' | 'edge';

export const DEFAULT_STORE_URLS: Record<BrowserStore, string> = {
  chrome: 'https://chromewebstore.google.com/detail/sei-flow/kamlahkgnhciaakkjgihpocbndeogkbo',
  firefox: 'https://addons.mozilla.org/firefox/addon/sei-flow/',
  edge: 'https://microsoftedge.microsoft.com/addons/detail/sei-flow/oldelgnhidfmocoiliehmmckbimnlpfk',
};

export interface RemoteVersionInfo {
  version: string;
  releaseDate?: string;
  changelogUrl?: string;
  manualUrl?: string;
  stores?: Partial<Record<BrowserStore, string>>;
  highlights: string[];
}

export interface UpdateState {
  lastSeenVersion?: string;
  previousVersion?: string;
  pendingWhatsNew?: boolean;
  dismissedRemoteVersion?: string;
  lastCheckedAt?: number;
  remote?: RemoteVersionInfo | null;
}

export interface UpdateStatus {
  currentVersion: string;
  previousVersion?: string;
  showWhatsNew: boolean;
  updateAvailable: boolean;
  remote: RemoteVersionInfo | null;
  lastCheckedAt: number | null;
}

function safeHttpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

export function sanitizeRemoteVersion(raw: unknown): RemoteVersionInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const version = typeof record.version === 'string' ? record.version.trim().replace(/^v/i, '') : '';
  if (!/^\d+(\.\d+){1,3}$/.test(version)) return null;

  const storesRaw =
    record.stores && typeof record.stores === 'object'
      ? (record.stores as Record<string, unknown>)
      : {};
  const stores: Partial<Record<BrowserStore, string>> = {};
  for (const key of ['chrome', 'firefox', 'edge'] as const) {
    const url = safeHttpsUrl(storesRaw[key]);
    if (url) stores[key] = url;
  }

  const highlights = Array.isArray(record.highlights)
    ? record.highlights
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim().slice(0, 240))
        .filter(Boolean)
        .slice(0, 10)
    : [];

  return {
    version,
    releaseDate: typeof record.releaseDate === 'string' ? record.releaseDate.trim() : undefined,
    changelogUrl: safeHttpsUrl(record.changelogUrl),
    manualUrl: safeHttpsUrl(record.manualUrl),
    stores: Object.keys(stores).length > 0 ? stores : undefined,
    highlights,
  };
}

function currentManifestVersion(override?: string): string {
  if (override) return override.trim().replace(/^v/i, '');
  try {
    return browser.runtime.getManifest().version;
  } catch {
    return '0.0.0';
  }
}

async function readState(): Promise<UpdateState> {
  try {
    const stored = await browser.storage.local.get(UPDATES_KEY);
    const raw = stored[UPDATES_KEY];
    if (!raw || typeof raw !== 'object') return {};
    const record = raw as UpdateState;
    return {
      lastSeenVersion: typeof record.lastSeenVersion === 'string' ? record.lastSeenVersion : undefined,
      previousVersion: typeof record.previousVersion === 'string' ? record.previousVersion : undefined,
      pendingWhatsNew: Boolean(record.pendingWhatsNew),
      dismissedRemoteVersion:
        typeof record.dismissedRemoteVersion === 'string'
          ? record.dismissedRemoteVersion
          : undefined,
      lastCheckedAt:
        typeof record.lastCheckedAt === 'number' && Number.isFinite(record.lastCheckedAt)
          ? record.lastCheckedAt
          : undefined,
      remote: sanitizeRemoteVersion(record.remote),
    };
  } catch {
    return {};
  }
}

async function writeState(state: UpdateState): Promise<void> {
  try {
    await browser.storage.local.set({ [UPDATES_KEY]: state });
  } catch {
    // Falha de storage não deve bloquear a extensão.
  }
}

function toStatus(state: UpdateState, currentVersion: string): UpdateStatus {
  const remote = state.remote ?? null;
  const hasNewer = Boolean(remote && compareVersions(remote.version, currentVersion) > 0);
  const dismissed = Boolean(hasNewer && remote && state.dismissedRemoteVersion === remote.version);
  const showWhatsNew = Boolean(
    state.pendingWhatsNew && state.lastSeenVersion !== currentVersion,
  );
  return {
    currentVersion,
    previousVersion: state.previousVersion,
    showWhatsNew,
    updateAvailable: hasNewer && !dismissed,
    remote,
    lastCheckedAt: state.lastCheckedAt ?? null,
  };
}

export async function getUpdateStatus(versionOverride?: string): Promise<UpdateStatus> {
  const version = currentManifestVersion(versionOverride);
  const state = await readState();
  return toStatus(state, version);
}

export async function recordInstalledUpdate(
  previousVersion: string | undefined,
  versionOverride?: string,
): Promise<UpdateStatus> {
  const currentVersion = currentManifestVersion(versionOverride);
  const state = await readState();
  const prev = previousVersion?.trim().replace(/^v/i, '');
  const updated = !prev || compareVersions(currentVersion, prev) !== 0;
  const next: UpdateState = {
    ...state,
    previousVersion: prev || state.previousVersion,
    pendingWhatsNew: updated ? true : state.pendingWhatsNew,
    dismissedRemoteVersion:
      state.dismissedRemoteVersion &&
      compareVersions(state.dismissedRemoteVersion, currentVersion) <= 0
        ? undefined
        : state.dismissedRemoteVersion,
  };
  await writeState(next);
  return toStatus(next, currentVersion);
}

export async function recordFreshInstall(versionOverride?: string): Promise<UpdateStatus> {
  const currentVersion = currentManifestVersion(versionOverride);
  const state = await readState();
  const next: UpdateState = {
    ...state,
    lastSeenVersion: currentVersion,
    pendingWhatsNew: false,
  };
  await writeState(next);
  return toStatus(next, currentVersion);
}

export async function markWhatsNewSeen(versionOverride?: string): Promise<UpdateStatus> {
  const currentVersion = currentManifestVersion(versionOverride);
  const state = await readState();
  const next: UpdateState = {
    ...state,
    lastSeenVersion: currentVersion,
    pendingWhatsNew: false,
  };
  await writeState(next);
  return toStatus(next, currentVersion);
}

export async function dismissRemoteUpdate(
  remoteVersion: string,
  versionOverride?: string,
): Promise<UpdateStatus> {
  const currentVersion = currentManifestVersion(versionOverride);
  const state = await readState();
  const next: UpdateState = {
    ...state,
    dismissedRemoteVersion: remoteVersion.trim().replace(/^v/i, '') || undefined,
  };
  await writeState(next);
  return toStatus(next, currentVersion);
}

export async function checkForRemoteUpdate(options?: {
  force?: boolean;
  currentVersion?: string;
  fetcher?: typeof fetch;
}): Promise<UpdateStatus> {
  const currentVersion = currentManifestVersion(options?.currentVersion);
  const state = await readState();
  const now = Date.now();
  if (!options?.force && state.lastCheckedAt && now - state.lastCheckedAt < CHECK_TTL_MS) {
    return toStatus(state, currentVersion);
  }

  const fetchImpl = options?.fetcher ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return toStatus(state, currentVersion);
  }

  const controller = new AbortController();
  const timeout = globalThis.setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetchImpl(REMOTE_VERSION_URL, {
      method: 'GET',
      cache: 'no-cache',
      signal: controller.signal,
    });
    if (!response.ok) return toStatus(state, currentVersion);
    const json = (await response.json()) as unknown;
    const remote = sanitizeRemoteVersion(json);
    if (!remote) return toStatus(state, currentVersion);
    const next: UpdateState = {
      ...state,
      remote,
      lastCheckedAt: now,
    };
    await writeState(next);
    return toStatus(next, currentVersion);
  } catch {
    return toStatus(state, currentVersion);
  } finally {
    globalThis.clearTimeout(timeout);
  }
}

export function detectBrowserStore(userAgent?: string): BrowserStore {
  const ua = (userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '')).toLowerCase();
  if (ua.includes('edg/')) return 'edge';
  if (ua.includes('firefox/')) return 'firefox';
  return 'chrome';
}

export function getStoreUrl(remote: RemoteVersionInfo | null, store: BrowserStore): string {
  return remote?.stores?.[store] ?? DEFAULT_STORE_URLS[store];
}

export async function requestBrowserUpdateCheck(): Promise<string> {
  const runtime = (browser.runtime ?? null) as unknown as {
    requestUpdateCheck?: () => Promise<[string, unknown] | string> | void;
  };
  if (typeof runtime?.requestUpdateCheck !== 'function') return 'unsupported';
  try {
    const result = await runtime.requestUpdateCheck();
    if (Array.isArray(result) && typeof result[0] === 'string') return result[0];
    if (typeof result === 'string') return result;
    return 'requested';
  } catch {
    return 'unsupported';
  }
}
