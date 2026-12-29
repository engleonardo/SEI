import { browser } from 'wxt/browser';
import { loadTrelloCredentials, refreshTrelloCredentials } from '../auth/credentials';
import { defaultRules, type Rule } from '../domain/rules';
import type { Settings } from '../domain/types';
import { getRules, saveRules } from '../storage/rules';
import {
  listChecklistTemplates,
  replaceChecklistTemplates,
} from '../storage/checklist-templates';
import { getSettings, sanitizeBoardColors, saveSettings } from '../storage/settings';
import {
  applySeenProcesses,
  getSeenProcesses,
  mergeSeenProcesses,
} from '../storage/processes';
import { markSyncChanged } from '../storage/sync-tick';
import { TrelloClient } from '../trello/client';

/**
 * Sincronização de configurações entre navegadores usando o próprio Trello.
 *
 * O JSON fica em um quadro privado chamado "SEI Flow - Configurações", em
 * cartões `config:0`, `config:1`... (descrição em chunks) e `seen:0`... para
 * processos já vistos. Assim o mesmo usuário vê as mesmas regras e destino em
 * Chrome, Edge e Firefox, sem backend. Nenhum token é sincronizado.
 */

export const CONFIG_BOARD_NAME = 'SEI Flow - Configurações (não excluir)';

const EM_DASH = String.fromCharCode(0x2014);

const LEGACY_CONFIG_BOARD_NAMES = [
  `SEI Flow ${EM_DASH} Configurações`,
  `SEI Flow ${EM_DASH} Configurações (não excluir)`,
];
export const CONFIG_LIST_NAME = 'config';

const CARD_PREFIX = 'config:';
const SEEN_PREFIX = 'seen:';
const CHUNK_SIZE = 10_000;
const META_KEY = 'sei-flow:sync:config:v1';
const DIRTY_KEY = 'sei-flow:sync:config-dirty:v1';
const SEEN_DIRTY_KEY = 'sei-flow:sync:seen-dirty:v1';
const BACKUP_KEY = 'sei-flow:sync:config-backup:v1';
const MIN_INTERVAL_MS = 60_000;

function createClient(): TrelloClient {
  return new TrelloClient(loadTrelloCredentials, { onUnauthorized: refreshTrelloCredentials });
}

export const CONFIG_SCHEMA_VERSION = 2;

const KNOWN_CONFIG_KEYS = new Set(['v', 'updatedAt', 'rules', 'settings', 'templates', 'seen']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function extractExtraFields(source: Record<string, unknown>): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (KNOWN_CONFIG_KEYS.has(key) || FORBIDDEN_KEYS.has(key)) continue;
    extra[key] = value;
  }
  return extra;
}

function sanitizeExtraFields(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return extractExtraFields(value as Record<string, unknown>);
}

interface SyncMeta {
  boardId?: string;
  listId?: string;
  updatedAt: number;
  lastAttemptAt: number;
  extraFields?: Record<string, unknown>;
}

interface BoardLite {
  id: string;
  name: string;
}

interface ListLite {
  id: string;
  name: string;
}

interface CardLite {
  id: string;
  name: string;
  desc: string;
  idList: string;
}

interface RemoteConfig {
  v: number;
  updatedAt: number;
  rules: unknown;
  settings?: Partial<Settings>;
  templates?: unknown;
  /** Processos já vistos em formato legado (migrado automaticamente para `seen:*`). */
  seen?: Record<string, number>;
  /** Campos desconhecidos preservados de versões futuras ao reenviar `config:*`. */
  extraFields?: Record<string, unknown>;
}

interface RemoteState {
  boardId: string;
  listId: string;
  config: RemoteConfig | null;
  configCards: CardLite[];
  seenCards: CardLite[];
  seen: Record<string, number>;
}

function normalizeSeen(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object') return {};
  const result: Record<string, number> = {};
  for (const [number, at] of Object.entries(value as Record<string, unknown>)) {
    if (typeof at === 'number' && Number.isFinite(at)) result[number] = at;
  }
  return result;
}

function mergeSeenMaps(
  first: Record<string, number>,
  second: Record<string, number>,
): Record<string, number> {
  const result: Record<string, number> = { ...first };
  for (const [number, at] of Object.entries(second)) {
    if (!result[number] || at > result[number]) result[number] = at;
  }
  return result;
}

function seenMapsEqual(first: Record<string, number>, second: Record<string, number>): boolean {
  const keysA = Object.keys(first);
  const keysB = Object.keys(second);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (first[key] !== second[key]) return false;
  }
  return true;
}

export interface SyncResult {
  pulled: boolean;
  pushed: boolean;
  skipped?: boolean;
  updatedAt: number;
}

const DESTINATION_KEYS = ['defaultBoardId', 'defaultBoardName', 'defaultListId', 'defaultListName'] as const;

export function isConfigBoardName(name: string | undefined | null): boolean {
  const value = (name ?? '').trim();
  return value === CONFIG_BOARD_NAME || LEGACY_CONFIG_BOARD_NAMES.includes(value);
}

async function readMeta(): Promise<SyncMeta> {
  const stored = await browser.storage.local.get(META_KEY);
  const value = stored?.[META_KEY] as Partial<SyncMeta> | undefined;
  return {
    boardId: typeof value?.boardId === 'string' ? value.boardId : undefined,
    listId: typeof value?.listId === 'string' ? value.listId : undefined,
    updatedAt: typeof value?.updatedAt === 'number' && Number.isFinite(value.updatedAt) ? value.updatedAt : 0,
    lastAttemptAt:
      typeof value?.lastAttemptAt === 'number' && Number.isFinite(value.lastAttemptAt)
        ? value.lastAttemptAt
        : 0,
    extraFields: sanitizeExtraFields(value?.extraFields),
  };
}

async function writeMeta(meta: SyncMeta): Promise<void> {
  await browser.storage.local.set({ [META_KEY]: meta });
}

async function readDirty(): Promise<boolean> {
  const stored = await browser.storage.local.get(DIRTY_KEY);
  return stored?.[DIRTY_KEY] === true;
}

async function markDirty(): Promise<void> {
  await browser.storage.local.set({ [DIRTY_KEY]: true });
}

async function clearDirty(): Promise<void> {
  await browser.storage.local.remove(DIRTY_KEY);
}

async function readSeenDirty(): Promise<boolean> {
  const stored = await browser.storage.local.get(SEEN_DIRTY_KEY);
  return stored?.[SEEN_DIRTY_KEY] === true;
}

async function markSeenDirty(): Promise<void> {
  await browser.storage.local.set({ [SEEN_DIRTY_KEY]: true });
}

async function clearSeenDirty(): Promise<void> {
  await browser.storage.local.remove(SEEN_DIRTY_KEY);
}

async function findBoard(client: TrelloClient): Promise<BoardLite | null> {
  // O ID salvo no meta continua válido mesmo se o quadro for renomeado; usar o
  // nome sozinho criaria um segundo quadro de configuração.
  const meta = await readMeta();
  if (meta.boardId) {
    try {
      const board = await client.get<BoardLite>(`/boards/${meta.boardId}`, {
        fields: 'id,name',
      });
      if (board?.id) {
        if (board.name !== CONFIG_BOARD_NAME && isConfigBoardName(board.name)) {
          await client.put(`/boards/${board.id}`, { name: CONFIG_BOARD_NAME });
          board.name = CONFIG_BOARD_NAME;
        }
        return board;
      }
    } catch {
      // quadro removido/fechado: tenta pelo nome abaixo
    }
  }

  const boards = await client.get<BoardLite[]>('/members/me/boards', {
    filter: 'all',
    fields: 'id,name',
  });
  const found = (boards ?? []).find((board) => isConfigBoardName(board.name));
  if (!found) return null;
  if (found.name !== CONFIG_BOARD_NAME) {
    // Migra o nome antigo (com travessão) para o novo padrão.
    await client.put(`/boards/${found.id}`, { name: CONFIG_BOARD_NAME });
    found.name = CONFIG_BOARD_NAME;
  }
  return found;
}

async function findList(client: TrelloClient, boardId: string): Promise<ListLite | null> {
  const meta = await readMeta();
  if (meta.listId) {
    try {
      const list = await client.get<ListLite>(`/lists/${meta.listId}`, {
        fields: 'id,name',
      });
      if (list?.id) return list;
    } catch {
      // lista removida: tenta pelo nome abaixo
    }
  }

  const lists = await client.get<ListLite[]>(`/boards/${boardId}/lists`, {
    fields: 'id,name',
  });
  return (lists ?? []).find((list) => list.name === CONFIG_LIST_NAME) ?? null;
}

async function ensureBoard(client: TrelloClient): Promise<BoardLite> {
  const found = await findBoard(client);
  if (found) return found;
  return client.post<BoardLite>('/boards', {
    name: CONFIG_BOARD_NAME,
    prefs_permissionLevel: 'private',
  });
}

async function ensureList(client: TrelloClient, boardId: string): Promise<ListLite> {
  const found = await findList(client, boardId);
  if (found) return found;
  return client.post<ListLite>(`/boards/${boardId}/lists`, { name: CONFIG_LIST_NAME });
}

function parseRemote(json: string): RemoteConfig | null {
  try {
    const parsed = JSON.parse(json) as Partial<RemoteConfig> & Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (typeof parsed.updatedAt !== 'number' || !Number.isFinite(parsed.updatedAt)) return null;
    return {
      v: typeof parsed.v === 'number' && Number.isFinite(parsed.v) ? parsed.v : 1,
      updatedAt: parsed.updatedAt,
      rules: Array.isArray(parsed.rules) ? parsed.rules : undefined,
      settings: parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : {},
      templates: Array.isArray(parsed.templates) ? parsed.templates : undefined,
      seen: normalizeSeen(parsed.seen),
      extraFields: extractExtraFields(parsed),
    };
  } catch {
    return null;
  }
}

function parseRemoteSeen(json: string): Record<string, number> {
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    if ('seen' in parsed) {
      const value = (parsed as { seen?: unknown }).seen;
      if (value && typeof value === 'object') return normalizeSeen(value);
    }
    return normalizeSeen(parsed);
  } catch {
    return {};
  }
}

function splitCards(cards: CardLite[], listId: string): { configCards: CardLite[]; seenCards: CardLite[] } {
  const inList = cards.filter((card) => card.idList === listId);
  const configCards = inList
    .filter((card) => card.name.startsWith(CARD_PREFIX))
    .sort((a, b) => Number(a.name.slice(CARD_PREFIX.length)) - Number(b.name.slice(CARD_PREFIX.length)));
  const seenCards = inList
    .filter((card) => card.name.startsWith(SEEN_PREFIX))
    .sort((a, b) => Number(a.name.slice(SEEN_PREFIX.length)) - Number(b.name.slice(SEEN_PREFIX.length)));
  return { configCards, seenCards };
}

function buildRemoteState(boardId: string, listId: string, cards: CardLite[]): RemoteState {
  const { configCards, seenCards } = splitCards(cards, listId);
  const config =
    configCards.length > 0 ? parseRemote(configCards.map((card) => card.desc).join('')) : null;
  const seenFromCards =
    seenCards.length > 0 ? parseRemoteSeen(seenCards.map((card) => card.desc).join('')) : {};
  const seen = mergeSeenMaps(normalizeSeen(config?.seen), seenFromCards);
  return { boardId, listId, config, configCards, seenCards, seen };
}

async function readRemoteState(client: TrelloClient): Promise<RemoteState | null> {
  const meta = await readMeta();
  // Caminho rápido: com boardId/listId já conhecidos, busca os cartões em 1 GET.
  if (meta.boardId && meta.listId) {
    try {
      const cards = await client.get<CardLite[]>(`/boards/${meta.boardId}/cards`, {
        fields: 'id,name,desc,idList',
      });
      if (Array.isArray(cards) && cards.some((card) => card.idList === meta.listId)) {
        return buildRemoteState(meta.boardId, meta.listId, cards);
      }
    } catch {
      // quadro removido/fechado: cai no lookup completo abaixo
    }
  }

  const board = await findBoard(client);
  if (!board) return null;
  const list = await findList(client, board.id);
  if (!list) return null;

  const cards = await client.get<CardLite[]>(`/boards/${board.id}/cards`, {
    fields: 'id,name,desc,idList',
  });
  return buildRemoteState(board.id, list.id, cards ?? []);
}

async function writeChunks(
  client: TrelloClient,
  listId: string,
  prefix: string,
  existingCards: CardLite[],
  json: string,
): Promise<void> {
  const chunks: string[] = [];
  for (let index = 0; index < json.length; index += CHUNK_SIZE) {
    chunks.push(json.slice(index, index + CHUNK_SIZE));
  }
  if (chunks.length === 0) chunks.push('');

  const byName = new Map<string, CardLite>();
  const surplus: CardLite[] = [];
  for (const card of existingCards) {
    const rawIndex = card.name.slice(prefix.length);
    const parsedIndex = Number(rawIndex);
    const validIndex =
      rawIndex !== '' &&
      Number.isInteger(parsedIndex) &&
      parsedIndex >= 0 &&
      parsedIndex < chunks.length &&
      card.name === `${prefix}${parsedIndex}`;
    if (validIndex && !byName.has(card.name)) {
      byName.set(card.name, card);
    } else {
      surplus.push(card);
    }
  }

  // Fase 1: atualiza in-place via PUT ou cria chunks novos antes de remover excedentes.
  for (const [index, chunk] of chunks.entries()) {
    const name = `${prefix}${index}`;
    const existing = byName.get(name);
    if (existing) {
      if (existing.desc !== chunk || existing.name !== name) {
        await client.put(`/cards/${existing.id}`, { name, desc: chunk });
      }
    } else {
      await client.post('/cards', {
        name,
        desc: chunk,
        idList: listId,
      });
    }
  }

  // Fase 2: remove chunks excedentes/duplicados somente após todas as gravações terem sucesso.
  for (const card of surplus) {
    await client.delete(`/cards/${card.id}`);
  }
}

async function writeRemoteConfig(
  client: TrelloClient,
  config: RemoteConfig,
  remote?: RemoteState | null,
): Promise<{ boardId: string; listId: string; seenCards: CardLite[] }> {
  let boardId: string;
  let listId: string;
  let configCards: CardLite[];
  let seenCards: CardLite[];

  if (remote) {
    boardId = remote.boardId;
    listId = remote.listId;
    configCards = remote.configCards;
    seenCards = remote.seenCards;
  } else {
    const board = await ensureBoard(client);
    const list = await ensureList(client, board.id);
    boardId = board.id;
    listId = list.id;
    const cards = await client.get<CardLite[]>(`/boards/${board.id}/cards`, {
      fields: 'id,name,desc,idList',
    });
    const split = splitCards(cards ?? [], list.id);
    configCards = split.configCards;
    seenCards = split.seenCards;
  }

  // `seen` é sincronizado em cartões `seen:*` separados para manter `config:*` enxuto.
  // Campos desconhecidos de versões futuras são reemitidos para evitar perda de dados.
  const { seen: _seen, extraFields, ...configWithoutSeen } = config;
  const serialized = {
    ...(extraFields ?? {}),
    ...configWithoutSeen,
    v: CONFIG_SCHEMA_VERSION,
  };
  await writeChunks(client, listId, CARD_PREFIX, configCards, JSON.stringify(serialized));
  return { boardId, listId, seenCards };
}

async function writeRemoteSeen(
  client: TrelloClient,
  seen: Record<string, number>,
  target: { listId: string; seenCards: CardLite[] },
): Promise<void> {
  if (Object.keys(seen).length === 0) return;
  const payload = JSON.stringify({ v: 1, updatedAt: Date.now(), seen });
  await writeChunks(client, target.listId, SEEN_PREFIX, target.seenCards, payload);
}

async function localSnapshot(): Promise<RemoteConfig> {
  const [rules, settings, templates, seen, meta] = await Promise.all([
    getRules(),
    getSettings(),
    listChecklistTemplates(),
    getSeenProcesses(),
    readMeta(),
  ]);
  const destination: Partial<Settings> = {};
  for (const key of DESTINATION_KEYS) {
    if (typeof settings[key] === 'string') destination[key] = settings[key] as string;
  }
  // Sempre inclui o mapa (mesmo vazio) para que remover a última cor sincronize a remoção.
  destination.boardColors = settings.boardColors ?? {};
  destination.boardColorCards = settings.boardColorCards === true;
  return {
    v: CONFIG_SCHEMA_VERSION,
    updatedAt: Date.now(),
    rules,
    settings: destination,
    templates,
    seen,
    extraFields: meta.extraFields,
  };
}

function ruleSignature(rule: Record<string, unknown>): string {
  return JSON.stringify({
    id: rule.id,
    name: rule.name,
    enabled: rule.enabled,
    boardId: rule.boardId,
    trigger: rule.trigger,
    actions: rule.actions,
    requiresSeiLink: rule.requiresSeiLink !== false,
  });
}

function isDefaultSeed(rules: RemoteConfig['rules']): boolean {
  if (!Array.isArray(rules) || rules.length === 0) return false;
  const defaults = new Map(
    defaultRules().map((rule) => [rule.id, ruleSignature(rule as unknown as Record<string, unknown>)]),
  );
  if (rules.length !== defaults.size) return false;
  return rules.every((rule) => {
    if (!rule || typeof rule !== 'object') return false;
    const item = rule as Record<string, unknown>;
    return defaults.get(String(item.id)) === ruleSignature(item);
  });
}

interface ConfigBackup {
  owner?: string;
  at: number;
  rules: unknown;
  settings: Partial<Settings>;
  templates?: unknown;
  seen?: Record<string, number>;
}

/**
 * Salva uma cópia local antes do logout, caso o push final falhe (offline).
 * Fica fora das chaves ativas, então a interface não mostra resquício.
 */
export async function backupLocalConfig(owner?: string): Promise<void> {
  const snapshot = await localSnapshot();
  const backup: ConfigBackup = {
    owner,
    at: Date.now(),
    rules: snapshot.rules,
    settings: snapshot.settings ?? {},
    templates: snapshot.templates,
    seen: snapshot.seen,
  };
  await browser.storage.local.set({ [BACKUP_KEY]: backup });
}

/**
 * Restaura a cópia local apenas para o mesmo dono. Se for de outra conta,
 * descarta para não vazar configuração entre usuários.
 */
export async function restoreLocalConfig(owner?: string): Promise<boolean> {
  const stored = await browser.storage.local.get(BACKUP_KEY);
  const backup = stored?.[BACKUP_KEY] as Partial<ConfigBackup> | undefined;
  if (!backup) return false;
  if (!owner) return false;
  if (backup.owner !== owner) {
    await browser.storage.local.remove(BACKUP_KEY);
    return false;
  }
  await saveRules(Array.isArray(backup.rules) ? backup.rules : []);
  if (Array.isArray(backup.templates)) {
    await replaceChecklistTemplates(backup.templates);
  }
  const patch = nonEmptySettings(backup.settings);
  if (Object.keys(patch).length > 0) await saveSettings(patch);
  if (backup.seen && typeof backup.seen === 'object') {
    const seen = normalizeSeen(backup.seen);
    await mergeSeenProcesses(seen);
    await applySeenProcesses(seen);
  }
  await browser.storage.local.remove(BACKUP_KEY);
  await markDirty();
  return true;
}

export async function clearLocalConfigBackup(): Promise<void> {
  await browser.storage.local.remove(BACKUP_KEY);
}

function isMeaningful(config: RemoteConfig): boolean {
  if (isDefaultSeed(config.rules)) return false;
  if (Array.isArray(config.rules) && config.rules.length > 0) return true;
  if (Array.isArray(config.templates) && config.templates.length > 0) return true;
  const settings = config.settings ?? {};
  return Boolean(settings.defaultBoardId && settings.defaultListId);
}

function nonEmptySettings(settings: Partial<Settings> | undefined): Partial<Settings> {
  const result: Partial<Settings> = {};
  const target = result as Record<string, unknown>;
  for (const key of DESTINATION_KEYS) {
    const value = settings?.[key];
    if (typeof value === 'string' && value) target[key] = value;
  }
  if (settings?.boardColors && typeof settings.boardColors === 'object') {
    // Mapa vazio é intencional: o usuário removeu as cores e os outros navegadores devem limpar também.
    result.boardColors = sanitizeBoardColors(settings.boardColors);
  }
  if (typeof settings?.boardColorCards === 'boolean') {
    result.boardColorCards = settings.boardColorCards;
  }
  return result;
}

async function applyRemoteSeen(remoteSeen: Record<string, number>): Promise<void> {
  if (Object.keys(remoteSeen).length === 0) return;
  await mergeSeenProcesses(remoteSeen);
  const changed = await applySeenProcesses(remoteSeen);
  if (changed) await markSyncChanged();
}

/**
 * Evita que um navegador novo (meta 0) empurre as regras padrão/sem modelos
 * por cima da configuração real. Na primeira gravação, regras e modelos vêm do
 * remoto; o destino local que o usuário acabou de salvar continua vencendo.
 */
async function mergeSnapshotForPush(
  client: TrelloClient,
  existingRemote?: RemoteState | null,
): Promise<{ snapshot: RemoteConfig; remote: RemoteState | null; mergedSeen: Record<string, number> }> {
  const meta = await readMeta();
  const remote = existingRemote !== undefined ? existingRemote : await readRemoteState(client);
  if (remote?.config) {
    await repairMissingRules(remote.config);
    await repairMissingTemplates(remote.config);
  }
  const snapshot = await localSnapshot();
  const remoteSeen = remote?.seen ?? {};
  await applyRemoteSeen(remoteSeen);
  const mergedSeen = mergeSeenMaps(snapshot.seen ?? {}, remoteSeen);
  const mergedExtraFields = {
    ...(snapshot.extraFields ?? {}),
    ...(remote?.config?.extraFields ?? {}),
  };
  if (meta.updatedAt !== 0 || !remote?.config) {
    return {
      snapshot: { ...snapshot, seen: mergedSeen, extraFields: mergedExtraFields },
      remote,
      mergedSeen,
    };
  }

  const localRules = snapshot.rules;
  const remoteRules = remote.config.rules;
  const localRulesAreSeed =
    !Array.isArray(localRules) || localRules.length === 0 || isDefaultSeed(localRules);
  const useRemoteRules =
    localRulesAreSeed && Array.isArray(remoteRules) && remoteRules.length > 0;

  const localTemplates = Array.isArray(snapshot.templates) ? snapshot.templates : [];
  const remoteTemplates = Array.isArray(remote.config.templates)
    ? remote.config.templates
    : [];
  const useRemoteTemplates = localTemplates.length === 0 && remoteTemplates.length > 0;

  const localSettings = nonEmptySettings(snapshot.settings);
  const remoteSettings = remote.config.settings ?? {};
  // Navegador novo (meta 0): cores padrão/vazias não podem apagar as cores reais do remoto.
  if (
    localSettings.boardColors &&
    Object.keys(localSettings.boardColors).length === 0 &&
    remoteSettings.boardColors &&
    Object.keys(remoteSettings.boardColors).length > 0
  ) {
    delete localSettings.boardColors;
  }
  if (
    localSettings.boardColorCards === false &&
    typeof remoteSettings.boardColorCards === 'boolean'
  ) {
    delete localSettings.boardColorCards;
  }
  const merged: RemoteConfig = {
    v: CONFIG_SCHEMA_VERSION,
    updatedAt: Date.now(),
    rules: useRemoteRules ? remoteRules : snapshot.rules,
    settings: { ...remoteSettings, ...localSettings },
    templates: useRemoteTemplates ? remoteTemplates : snapshot.templates,
    seen: mergedSeen,
    extraFields: mergedExtraFields,
  };

  if (useRemoteRules) await saveRules(remoteRules as Rule[]);
  if (useRemoteTemplates) await replaceChecklistTemplates(remoteTemplates);
  // Preserva localmente o que veio do remoto (ex.: cores dos quadros) para o
  // próximo push deste navegador não apagar a configuração real.
  await saveSettings(merged.settings ?? {});
  if (useRemoteRules || useRemoteTemplates) await markSyncChanged();
  return { snapshot: merged, remote, mergedSeen };
}

/**
 * Repara navegadores que já sincronizaram antes de os modelos chegarem ao
 * remoto: se uma regra aponta para um modelo e a lista local está vazia,
 * recupera os modelos do quadro de configuração.
 */
async function repairMissingTemplates(config: RemoteConfig): Promise<void> {
  const remoteTemplates = Array.isArray(config.templates) ? config.templates : [];
  if (remoteTemplates.length === 0) return;
  const local = await listChecklistTemplates();
  if (local.length > 0) return;
  const rules = await getRules();
  const referencesTemplate = rules.some((rule) =>
    rule.actions.some(
      (action) =>
        action.type === 'applyChecklist' && Boolean(action.templateId || action.templateName),
    ),
  );
  if (!referencesTemplate) return;
  await replaceChecklistTemplates(remoteTemplates);
  await markSyncChanged();
}

/**
 * Repara o caso em que o navegador já tinha marcado um sync, mas as regras
 * locais ainda são só o seed padrão (primeiro push antes do pull). Não mexe
 * quando o usuário realmente apagou todas as regras: nesse caso o storage
 * guarda um array vazio, que não é reconhecido como seed.
 */
async function repairMissingRules(config: RemoteConfig): Promise<void> {
  const remoteRules = config.rules;
  if (!Array.isArray(remoteRules) || remoteRules.length === 0) return;
  const local = await getRules();
  if (!isDefaultSeed(local)) return;
  await saveRules(remoteRules as Rule[]);
  await markSyncChanged();
}

async function applyRemote(config: RemoteConfig): Promise<void> {
  // Configuração remota sem `rules` (versão antiga/parcial) preserva as regras
  // locais, assim como já acontece com os modelos.
  if (Array.isArray(config.rules)) await saveRules(config.rules as Rule[]);
  // Configuração antiga (1.8.0) não tem modelos; nesse caso preserva os locais.
  if (Array.isArray(config.templates)) {
    await replaceChecklistTemplates(config.templates);
  }
  const patch = nonEmptySettings(config.settings);
  if (Object.keys(patch).length > 0) await saveSettings(patch);
  await applyRemoteSeen(normalizeSeen(config.seen));
}

async function pushConfig(
  client: TrelloClient,
  mergeRemote = false,
  existingRemote?: RemoteState | null,
): Promise<SyncResult> {
  let snapshot: RemoteConfig;
  let remote: RemoteState | null;
  let mergedSeen: Record<string, number>;

  if (mergeRemote) {
    const merged = await mergeSnapshotForPush(client, existingRemote);
    snapshot = merged.snapshot;
    remote = merged.remote;
    mergedSeen = merged.mergedSeen;
  } else {
    remote = existingRemote ?? null;
    snapshot = await localSnapshot();
    mergedSeen = mergeSeenMaps(snapshot.seen ?? {}, remote?.seen ?? {});
  }

  const info = await writeRemoteConfig(client, snapshot, remote);
  const seenDirty = await readSeenDirty();
  const hasSeen = Object.keys(mergedSeen).length > 0;
  const remoteSeen = remote?.seen ?? {};
  const needsSeenWrite =
    hasSeen &&
    (seenDirty ||
      !seenMapsEqual(mergedSeen, remoteSeen) ||
      (info.seenCards.length === 0 && Object.keys(remoteSeen).length > 0));
  if (needsSeenWrite) {
    await writeRemoteSeen(client, mergedSeen, info);
    await clearSeenDirty();
  } else if (seenDirty && !hasSeen) {
    await clearSeenDirty();
  }

  await writeMeta({
    boardId: info.boardId,
    listId: info.listId,
    updatedAt: snapshot.updatedAt,
    lastAttemptAt: Date.now(),
    extraFields: snapshot.extraFields,
  });
  pendingPush = false;
  await clearDirty();
  return { pulled: false, pushed: true, updatedAt: snapshot.updatedAt };
}

let syncChain: Promise<unknown> = Promise.resolve();

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = syncChain.then(task, task);
  syncChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** Envia o estado local agora (usado após salvar regras/destino). */
export function pushConfigNow(): Promise<SyncResult> {
  return enqueue(async () => {
    const settings = await getSettings();
    if (settings.skipTrello) {
      const meta = await readMeta();
      return { pulled: false, pushed: false, skipped: true, updatedAt: meta.updatedAt };
    }
    const client = createClient();
    return pushConfig(client, true);
  });
}

/**
 * Pull/push conforme o mais recente. A primeira sincronização de um navegador
 * vazio não sobrescreve o Trello com as regras padrão.
 */
async function runSync(options: { force?: boolean } = {}): Promise<SyncResult> {
  // O modo sem Trello é 100% local: nunca lê nem grava na conta.
  const settings = await getSettings();
  if (settings.skipTrello) {
    const meta = await readMeta();
    return { pulled: false, pushed: false, skipped: true, updatedAt: meta.updatedAt };
  }

  const client = createClient();
  if (pendingPush) {
    // Mudança local ainda não enviada: envia antes de qualquer pull, mas sem
    // apagar regras/modelos que só existem no remoto (primeiro sync).
    return pushConfig(client, true);
  }

  const meta = await readMeta();
  const dirty = await readDirty();
  const seenDirty = await readSeenDirty();
  const now = Date.now();
  if (dirty) return pushConfig(client, true);
  if (!options.force && !seenDirty && meta.lastAttemptAt && now - meta.lastAttemptAt < MIN_INTERVAL_MS) {
    return { pulled: false, pushed: false, skipped: true, updatedAt: meta.updatedAt };
  }

  const remote = await readRemoteState(client);
  if (remote?.config) {
    await repairMissingRules(remote.config);
    await repairMissingTemplates(remote.config);
  }

  if (!remote || !remote.config) {
    if (remote) await applyRemoteSeen(remote.seen);
    const snapshot = await localSnapshot();
    if (!isMeaningful(snapshot)) {
      if (seenDirty) await clearSeenDirty();
      await writeMeta({ ...meta, lastAttemptAt: now });
      return { pulled: false, pushed: false, skipped: true, updatedAt: meta.updatedAt };
    }
    return pushConfig(client, false, remote);
  }

  const { config, boardId, listId } = remote;
  await applyRemoteSeen(remote.seen);

  if (config.updatedAt > meta.updatedAt) {
    // Uma edição local pode ter acontecido durante a leitura do remoto. Nesse
    // caso não sobrescreva o que o usuário acabou de salvar.
    if (pendingPush || (await readDirty())) {
      return { pulled: false, pushed: false, skipped: true, updatedAt: meta.updatedAt };
    }
    await applyRemote(config);
    if (seenDirty) {
      const mergedSeen = mergeSeenMaps(remote.seen, await getSeenProcesses());
      if (Object.keys(mergedSeen).length > 0) {
        await writeRemoteSeen(client, mergedSeen, remote);
      }
      await clearSeenDirty();
    }
    await markSyncChanged();
    await writeMeta({
      boardId,
      listId,
      updatedAt: config.updatedAt,
      lastAttemptAt: now,
      extraFields: config.extraFields,
    });
    return { pulled: true, pushed: false, updatedAt: config.updatedAt };
  }

  if (meta.updatedAt > config.updatedAt) {
    return pushConfig(client, true, remote);
  }

  if (seenDirty) {
    const mergedSeen = mergeSeenMaps(remote.seen, await getSeenProcesses());
    if (Object.keys(mergedSeen).length > 0) {
      await writeRemoteSeen(client, mergedSeen, remote);
    }
    await clearSeenDirty();
  }

  await writeMeta({
    boardId,
    listId,
    updatedAt: config.updatedAt,
    lastAttemptAt: now,
    extraFields: config.extraFields ?? meta.extraFields,
  });
  return { pulled: false, pushed: false, updatedAt: config.updatedAt };
}

/** Serializa sync/push (login, painel, alarme e logout) para não corromper o quadro. */
export function syncConfig(options: { force?: boolean } = {}): Promise<SyncResult> {
  return enqueue(() => runSync(options));
}

let pushTimer: ReturnType<typeof setTimeout> | null = null;
let pendingPush = false;

/** Agenda um push depois de mudanças em processos vistos (debounce). */
let seenPushTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Envia apenas o mapa de processos vistos no cartão `seen:*`, preservando
 * regras/modelos/destino em `config:*` sem alterar `config.updatedAt`.
 */
export function queueSeenSync(): void {
  void markSeenDirty().catch(() => undefined);
  if (seenPushTimer) clearTimeout(seenPushTimer);
  seenPushTimer = setTimeout(() => {
    seenPushTimer = null;
    void pushSeenConfigNow().catch(() => undefined);
  }, 1_500);
}

async function pushSeenConfigNow(): Promise<void> {
  return enqueue(async () => {
    const settings = await getSettings();
    if (settings.skipTrello) return;
    const client = createClient();
    const remote = await readRemoteState(client);
    if (!remote) {
      await clearSeenDirty();
      return;
    }
    await applyRemoteSeen(remote.seen);
    const localSeen = await getSeenProcesses();
    const mergedSeen = mergeSeenMaps(remote.seen, localSeen);
    if (Object.keys(mergedSeen).length > 0) {
      await writeRemoteSeen(client, mergedSeen, remote);
    }
    await clearSeenDirty();
    const meta = await readMeta();
    // Mantém o updatedAt local: este navegador ainda precisa puxar a configuração
    // remota (regras/destino/cores) na próxima sincronização, só a ciência foi enviada.
    await writeMeta({
      ...meta,
      boardId: remote.boardId,
      listId: remote.listId,
      lastAttemptAt: Date.now(),
    });
  });
}

export function queueConfigSync(options: { immediate?: boolean } = {}): void {
  pendingPush = true;
  void markDirty().catch(() => undefined);
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
  if (options.immediate) {
    // Destino/lista padrão precisa ir para o quadro de configuração agora:
    // não pode depender do debounce se a aba for fechada em seguida.
    void pushConfigNow().catch(() => undefined);
    return;
  }
  pushTimer = setTimeout(() => {
    pushTimer = null;
    void pushConfigNow().catch(() => undefined);
  }, 1_500);
}

/** Cancela pushes pendentes (usado no logout, antes de limpar os dados). */
export function cancelConfigSync(): void {
  pendingPush = false;
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
  if (seenPushTimer) {
    clearTimeout(seenPushTimer);
    seenPushTimer = null;
  }
}

/** Esquece a última sincronização para o próximo login puxar do Trello. */
export async function clearConfigSyncMeta(): Promise<void> {
  await browser.storage.local.remove([META_KEY, DIRTY_KEY, SEEN_DIRTY_KEY]);
}
