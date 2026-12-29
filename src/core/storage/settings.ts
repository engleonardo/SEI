import { browser } from 'wxt/browser';
import type { Settings } from '../domain/types';

export const SETTINGS_KEY = 'sei-flow:settings:v1';
export const DEFAULT_SETTINGS: Settings = {
  appKey: '',
  appToken: '',
  defaultBoardId: '',
  defaultBoardName: '',
  defaultListId: '',
  defaultListName: '',
  activatedOrigins: [],
  allSites: false,
  autoSeiHosts: true,
  theme: 'light',
  compact: true,
  notificationsEnabled: true,
  skipTrello: false,
  autoRefreshMinutes: 0,
  boardColors: {},
  boardColorCards: false,
  onboardingDone: false,
};

function sanitize(value: Partial<Settings> | null | undefined): Settings {
  return {
    ...DEFAULT_SETTINGS,
    ...(value ?? {}),
    theme: value?.theme === 'dark' || value?.theme === 'auto' ? value.theme : 'light',
    notificationsEnabled:
      typeof value?.notificationsEnabled === 'boolean' ? value.notificationsEnabled : true,
    skipTrello: value?.skipTrello === true,
    activatedOrigins: Array.isArray(value?.activatedOrigins)
      ? [
          ...new Set(
            value.activatedOrigins.filter((origin) => typeof origin === 'string' && origin.length > 0),
          ),
        ]
      : [],
    autoSeiHosts: value?.autoSeiHosts !== false,
    autoRefreshMinutes:
      typeof value?.autoRefreshMinutes === 'number' && value.autoRefreshMinutes >= 0
        ? value.autoRefreshMinutes
        : 0,
    boardColors: sanitizeBoardColors(value?.boardColors),
    boardColorCards: value?.boardColorCards === true,
    onboardingDone: value?.onboardingDone === true,
  };
}

/** Mantém apenas cores hexadecimais válidas, por id de quadro. */
export function sanitizeBoardColors(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') return {};
  const result: Record<string, string> = {};
  for (const [boardId, color] of Object.entries(value as Record<string, unknown>)) {
    if (
      typeof boardId === 'string' &&
      boardId.length > 0 &&
      typeof color === 'string' &&
      /^#[0-9a-f]{6}$/i.test(color)
    ) {
      result[boardId] = color.toLowerCase();
    }
  }
  return result;
}

const LEGACY_KEYS = ['appKey', 'appToken', 'defaultBoard', 'defaultList'] as const;

async function migrateLegacySettings(): Promise<Partial<Settings> | null> {
  try {
    const legacy = await browser.storage.sync.get([...LEGACY_KEYS]);
    if (!LEGACY_KEYS.some((key) => legacy?.[key] !== undefined)) return null;
    return {
      appKey: typeof legacy.appKey === 'string' ? legacy.appKey : '',
      appToken: typeof legacy.appToken === 'string' ? legacy.appToken : '',
      defaultBoardName: typeof legacy.defaultBoard === 'string' ? legacy.defaultBoard : '',
      defaultListName: typeof legacy.defaultList === 'string' ? legacy.defaultList : '',
    };
  } catch {
    return null;
  }
}

export async function getSettings(): Promise<Settings> {
  const stored = await browser.storage.local.get(SETTINGS_KEY);
  const current = stored[SETTINGS_KEY] as Partial<Settings> | undefined;
  if (current) return sanitize(current);

  const legacy = await migrateLegacySettings();
  const settings = sanitize(legacy);
  await browser.storage.local.set({ [SETTINGS_KEY]: settings });
  if (legacy) {
    // Credenciais antigas não podem continuar no storage.sync (seriam
    // replicadas entre dispositivos).
    try {
      await browser.storage.sync.remove([...LEGACY_KEYS]);
    } catch {
      // migração local já concluída
    }
  }
  return settings;
}

let writeQueue: Promise<unknown> = Promise.resolve();

function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(task, task);
  writeQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  return enqueueWrite(async () => {
    const current = await getSettings();
    const next = sanitize({ ...current, ...patch });
    await browser.storage.local.set({ [SETTINGS_KEY]: next });
    return next;
  });
}

export function clearSettings(): Promise<void> {
  return enqueueWrite(async () => {
    await browser.storage.local.remove(SETTINGS_KEY);
  });
}

export function normalizeOrigin(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function originPermissionPattern(origin: string): string {
  return `${origin}/*`;
}

export function isOriginActivated(url: string, settings: Settings): boolean {
  const origin = normalizeOrigin(url);
  if (!origin) return false;
  if (settings.allSites) return true;
  if (settings.autoSeiHosts && isSeiHost(origin)) return true;
  return settings.activatedOrigins.includes(origin);
}

/** Sites cujo host começa com "sei" (ex.: sei.ufsc.br, seiprocesos...). */
export function isSeiHost(url: string): boolean {
  const origin = normalizeOrigin(url);
  if (!origin) return false;
  try {
    return new URL(origin).hostname.toLowerCase().startsWith('sei');
  } catch {
    return false;
  }
}

export function addActivatedOrigin(settings: Settings, origin: string): Settings {
  const normalized = normalizeOrigin(origin);
  if (!normalized) return settings;
  if (settings.activatedOrigins.includes(normalized)) return settings;
  return { ...settings, activatedOrigins: [...settings.activatedOrigins, normalized] };
}

export function removeActivatedOrigin(settings: Settings, origin: string): Settings {
  const normalized = normalizeOrigin(origin);
  if (!normalized) return settings;
  return { ...settings, activatedOrigins: settings.activatedOrigins.filter((item) => item !== normalized) };
}

/**
 * Avisa quando as configurações mudam em outra página (ex.: tema alterado no painel
 * ou nas opções) para atualizar a interface já aberta.
 */
export function watchSettings(listener: (settings: Settings) => void): () => void {
  const onChanged = browser.storage?.onChanged;
  if (!onChanged?.addListener) return () => undefined;
  const handler = (changes: Record<string, { newValue?: unknown }>, area: string): void => {
    if (area !== 'local') return;
    const next = changes[SETTINGS_KEY]?.newValue;
    if (!next) return;
    listener(sanitize(next as Partial<Settings>));
  };
  onChanged.addListener(handler);
  return () => onChanged.removeListener(handler);
}
