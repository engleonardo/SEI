import { browser } from 'wxt/browser';
import { loadTrelloCredentials } from '../auth/credentials';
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
 * cartões `config:0`, `config:1`... (descrição em chunks). Assim o mesmo
 * usuário vê as mesmas regras e destino em Chrome, Edge e Firefox, sem backend.
 * Nenhum token é sincronizado.
 */

export const CONFIG_BOARD_NAME = 'SEI Flow - Configurações (não excluir)';

const EM_DASH = String.fromCharCode(0x2014);

const LEGACY_CONFIG_BOARD_NAMES = [
  `SEI Flow ${EM_DASH} Configurações`,
  `SEI Flow ${EM_DASH} Configurações (não excluir)`,
];
export const CONFIG_LIST_NAME = 'config';

const CARD_PREFIX = 'config:';
const CHUNK_SIZE = 10_000;
const META_KEY = 'sei-flow:sync:config:v1';
const DIRTY_KEY = 'sei-flow:sync:config-dirty:v1';
const BACKUP_KEY = 'sei-flow:sync:config-backup:v1';
const MIN_INTERVAL_MS = 60_000;

interface SyncMeta {
  boardId?: string;
  listId?: string;
  updatedAt: number;
  lastAttemptAt: number;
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
  /** Processos já vistos em algum navegador (número para horário da ciência). */
  seen?: Record<string, number>;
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
    const parsed = JSON.parse(json) as Partial<RemoteConfig>;
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.updatedAt !== 'number' || !Number.isFinite(parsed.updatedAt)) return null;
    return {
      v: typeof parsed.v === 'number' ? parsed.v : 1,
      updatedAt: parsed.updatedAt,
      rules: Array.isArray(parsed.rules) ? parsed.rules : undefined,
      settings: parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : {},
      templates: Array.isArray(parsed.templates) ? parsed.templates : undefined,
      seen: normalizeSeen(parsed.seen),
    };
  } catch {
    return null;
  }
}

async function readRemote(
  client: TrelloClient,
): Promise<{ config: RemoteConfig; boardId: string; listId: string } | null> {
  const board = await findBoard(client);
  if (!board) return null;
  const list = await findList(client, board.id);
  if (!list) return null;

  const cards = await client.get<CardLite[]>(`/boards/${board.id}/cards`, {
    fields: 'id,name,desc,idList',
  });
  const chunks = (cards ?? [])
    .filter((card) => card.idList === list.id && card.name.startsWith(CARD_PREFIX))
    .sort((a, b) => Number(a.name.slice(CARD_PREFIX.length)) - Number(b.name.slice(CARD_PREFIX.length)));
  if (chunks.length === 0) return null;

  const config = parseRemote(chunks.map((card) => card.desc).join(''));
  if (!config) return null;
  return { config, boardId: board.id, listId: list.id };
}

async function writeRemote(
  client: TrelloClient,
  config: RemoteConfig,
): Promise<{ boardId: string; listId: string }> {
  const board = await ensureBoard(client);
  const list = await ensureList(client, board.id);

  const cards = await client.get<CardLite[]>(`/boards/${board.id}/cards`, {
    fields: 'id,name,desc,idList',
  });
  const existing = (cards ?? []).filter(
    (card) => card.idList === list.id && card.name.startsWith(CARD_PREFIX),
  );
  for (const card of existing) {
    await client.delete(`/cards/${card.id}`);
  }

  const json = JSON.stringify(config);
  const chunks: string[] = [];
  for (let index = 0; index < json.length; index += CHUNK_SIZE) {
    chunks.push(json.slice(index, index + CHUNK_SIZE));
  }
  for (const [index, chunk] of chunks.entries()) {
    await client.post('/cards', {
      name: `${CARD_PREFIX}${index}`,
      desc: chunk,
      idList: list.id,
    });
  }

  return { boardId: board.id, listId: list.id };
}

async function localSnapshot(): Promise<RemoteConfig> {
  const [rules, settings, templates, seen] = await Promise.all([
    getRules(),
    getSettings(),
    listChecklistTemplates(),
    getSeenProcesses(),
  ]);
  const destination: Partial<Settings> = {};
  for (const key of DESTINATION_KEYS) {
    if (typeof settings[key] === 'string') destination[key] = settings[key] as string;
  }
  // Sempre inclui o mapa (mesmo vazio) para que remover a última cor sincronize a remoção.
  destination.boardColors = settings.boardColors ?? {};
  destination.boardColorCards = settings.boardColorCards === true;
  return { v: 1, updatedAt: Date.now(), rules, settings: destination, templates, seen };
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

/**
 * Evita que um navegador novo (meta 0) empurre as regras padrão/sem modelos
 * por cima da configuração real. Na primeira gravação, regras e modelos vêm do
 * remoto; o destino local que o usuário acabou de salvar continua vencendo.
 */
async function mergeSnapshotForPush(client: TrelloClient): Promise<RemoteConfig> {
  const meta = await readMeta();
  const remote = await readRemote(client);
  if (remote) {
    await repairMissingRules(remote.config);
    await repairMissingTemplates(remote.config);
  }
  const snapshot = await localSnapshot();
  const remoteSeen = normalizeSeen(remote?.config.seen);
  if (Object.keys(remoteSeen).length > 0) {
    await mergeSeenProcesses(remoteSeen);
    await applySeenProcesses(remoteSeen);
  }
  const seen = mergeSeenMaps(snapshot.seen ?? {}, remoteSeen);
  if (meta.updatedAt !== 0 || !remote) return { ...snapshot, seen };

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
    v: 1,
    updatedAt: Date.now(),
    rules: useRemoteRules ? remoteRules : snapshot.rules,
    settings: { ...remoteSettings, ...localSettings },
    templates: useRemoteTemplates ? remoteTemplates : snapshot.templates,
    seen,
  };

  if (useRemoteRules) await saveRules(remoteRules as Rule[]);
  if (useRemoteTemplates) await replaceChecklistTemplates(remoteTemplates);
  // Preserva localmente o que veio do remoto (ex.: cores dos quadros) para o
  // próximo push deste navegador não apagar a configuração real.
  await saveSettings(merged.settings ?? {});
  if (useRemoteRules || useRemoteTemplates) await markSyncChanged();
  return merged;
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
  const remoteSeen = normalizeSeen(config.seen);
  if (Object.keys(remoteSeen).length > 0) {
    await mergeSeenProcesses(remoteSeen);
    const changed = await applySeenProcesses(remoteSeen);
    if (changed) await markSyncChanged();
  }
}

async function pushConfig(
  client: TrelloClient,
  mergeRemote = false,
): Promise<SyncResult> {
  const snapshot = mergeRemote ? await mergeSnapshotForPush(client) : await localSnapshot();
  const info = await writeRemote(client, snapshot);
  await writeMeta({
    ...info,
    updatedAt: snapshot.updatedAt,
    lastAttemptAt: Date.now(),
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
    const client = new TrelloClient(loadTrelloCredentials);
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

  const client = new TrelloClient(loadTrelloCredentials);
  if (pendingPush) {
    // Mudança local ainda não enviada: envia antes de qualquer pull, mas sem
    // apagar regras/modelos que só existem no remoto (primeiro sync).
    return pushConfig(client, true);
  }

  const meta = await readMeta();
  const dirty = await readDirty();
  const now = Date.now();
  if (dirty) return pushConfig(client, true);
  if (!options.force && meta.lastAttemptAt && now - meta.lastAttemptAt < MIN_INTERVAL_MS) {
    return { pulled: false, pushed: false, skipped: true, updatedAt: meta.updatedAt };
  }

  const remote = await readRemote(client);
  if (remote) {
    await repairMissingRules(remote.config);
    await repairMissingTemplates(remote.config);
  }

  if (!remote) {
    const snapshot = await localSnapshot();
    if (!isMeaningful(snapshot)) {
      await writeMeta({ ...meta, lastAttemptAt: now });
      return { pulled: false, pushed: false, skipped: true, updatedAt: meta.updatedAt };
    }
    const result = await pushConfig(client);
    return result;
  }

  const { config, boardId, listId } = remote;

  if (config.updatedAt > meta.updatedAt) {
    // Uma edição local pode ter acontecido durante a leitura do remoto. Nesse
    // caso não sobrescreva o que o usuário acabou de salvar.
    if (pendingPush || (await readDirty())) {
      return { pulled: false, pushed: false, skipped: true, updatedAt: meta.updatedAt };
    }
    await applyRemote(config);
    await markSyncChanged();
    await writeMeta({ boardId, listId, updatedAt: config.updatedAt, lastAttemptAt: now });
    return { pulled: true, pushed: false, updatedAt: config.updatedAt };
  }

  if (meta.updatedAt > config.updatedAt) {
    return pushConfig(client, true);
  }

  await writeMeta({ boardId, listId, updatedAt: config.updatedAt, lastAttemptAt: now });
  return { pulled: false, pushed: false, updatedAt: config.updatedAt };
}

/** Serializa sync/push (login, painel, alarme e logout) para não corromper o quadro. */
export function syncConfig(options: { force?: boolean } = {}): Promise<SyncResult> {
  return enqueue(() => runSync(options));
}

let pushTimer: ReturnType<typeof setTimeout> | null = null;
let pendingPush = false;

/** Agenda um push depois de mudanças em regras/destino (debounce). */
let seenPushTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Envia apenas o mapa de processos vistos, preservando regras/modelos/destino
 * que outro navegador tenha gravado no remoto. Evita que abrir um processo
 * sobrescreva uma configuração mais nova de outro navegador.
 */
export function queueSeenSync(): void {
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
    const client = new TrelloClient(loadTrelloCredentials);
    const remote = await readRemote(client);
    if (!remote) return;
    const remoteSeen = normalizeSeen(remote.config.seen);
    if (Object.keys(remoteSeen).length > 0) {
      await mergeSeenProcesses(remoteSeen);
      await applySeenProcesses(remoteSeen);
    }
    const localSeen = await getSeenProcesses();
    const mergedSeen = mergeSeenMaps(remoteSeen, localSeen);
    const next: RemoteConfig = {
      ...remote.config,
      updatedAt: Date.now(),
      seen: mergedSeen,
    };
    const info = await writeRemote(client, next);
    const meta = await readMeta();
    // Mantém o updatedAt local: este navegador ainda precisa puxar a configuração
    // remota (regras/destino/cores) na próxima sincronização, só a ciência foi enviada.
    await writeMeta({ ...meta, ...info, lastAttemptAt: Date.now() });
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

/** Cancela um push pendente (usado no logout, antes de limpar os dados). */
export function cancelConfigSync(): void {
  pendingPush = false;
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
}

/** Esquece a última sincronização para o próximo login puxar do Trello. */
export async function clearConfigSyncMeta(): Promise<void> {
  await browser.storage.local.remove([META_KEY, DIRTY_KEY]);
}
