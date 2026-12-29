import { browser } from 'wxt/browser';
import { getSettings, SETTINGS_KEY } from '../storage/settings';
import type { TrelloCredentials } from '../trello/client';
import { getAccessToken, refreshSession } from './oauth';
import { isExpiring, readSession, SESSION_KEY, type OAuthSession } from './session';

let cachedSession: OAuthSession | null | undefined = undefined;
let cachedManual: { key: string; token: string } | null = null;
let watcherRegistered = false;

function ensureWatcher(): void {
  if (watcherRegistered) return;
  const onChanged = browser.storage?.onChanged;
  if (!onChanged?.addListener) return;
  watcherRegistered = true;
  onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (SESSION_KEY in changes) cachedSession = undefined;
    if (SETTINGS_KEY in changes) cachedManual = null;
  });
}

export function clearCredentialsCache(): void {
  cachedSession = undefined;
  cachedManual = null;
}

/**
 * Fonte única das credenciais do Trello:
 * 1. se houver login OAuth, usa Bearer (renovando quando preciso);
 * 2. caso contrário, cai no APP-KEY/TOKEN manual.
 */
export async function loadTrelloCredentials(): Promise<TrelloCredentials> {
  ensureWatcher();
  if (cachedSession === undefined) {
    cachedSession = await readSession();
  }
  if (cachedSession) {
    if (!isExpiring(cachedSession)) return { accessToken: cachedSession.accessToken };
    cachedSession = undefined;
    return { accessToken: await getAccessToken() };
  }
  if (cachedManual === null) {
    const settings = await getSettings();
    cachedManual = { key: settings.appKey, token: settings.appToken };
  }
  return { key: cachedManual.key, token: cachedManual.token };
}

/** Força a renovação da sessão OAuth atual após um HTTP 401. */
export async function refreshTrelloCredentials(): Promise<boolean> {
  ensureWatcher();
  const session = await readSession();
  if (!session?.refreshToken) {
    cachedSession = null;
    return false;
  }
  try {
    const refreshed = await refreshSession(session);
    cachedSession = refreshed;
    return Boolean(refreshed.accessToken);
  } catch {
    cachedSession = undefined;
    return false;
  }
}
