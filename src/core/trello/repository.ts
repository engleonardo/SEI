import type {
  BulkLinkResult,
  ConnectionInfo,
  Settings,
  TrelloAttachment,
  TrelloBoard,
  TrelloCard,
  TrelloCardApi,
  TrelloChecklist,
  TrelloChecklistItem,
  TrelloComment,
  TrelloLabel,
  TrelloList,
  TrelloMember,
} from '../domain/types';
import { normalizeProcessNumber, sanitizeProcessForQuery } from '../domain/process';
import { addLink, hasLink, parseLinks, removeLink, renderLinks, stripLinks } from '../link/marker';
import { findProcessNumbers, snippetFor, type LinkCandidate } from '../link/scan';
import { getRules } from '../storage/rules';
import {
  forgetCards,
  getPreviousListId,
  getSyncSnapshot,
  mergeSyncSnapshot,
  replaceSyncSnapshot,
  type CardSnapshot,
} from '../storage/sync';
import {
  DEFAULT_STALE_DAYS,
  applyRuleText,
  describeRuleActionsForCard,
  evaluateRuleConditions,
  renderRuleComment,
  ruleAppliesNow,
  ruleDate,
  ruleDateLabel,
  ruleDateMatches,
  ruleIssue,
  ruleMatches,
  ruleRunCardCount,
  ruleRunChangeCount,
  ruleWouldChange,
  type Rule,
  type RuleEvalContext,
  type RuleEvent,
  type RuleRunArchive,
  type RuleRunComment,
  type RuleRunComplete,
  type RuleRunCreatedCard,
  type RuleRunDate,
  type RuleRunLabel,
  type RuleRunMember,
  type RuleRunMove,
  type RuleRunText,
} from '../domain/rules';
import { dropRuleRun, getRuleRuns, pushRuleRun } from '../storage/rule-runs';
import {
  checkItemRuleKey,
  dueRuleKey,
  getFiredRuleKeys,
  markRulesFired,
  seiAssignedRuleKey,
  seiMarkerRuleKey,
  seiRuleKey,
  staleRuleKey,
} from '../storage/rule-idempotency';
import { recordRuleApplications } from '../storage/rule-stats';
import { pushRuleLog, type RuleLogEntry } from '../storage/rule-log';
import { getSettings } from '../storage/settings';
import { getProcessCatalog, type ProcessCatalog } from '../storage/processes';
import { listChecklistTemplates } from '../storage/checklist-templates';
import {
  addMirror,
  getMirrorGroup,
  listMirrorGroups,
  removeMirrorCard,
  removeMirrorGroup,
  type MirrorGroup,
} from '../storage/mirrors';
import { mapLimit } from '../utils/async';
import { isConfigBoardName } from '../sync/config';
import {
  CACHE_TTL,
  cacheDelete,
  cacheDeleteByPrefix,
  cacheDeleteByPrefixes,
  cacheGet,
  cacheGetOrSet,
  cacheSet,
} from './cache';
import {
  invalidateAllCardCaches,
  invalidateCardBadges,
  patchCardInCaches,
  removeCardFromCaches,
} from './card-cache';
import { TrelloClient, TrelloError, type TrelloCredentials } from './client';
import { toCard, toCards } from './normalize';
import { collectRuleRunDiff } from './rule-diff';

const CARD_FIELDS =
  'id,name,desc,shortUrl,start,due,dueComplete,idBoard,idList,idChecklists,idMembers,labels,dateLastActivity,badges';
const BOARD_FIELDS = 'id,name,dateLastActivity';
const LIST_FIELDS = 'id,name,pos';
const LABEL_FIELDS = 'id,name,color';
const MEMBER_FIELDS = 'id,fullName,username,initials,avatarUrl';
const ATTACHMENT_FIELDS = 'id,name,url,bytes,date,mimeType,isUpload';
const MAX_CARDS = 1000;
const FULL_SYNC_MAX_AGE_MS = 5 * 60_000;
const RECENT_LINKED_KEY = 'recent-linked';
const RECENT_LINKED_TTL_MS = 180_000;
const RECENT_LINKED_FRESH_MS = 20_000;
const RECENT_LINKED_MAX = 60;

interface RecentLinkedEntry {
  card: TrelloCard;
  at: number;
}

interface BoardMetaCache {
  dateLastActivity: string | null;
  fullSyncAt: number;
}

interface BoardBundleApi {
  id?: string;
  name?: string;
  dateLastActivity?: string | null;
  lists?: TrelloList[];
  labels?: TrelloLabel[];
  cards?: TrelloCardApi[];
}

function mergeById<T extends { id: string }>(...groups: T[][]): T[] {
  const map = new Map<string, T>();
  for (const group of groups) {
    for (const item of group) {
      if (!map.has(item.id)) map.set(item.id, item);
    }
  }
  return Array.from(map.values());
}

function asCardList(value: unknown): TrelloCardApi[] {
  return Array.isArray(value) ? (value as TrelloCardApi[]) : [];
}

export class TrelloRepository {
  readonly client: TrelloClient;
  private freshQueue: Promise<unknown> = Promise.resolve();
  private freshDepth = 0;

  constructor(credentials?: () => Promise<TrelloCredentials>, client?: TrelloClient) {
    this.client =
      client ??
      new TrelloClient(
        credentials ??
          (async () => {
            const settings = await getSettings();
            return { key: settings.appKey, token: settings.appToken };
          }),
      );
  }

  private async settings(): Promise<Settings> {
    return getSettings();
  }

  /**
   * Leituras "fresh" reconciliam o snapshot. Se duas rodarem em paralelo, a
   * segunda pode ler o snapshot já atualizado pela primeira e interpretar como
   * mudança remota algo que a própria extensão fez (reaplicando regras). Por
   * isso a leitura + reconciliação é serializada; chamadas aninhadas (um quadro
   * dentro de "todos os cartões") seguem direto para não travar.
   */
  private runFresh<T>(task: () => Promise<T>): Promise<T> {
    if (this.freshDepth > 0) return task();
    const execute = async () => {
      this.freshDepth += 1;
      try {
        return await task();
      } finally {
        this.freshDepth -= 1;
      }
    };
    const run = this.freshQueue.then(execute, execute);
    this.freshQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async getBoards(fresh = false): Promise<TrelloBoard[]> {
    const load = async () => {
      const response = await this.client.get<TrelloBoard[]>('/members/me/boards', {
        filter: 'open',
        fields: BOARD_FIELDS,
        limit: MAX_CARDS,
      });
      return (Array.isArray(response) ? response : [])
        .filter((board) => Boolean(board?.id && board?.name))
        .filter((board) => !isConfigBoardName(board.name))
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    };
    if (fresh) {
      const boards = await load();
      await cacheSet('boards', boards);
      return boards;
    }
    return cacheGetOrSet('boards', CACHE_TTL.boards, load);
  }

  async createBoard(name: string, defaultLists = true): Promise<TrelloBoard> {
    const board = await this.client.post<TrelloBoard>('/boards', {
      name: name.trim(),
      prefs_permissionLevel: 'private',
      defaultLists,
    });
    await cacheDelete('boards');
    await cacheDelete('all-linked');
    return board;
  }

  async renameBoard(boardId: string, name: string): Promise<TrelloBoard> {
    const board = await this.client.put<TrelloBoard>(`/boards/${boardId}`, {
      name: name.trim(),
    });
    await Promise.all([
      cacheDelete('boards'),
      cacheDelete(`boardcards:${boardId}`),
      cacheDelete(`boardmeta:${boardId}`),
      cacheDelete('all-linked'),
    ]);
    return board;
  }

  async createList(boardId: string, name: string): Promise<TrelloList> {
    const list = await this.client.post<TrelloList>(`/boards/${boardId}/lists`, {
      name: name.trim(),
      pos: 'bottom',
    });
    await Promise.all([
      cacheDelete(`lists:${boardId}`),
      cacheDelete(`boardcards:${boardId}`),
      cacheDelete(`boardmeta:${boardId}`),
    ]);
    return list;
  }

  async renameList(boardId: string, listId: string, name: string): Promise<TrelloList> {
    const list = await this.client.put<TrelloList>(`/lists/${listId}`, {
      name: name.trim(),
    });
    await Promise.all([
      cacheDelete(`lists:${boardId}`),
      cacheDelete(`boardcards:${boardId}`),
      cacheDelete(`boardmeta:${boardId}`),
      cacheDelete('all-linked'),
    ]);
    return list;
  }

  async getLists(boardId: string, fresh = false, strict = false): Promise<TrelloList[]> {
    const load = async () => {
      const response = await this.client.get<TrelloList[]>(`/boards/${boardId}/lists`, {
        filter: 'open',
        fields: LIST_FIELDS,
      });
      return (response ?? [])
        .filter((list) => Boolean(list?.id && list?.name))
        .sort((a, b) => (a.pos ?? 0) - (b.pos ?? 0));
    };
    if (fresh) {
      try {
        const lists = await load();
        await cacheSet(`lists:${boardId}`, lists);
        return lists;
      } catch (error) {
        if (strict) throw error;
        const cached = await cacheGet<TrelloList[]>(`lists:${boardId}`, Number.POSITIVE_INFINITY);
        if (cached) return cached;
        throw error;
      }
    }
    return cacheGetOrSet(`lists:${boardId}`, CACHE_TTL.boardLists, load);
  }

  async updateListPosition(listId: string, pos: number): Promise<TrelloList> {
    const response = await this.client.put<{
      id: string;
      name: string;
      pos?: number;
    }>(`/lists/${listId}`, { pos });
    await cacheDeleteByPrefixes(['lists:', 'boardcards:', 'boardmeta:']);
    return {
      id: response?.id ?? listId,
      name: response?.name ?? '',
      pos: response?.pos ?? pos,
    };
  }

  private mergeLabelsFromMap(cards: TrelloCard[], labelsByBoard: Map<string, TrelloLabel[]>): TrelloCard[] {
    if (labelsByBoard.size === 0) return cards;
    return cards.map((card) => {
      const boardLabels = labelsByBoard.get(card.idBoard);
      if (!boardLabels || boardLabels.length === 0) return card;
      const byId = new Map(boardLabels.map((label) => [label.id, label]));
      let changed = false;
      const labels = card.labels.map((label) => {
        const source = byId.get(label.id);
        if (!source) return label;
        const color = source.color ?? label.color;
        const name = label.name || source.name;
        const idBoard = label.idBoard ?? source.idBoard;
        if (color !== label.color || name !== label.name || idBoard !== label.idBoard) {
          changed = true;
          return { ...label, color, name, idBoard };
        }
        return label;
      });
      return changed ? { ...card, labels } : card;
    });
  }

  /**
   * Busca quadro + listas + etiquetas + cartões em uma única requisição HTTP.
   * Retorna `null` apenas se o retorno não tiver formato de bundle (ex.: mock legado).
   */
  private async fetchBoardBundle(
    boardId: string,
  ): Promise<{ cards: TrelloCard[]; dateLastActivity: string | null } | null> {
    const bundle = await this.client.get<BoardBundleApi>(`/boards/${boardId}`, {
      fields: BOARD_FIELDS,
      lists: 'open',
      list_fields: LIST_FIELDS,
      labels: 'all',
      label_fields: LABEL_FIELDS,
      cards: 'open',
      card_fields: CARD_FIELDS,
    });
    if (!bundle || typeof bundle !== 'object' || !Array.isArray(bundle.cards) || !Array.isArray(bundle.lists)) {
      return null;
    }

    const lists = bundle.lists
      .filter((list) => Boolean(list?.id && list?.name))
      .sort((a, b) => (a.pos ?? 0) - (b.pos ?? 0));
    const labels = (Array.isArray(bundle.labels) ? bundle.labels : []).filter((label) => Boolean(label?.id));
    const board: TrelloBoard = {
      id: bundle.id || boardId,
      name: bundle.name ?? '',
      dateLastActivity: bundle.dateLastActivity ?? null,
    };

    const meta: BoardMetaCache = {
      dateLastActivity: bundle.dateLastActivity ?? null,
      fullSyncAt: Date.now(),
    };
    await Promise.all([
      cacheSet(`lists:${boardId}`, lists),
      cacheSet(`labels:${boardId}`, labels),
      cacheSet(`boardmeta:${boardId}`, meta),
    ]);

    const cards = toCards(asCardList(bundle.cards), board, lists);
    const merged = labels.length > 0 ? this.mergeLabelsFromMap(cards, new Map([[boardId, labels]])) : cards;
    return { cards: merged, dateLastActivity: meta.dateLastActivity };
  }

  async getCachedBoardCards(boardId: string): Promise<TrelloCard[] | null> {
    return cacheGet<TrelloCard[]>(`boardcards:${boardId}`, Number.POSITIVE_INFINITY);
  }

  async getCachedAllLinkedCards(): Promise<TrelloCard[] | null> {
    return cacheGet<TrelloCard[]>('all-linked', Number.POSITIVE_INFINITY);
  }

  async getBoardCards(
    boardId: string,
    fresh = false,
    strict = false,
    applyRules = true,
    forceFull = false,
  ): Promise<TrelloCard[]> {
    const load = async () => {
      const bundled = await this.fetchBoardBundle(boardId);
      if (bundled !== null) return bundled.cards;

      const [board, lists, raw] = await Promise.all([
        this.getBoards().then((boards) => boards.find((item) => item.id === boardId) ?? null),
        this.getLists(boardId, fresh, strict),
        this.client.get<TrelloCardApi[]>(`/boards/${boardId}/cards`, {
          filter: 'open',
          fields: CARD_FIELDS,
        }),
      ]);
      return this.applyBoardLabels(toCards(asCardList(raw), board, lists));
    };

    if (fresh) {
      return this.runFresh(async () => {
        try {
          if (!forceFull) {
            const [cachedCards, cachedMeta, cachedLists, cachedLabels] = await Promise.all([
              cacheGet<TrelloCard[]>(`boardcards:${boardId}`, Number.POSITIVE_INFINITY),
              cacheGet<BoardMetaCache>(`boardmeta:${boardId}`, Number.POSITIVE_INFINITY),
              cacheGet<TrelloList[]>(`lists:${boardId}`, Number.POSITIVE_INFINITY),
              cacheGet<TrelloLabel[]>(`labels:${boardId}`, Number.POSITIVE_INFINITY),
            ]);
            if (
              cachedCards &&
              cachedMeta?.dateLastActivity &&
              cachedLists &&
              cachedLabels &&
              Date.now() - cachedMeta.fullSyncAt < FULL_SYNC_MAX_AGE_MS
            ) {
              const probe = await this.client.get<TrelloBoard>(`/boards/${boardId}`, {
                fields: BOARD_FIELDS,
              });
              if (probe?.dateLastActivity && probe.dateLastActivity === cachedMeta.dateLastActivity) {
                await cacheSet(`boardcards:${boardId}`, cachedCards);
                return cachedCards;
              }
            }
          }

          const cards = await load();
          // O painel abre o quadro por este caminho (filtro "Sem vínculo").
          // Reconciliar aqui faz as regras reagirem a mudanças feitas no Trello.
          const synced = applyRules ? await this.reconcile(cards, false) : cards;
          await cacheSet(`boardcards:${boardId}`, synced);
          return synced;
        } catch (error) {
          if (strict) throw error;
          const cached = await cacheGet<TrelloCard[]>(
            `boardcards:${boardId}`,
            Number.POSITIVE_INFINITY,
          );
          if (cached) return cached;
          throw error;
        }
      });
    }

    return cacheGetOrSet(`boardcards:${boardId}`, CACHE_TTL.boardCards, load);
  }

  async getCard(cardId: string, fresh = false): Promise<TrelloCard> {
    const key = `card:${cardId}`;
    if (fresh) {
      const raw = await this.client.get<TrelloCardApi>(`/cards/${cardId}`, {
        fields: CARD_FIELDS,
        board: 'true',
        list: 'true',
      });
      const [card] = await this.applyBoardLabels([toCard(raw)]);
      const resolved = card ?? toCard(raw);
      await cacheSet(key, resolved);
      return resolved;
    }
    return cacheGetOrSet(key, 30_000, async () => {
      const raw = await this.client.get<TrelloCardApi>(`/cards/${cardId}`, {
        fields: CARD_FIELDS,
        board: 'true',
        list: 'true',
      });
      const [card] = await this.applyBoardLabels([toCard(raw)]);
      return card ?? toCard(raw);
    });
  }

  /**
   * O endpoint de busca do Trello pode devolver etiquetas sem a cor (ou com
   * dados parciais). A fonte de verdade é o quadro; aqui completamos nome e
   * cor com as etiquetas reais do board para o chip bater com o Trello.
   */
  private async applyBoardLabels(cards: TrelloCard[]): Promise<TrelloCard[]> {
    const boardIds = Array.from(
      new Set(
        cards.filter((card) => card.labels.length > 0 && Boolean(card.idBoard)).map((card) => card.idBoard),
      ),
    ).slice(0, 25);
    if (boardIds.length === 0) return cards;

    const labelsByBoard = new Map<string, TrelloLabel[]>();
    const missing: string[] = [];

    await Promise.all(
      boardIds.map(async (boardId) => {
        const cached = await cacheGet<TrelloLabel[]>(`labels:${boardId}`, CACHE_TTL.boardLabels);
        if (cached) labelsByBoard.set(boardId, cached);
        else missing.push(boardId);
      }),
    );

    if (missing.length >= 2 && typeof this.client.batchGet === 'function') {
      try {
        const urls = missing.map(
          (boardId) => `/boards/${boardId}/labels?fields=${LABEL_FIELDS}&limit=${MAX_CARDS}`,
        );
        const batchResults = await this.client.batchGet<TrelloLabel[]>(urls);
        const stillMissing: string[] = [];
        await Promise.all(
          batchResults.map(async (result, idx) => {
            const boardId = missing[idx]!;
            if (result.ok && Array.isArray(result.data)) {
              const filtered = result.data.filter((label) => Boolean(label?.id));
              labelsByBoard.set(boardId, filtered);
              await cacheSet(`labels:${boardId}`, filtered);
            } else {
              stillMissing.push(boardId);
            }
          }),
        );
        missing.length = 0;
        missing.push(...stillMissing);
      } catch {
        // fallback para busca individual abaixo
      }
    }

    if (missing.length > 0) {
      const groups = await mapLimit(missing, 4, async (boardId) => {
        try {
          return [boardId, await this.getBoardLabels(boardId)] as const;
        } catch {
          return [boardId, [] as TrelloLabel[]] as const;
        }
      });
      for (const [boardId, labels] of groups) {
        labelsByBoard.set(boardId, labels);
      }
    }

    return this.mergeLabelsFromMap(cards, labelsByBoard);
  }

  private async searchCardsRaw(query: string): Promise<TrelloCardApi[]> {
    return cacheGetOrSet(`search:${query}`, 60_000, async () => {
      const response = await this.client.get<{ cards?: TrelloCardApi[] }>('/search', {
        query,
        modelTypes: 'cards',
        cards_limit: MAX_CARDS,
        card_fields: CARD_FIELDS,
        card_board: 'true',
        card_list: 'true',
        board_fields: BOARD_FIELDS,
        list_fields: LIST_FIELDS,
      });
      return asCardList(response?.cards);
    });
  }

  private async safeSearch(query: string): Promise<TrelloCardApi[]> {
    try {
      return await this.searchCardsRaw(query);
    } catch (error) {
      if (error instanceof TrelloError && (error.code === 'rate_limit' || error.code === 'server')) {
        return [];
      }
      throw error;
    }
  }

  async searchCardsByName(nameQuery: string): Promise<TrelloCard[]> {
    const query = nameQuery.trim();
    if (!query) return [];
    const raw = await this.safeSearch(`name:"${query.replace(/["\\]/g, '')}" is:open`);
    return toCards(raw);
  }

  /**
   * Procura cartões sem vínculo cujo comentário tenha um número de processo SEI.
   * Não altera nada: apenas devolve os candidatos para confirmação do usuário.
   */
  async findUnlinkedCandidates(boardId: string): Promise<LinkCandidate[]> {
    const cards = await this.getBoardCards(boardId, true);
    const candidates: LinkCandidate[] = [];

    for (const card of cards) {
      if (card.links.length > 0) continue;
      for (const processNumber of findProcessNumbers(card.description)) {
        candidates.push({
          cardId: card.id,
          cardName: card.name,
          processNumber,
          snippet: snippetFor(card.description, processNumber),
        });
      }
    }

    return candidates.sort(
      (a, b) =>
        a.cardName.localeCompare(b.cardName, 'pt-BR') ||
        a.processNumber.localeCompare(b.processNumber, 'pt-BR'),
    );
  }

  async getCardsForProcess(processNumber: string, fresh = false): Promise<TrelloCard[]> {
    const process = sanitizeProcessForQuery(processNumber);
    if (!process) return [];

    const load = async () => {
      const settings = await this.settings();
      // Busca e cartões do quadro em paralelo: o painel do processo abre mais rápido.
      const [searched, fromDefaultBoard] = await Promise.all([
        this.safeSearch(`description:"SEI ${process}" is:open`),
        settings.defaultBoardId
          ? this.getBoardCards(settings.defaultBoardId, fresh).catch(() => [] as TrelloCard[])
          : Promise.resolve([] as TrelloCard[]),
      ]);

      const merged = mergeById(
        fromDefaultBoard.filter((card) => card.links.includes(process)),
        toCards(asCardList(searched)),
      );
      return this.applyBoardLabels(merged.filter((card) => card.links.includes(process)));
    };

    if (fresh) {
      return this.runFresh(async () => {
        try {
          const known =
            (await cacheGet<TrelloCard[]>(
              `process:${process}`,
              Number.POSITIVE_INFINITY,
            )) ?? [];
          const cards = await this.recoverProcessCards(process, known, await load());
          const synced = await this.reconcile(cards, false);
          await cacheSet(`process:${process}`, synced);
          return synced;
        } catch (error) {
          const cached = await cacheGet<TrelloCard[]>(
            `process:${process}`,
            Number.POSITIVE_INFINITY,
          );
          if (cached) return cached;
          throw error;
        }
      });
    }

    return cacheGetOrSet(`process:${process}`, CACHE_TTL.processCards, load);
  }

  /** Leitura instantânea do cache, sem chamar o Trello. */
  async getCachedCardsForProcess(processNumber: string): Promise<TrelloCard[] | null> {
    const process = sanitizeProcessForQuery(processNumber);
    if (!process) return null;
    const direct = await cacheGet<TrelloCard[]>(`process:${process}`, Number.POSITIVE_INFINITY);
    // A busca do Trello pode demorar para indexar quadros secundários. Se o
    // dashboard já carregou o quadro, aproveita os cartões do cache na hora.
    const fromBoards: TrelloCard[] = [];
    const boards = await cacheGet<TrelloBoard[]>('boards', Number.POSITIVE_INFINITY);
    for (const board of boards ?? []) {
      const cards = await cacheGet<TrelloCard[]>(`boardcards:${board.id}`, 10 * 60_000);
      if (!cards) continue;
      for (const card of cards) {
        if (card.links.includes(process)) fromBoards.push(card);
      }
    }
    if (!direct && fromBoards.length === 0) return null;
    if (fromBoards.length === 0) return direct;
    return mergeById(direct ?? [], fromBoards);
  }

  async getAllLinkedCards(fresh = false, strict = false, forceFull = false): Promise<TrelloCard[]> {
    const load = async () => {
      const settings = await this.settings();
      const searchQuery = 'description:SEI is:open';
      const [searched, fromDefaultBoard] = await Promise.all([
        strict ? this.searchCardsRaw(searchQuery) : this.safeSearch(searchQuery),
        settings.defaultBoardId
          ? this.getBoardCards(settings.defaultBoardId, fresh, strict, true, forceFull).catch(
              (error) => {
                if (strict) throw error;
                return [] as TrelloCard[];
              },
            )
          : Promise.resolve([] as TrelloCard[]),
      ]);

      const merged = mergeById(fromDefaultBoard, toCards(asCardList(searched)));
      return this.applyBoardLabels(merged.filter((card) => card.links.length > 0));
    };

    if (fresh) {
      return this.runFresh(async () => {
        try {
          const cards = await this.mergeRecentLinked(await load());
          const synced = await this.reconcile(cards, false);
          await cacheSet('all-linked', synced);
          // Regras que aceitam cartões sem vínculo precisam ver o quadro inteiro.
          await this.syncUnlinkedRuleBoards();
          return synced;
        } catch (error) {
          if (strict) throw error;
          const cached = await cacheGet<TrelloCard[]>('all-linked', Number.POSITIVE_INFINITY);
          if (cached) return cached;
          throw error;
        }
      });
    }

    return cacheGetOrSet('all-linked', CACHE_TTL.allLinkedCards, load);
  }

  async createCard(input: {
    name: string;
    description?: string;
    processNumber?: string;
    boardId?: string;
    listId?: string;
    start?: string | null;
    due?: string | null;
    labelIds?: string[];
  }): Promise<TrelloCard> {
    const settings = await this.settings();
    const listId = input.listId || settings.defaultListId;
    if (!listId) {
      throw new TrelloError('not_configured', 'Escolha um quadro e uma lista antes de criar cartões.');
    }

    const description = input.processNumber
      ? addLink(input.description ?? '', input.processNumber)
      : stripLinks(input.description ?? '');

    const body: Record<string, string> = {
      name: input.name.trim() || (input.processNumber ? `SEI ${input.processNumber}` : 'Novo cartão'),
      desc: description,
      idList: listId,
      pos: 'bottom',
    };
    if (input.start) body.start = input.start;
    if (input.due) body.due = input.due;
    const labelIds = Array.from(
      new Set(
        (input.labelIds ?? []).filter((id): id is string => typeof id === 'string' && id.trim().length > 0),
      ),
    );
    if (labelIds.length > 0) body.idLabels = labelIds.join(',');

    const raw = await this.client.post<TrelloCardApi>('/cards', body);

    let created = await this.getCard(raw.id, true);
    await mergeSyncSnapshot([created]);

    // Criar um cartão em uma lista conta como "criar" e "entrar na lista" para as regras.
    created = await this.runRules(created, {
      kind: 'created',
      fromListId: null,
      toListId: created.idList,
    });
    await mergeSyncSnapshot([created]);
    await this.rememberProcessCards([created]);
    await this.rememberRecentLinked([created]);
    await patchCardInCaches(created);

    return created;
  }

  async updateCard(
    cardId: string,
    patch: {
      name?: string;
      description?: string;
      start?: string | null;
      due?: string | null;
      dueComplete?: boolean;
      idBoard?: string;
      idList?: string;
    },
  ): Promise<TrelloCard> {
    const current = await this.getCard(cardId, true);
    const body: Record<string, string | boolean> = {};

    if (patch.name !== undefined) {
      const name = patch.name.trim();
      if (!name) throw new TrelloError('validation', 'O nome do cartão não pode ficar vazio.');
      body.name = name;
    }

    if (patch.description !== undefined) {
      const links = parseLinks(current.desc);
      body.desc = renderLinks(patch.description, links);
    }

    if (patch.start !== undefined) body.start = patch.start === null ? 'null' : patch.start;
    if (patch.due !== undefined) body.due = patch.due === null ? 'null' : patch.due;
    if (patch.dueComplete !== undefined) body.dueComplete = patch.dueComplete;
    if (patch.idBoard !== undefined) body.idBoard = patch.idBoard;
    if (patch.idList !== undefined) body.idList = patch.idList;

    if (Object.keys(body).length === 0) return current;

    await this.client.put(`/cards/${cardId}`, body);

    let updated = await this.getCard(cardId, true);

    const events: RuleEvent[] = [];
    if (patch.idList && patch.idList !== current.idList) {
      await mergeSyncSnapshot([current]);
      events.push({ kind: 'moved', fromListId: current.idList, toListId: patch.idList });
    }
    if (patch.dueComplete === true && !current.dueComplete) {
      events.push({ kind: 'completed' });
    } else if (patch.dueComplete === false && current.dueComplete) {
      events.push({ kind: 'reopened' });
    }
    if (patch.due !== undefined && (patch.due ?? null) !== (current.due ?? null)) {
      events.push({ kind: 'dueDateChanged' });
    }

    if (events.length > 0) updated = await this.applyRuleEvents(updated, events);
    await mergeSyncSnapshot([updated]);
    await this.rememberProcessCards([updated]);
    if (updated.links.length > 0 && !updated.closed) {
      await this.rememberRecentLinked([updated]);
    } else {
      await this.forgetRecentLinked(updated.id);
    }
    await patchCardInCaches(updated, current.idBoard);
    return updated;
  }

  /**
   * Compara o estado atual do Trello com o último estado conhecido e dispara
   * as regras para mudanças feitas fora da extensão (site/app do Trello).
   */
  private async reconcile(cards: TrelloCard[], replace = true): Promise<TrelloCard[]> {
    const snapshot = await getSyncSnapshot();
    const syncedBoards = new Set(
      Object.values(snapshot)
        .map((entry) => entry.idBoard)
        .filter(Boolean),
    );
    const result: TrelloCard[] = [];

    try {
      for (const card of cards) {
        const previous = snapshot[card.id];
        if (!previous) {
          // Cartão novo para o histórico (criado ou vinculado fora da extensão):
          // se o quadro já era acompanhado, conta como entrada na lista atual.
          if (syncedBoards.has(card.idBoard)) {
            result.push(
              await this.applyRuleEvents(card, [
                { kind: 'moved', fromListId: null, toListId: card.idList },
              ]),
            );
          } else {
            result.push(card);
          }
          continue;
        }
        result.push(await this.applyRemoteEvents(card, previous));
      }
    } catch (error) {
      // Preserva o que já foi reconciliado para não reaplicar regras nos
      // cartões processados antes da falha.
      if (result.length > 0) await mergeSyncSnapshot(result);
      throw error;
    }

    if (replace) await replaceSyncSnapshot(result);
    else await mergeSyncSnapshot(result);
    return result;
  }

  private async applyRemoteEvents(card: TrelloCard, previous: CardSnapshot): Promise<TrelloCard> {
    const events: RuleEvent[] = [];
    if (previous.idList !== card.idList) {
      events.push({ kind: 'moved', fromListId: previous.idList, toListId: card.idList });
    }
    if (!previous.dueComplete && card.dueComplete) {
      events.push({ kind: 'completed' });
    } else if (previous.dueComplete && !card.dueComplete) {
      events.push({ kind: 'reopened' });
    }

    const previousLabels = new Set(previous.labelIds ?? []);
    const currentLabels = new Set(card.labels.map((label) => label.id));
    for (const labelId of currentLabels) {
      if (!previousLabels.has(labelId)) {
        events.push({ kind: 'labelAdded', labelId });
      }
    }
    for (const labelId of previousLabels) {
      if (!currentLabels.has(labelId)) {
        events.push({ kind: 'labelRemoved', labelId });
      }
    }

    if (previous.idMembers !== undefined) {
      const previousMembers = new Set(previous.idMembers);
      const currentMembers = new Set(card.idMembers ?? []);
      for (const memberId of currentMembers) {
        if (!previousMembers.has(memberId)) {
          events.push({ kind: 'memberAdded', memberId });
        }
      }
      for (const memberId of previousMembers) {
        if (!currentMembers.has(memberId)) {
          events.push({ kind: 'memberRemoved', memberId });
        }
      }
    }

    if (
      previous.attachmentCount !== undefined &&
      (card.attachmentCount ?? 0) > previous.attachmentCount
    ) {
      events.push({ kind: 'attachmentAdded' });
    }

    if (previous.links !== undefined) {
      const previousLinks = new Set(previous.links);
      const currentLinks = new Set(card.links);
      const addedLink = Array.from(currentLinks).some((link) => !previousLinks.has(link));
      const removedLink = Array.from(previousLinks).some((link) => !currentLinks.has(link));
      if (addedLink) events.push({ kind: 'processLinked' });
      if (removedLink) events.push({ kind: 'processUnlinked' });
    }

    const prevItems = previous.checklistItems ?? 0;
    const prevChecked = previous.checklistChecked ?? 0;
    const curItems = card.checklistItems ?? 0;
    const curChecked = card.checklistChecked ?? 0;
    const newItemKeys: string[] = [];
    if (previous.checklistChecked !== undefined && curChecked > prevChecked) {
      const hasItemRule = (await getRules()).some(
        (rule) =>
          rule.enabled &&
          rule.boardId === card.idBoard &&
          rule.trigger.type === 'checklistItemCompleted',
      );
      if (hasItemRule) {
        try {
          const checklists = await this.getChecklists(card.id, true);
          const fired = await getFiredRuleKeys();
          for (const checklist of checklists) {
            for (const item of checklist.checkItems ?? []) {
              if (item.state !== 'complete') continue;
              const key = checkItemRuleKey(card.id, item.id);
              if (fired.has(key)) continue;
              newItemKeys.push(key);
              events.push({ kind: 'checklistItemCompleted', checkItemName: item.name });
            }
          }
        } catch {
          // falha ao ler checklists não bloqueia os demais eventos remotos
        }
      }
    }
    const wasChecklistDone = prevItems > 0 && prevChecked >= prevItems;
    const isChecklistDone = curItems > 0 && curChecked >= curItems;
    if (previous.checklistItems !== undefined && !wasChecklistDone && isChecklistDone) {
      events.push({ kind: 'checklistCompleted' });
    }
    if ((previous.due ?? null) !== (card.due ?? null)) {
      events.push({ kind: 'dueDateChanged' });
    }

    if (events.length === 0) {
      if (newItemKeys.length > 0) await markRulesFired(newItemKeys);
      return card;
    }
    const updated = await this.applyRuleEvents(card, events);
    if (newItemKeys.length > 0) await markRulesFired(newItemKeys);
    return updated;
  }

  private createRunCollectors() {
    return {
      moves: [] as RuleRunMove[],
      labels: [] as RuleRunLabel[],
      members: [] as RuleRunMember[],
      dates: [] as RuleRunDate[],
      comments: [] as RuleRunComment[],
      completes: [] as RuleRunComplete[],
      descriptions: [] as RuleRunText[],
      names: [] as RuleRunText[],
      archived: [] as RuleRunArchive[],
      createdCards: [] as RuleRunCreatedCard[],
    };
  }

  private hasRunChanges(collectors: ReturnType<TrelloRepository['createRunCollectors']>): boolean {
    return (
      collectors.moves.length > 0 ||
      collectors.labels.length > 0 ||
      collectors.members.length > 0 ||
      collectors.dates.length > 0 ||
      collectors.comments.length > 0 ||
      collectors.completes.length > 0 ||
      collectors.descriptions.length > 0 ||
      collectors.names.length > 0 ||
      collectors.archived.length > 0 ||
      collectors.createdCards.length > 0
    );
  }

  private buildEvalContext(
    card: TrelloCard,
    catalog: ProcessCatalog,
    extra: Partial<RuleEvalContext> = {},
  ): RuleEvalContext {
    const processRecords = card.links
      .map((link) => catalog[link])
      .filter((record): record is NonNullable<typeof record> => Boolean(record));
    return {
      now: extra.now ?? new Date(),
      seiUnread:
        extra.seiUnread ?? processRecords.some((record) => Boolean(record.unread)),
      processRecords,
    };
  }

  private async safeProcessCatalog(): Promise<ProcessCatalog> {
    try {
      return await getProcessCatalog();
    } catch {
      return {};
    }
  }

  private async applyRuleEvents(card: TrelloCard, events: RuleEvent[]): Promise<TrelloCard> {
    let current = card;
    const applied = new Set<string>();
    const counts = new Map<string, number>();
    const log: RuleLogEntry[] = [];
    const collectors = this.createRunCollectors();
    const catalog = await this.safeProcessCatalog();
    let lastRuleId = '';
    let lastRuleName = '';
    for (const event of events) {
      const state = await this.executeRules(current, event, applied, 0, false, undefined, {
        counts,
        log,
        collectors,
        catalog,
        onRuleApplied: (rule) => {
          lastRuleId = rule.id;
          lastRuleName = rule.name;
        },
      });
      current = state.card;
      if (state.stopped) break;
    }
    await recordRuleApplications(counts, 'auto');
    await pushRuleLog(log);
    if (this.hasRunChanges(collectors)) {
      await pushRuleRun({
        id: `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        at: Date.now(),
        ruleId: counts.size === 1 ? lastRuleId : 'auto',
        ruleName:
          counts.size === 1
            ? lastRuleName || 'Regra automática'
            : `Regras automáticas (${counts.size})`,
        source: 'auto',
        ...collectors,
      });
    }
    return current;
  }

  /**
   * Regras com `requiresSeiLink: false` precisam do quadro inteiro, inclusive
   * cartões sem vínculo. Sincroniza esses quadros para que as regras também
   * reajam a cartões criados/movidos fora da extensão.
   */
  private async syncUnlinkedRuleBoards(): Promise<void> {
    const rules = await getRules();
    const boardIds = Array.from(
      new Set(
        rules
          .filter((rule) => rule.enabled && rule.requiresSeiLink === false && rule.boardId)
          .map((rule) => rule.boardId),
      ),
    );
    if (boardIds.length === 0) return;
    await mapLimit(boardIds, 2, async (boardId) => {
      try {
        await this.getBoardCards(boardId, true);
      } catch {
        // um quadro indisponível não interrompe a atualização dos demais
      }
    });
  }

  /**
   * Aplica as regras em cadeia a um cartão. Cada regra decide se exige vínculo
   * com o SEI (`requiresSeiLink`). Proteção contra loop: no máximo 5 níveis e
   * cada regra roda uma única vez na mesma cadeia.
   */
  private async runRules(card: TrelloCard, event: RuleEvent): Promise<TrelloCard> {
    const counts = new Map<string, number>();
    const log: RuleLogEntry[] = [];
    const collectors = this.createRunCollectors();
    const catalog = await this.safeProcessCatalog();
    let lastRuleId = '';
    let lastRuleName = '';
    const { card: result } = await this.executeRules(
      card,
      event,
      new Set<string>(),
      0,
      false,
      undefined,
      {
        counts,
        log,
        collectors,
        catalog,
        onRuleApplied: (rule) => {
          lastRuleId = rule.id;
          lastRuleName = rule.name;
        },
      },
    );
    await recordRuleApplications(counts, 'auto');
    await pushRuleLog(log);
    if (this.hasRunChanges(collectors)) {
      await pushRuleRun({
        id: `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        at: Date.now(),
        ruleId: counts.size === 1 ? lastRuleId : 'auto',
        ruleName:
          counts.size === 1
            ? lastRuleName || 'Regra automática'
            : `Regras automáticas (${counts.size})`,
        source: 'auto',
        ...collectors,
      });
    }
    return result;
  }

  private async executeRules(
    card: TrelloCard,
    event: RuleEvent,
    applied: Set<string>,
    depth: number,
    force: boolean,
    only: string | undefined,
    options: {
      counts?: Map<string, number>;
      log?: RuleLogEntry[];
      collectors?: ReturnType<TrelloRepository['createRunCollectors']>;
      catalog?: ProcessCatalog;
      now?: Date;
      firedKeys?: Set<string>;
      newlyFiredKeys?: Set<string>;
      idempotencyCheck?: (rule: Rule, card: TrelloCard) => string[] | null;
      onRuleApplied?: (rule: Rule) => void;
    } = {},
  ): Promise<{ card: TrelloCard; touched: boolean; stopped: boolean }> {
    if (depth >= 5) return { card, touched: false, stopped: false };

    const rules = await getRules();
    const catalog = options.catalog ?? (await this.safeProcessCatalog());
    let current = card;
    let touched = false;
    let stopped = false;

    for (const rule of rules) {
      if (applied.has(rule.id)) continue;
      if (!rule.boardId || current.idBoard !== rule.boardId) continue;
      if (
        rule.requiresSeiLink !== false &&
        current.links.length === 0 &&
        !(!force && rule.trigger.type === 'processUnlinked')
      ) {
        continue;
      }
      if (only && rule.id !== only) continue;
      const evalContext = this.buildEvalContext(current, catalog, { now: options.now });
      if (!force && !ruleMatches(rule, event, current, evalContext)) continue;
      if (force && rule.actions.length === 0) continue;

      let ruleIdempotencyKeys: string[] | null = null;
      if (!force && options.idempotencyCheck) {
        ruleIdempotencyKeys = options.idempotencyCheck(rule, current);
        if (
          ruleIdempotencyKeys &&
          ruleIdempotencyKeys.length > 0 &&
          options.firedKeys &&
          ruleIdempotencyKeys.every((key) => options.firedKeys!.has(key))
        ) {
          continue;
        }
      }

      applied.add(rule.id);
      const before = current;
      const appliedRule = await this.executeRule(current, rule, catalog);
      if (!appliedRule.touched && !appliedRule.stopped && !appliedRule.archived) continue;

      if (ruleIdempotencyKeys && options.newlyFiredKeys) {
        for (const key of ruleIdempotencyKeys) {
          options.newlyFiredKeys.add(key);
          options.firedKeys?.add(key);
        }
      }

      if (appliedRule.touched) {
        touched = true;
        current = appliedRule.card;
        options.onRuleApplied?.(rule);
        if (options.counts) options.counts.set(rule.id, (options.counts.get(rule.id) ?? 0) + 1);
        if (options.log) {
          options.log.push({
            at: Date.now(),
            ruleId: rule.id,
            ruleName: rule.name,
            cardId: current.id,
            cardName: current.name,
            source: force ? 'manual' : 'auto',
            actions: appliedRule.actions,
          });
        }
        if (options.collectors) {
          if (!appliedRule.archived) {
            collectRuleRunDiff(before, current, options.collectors);
          }
          for (const comment of appliedRule.comments) {
            options.collectors.comments.push({
              cardId: current.id,
              cardName: before.name,
              actionId: comment.actionId,
              text: comment.text,
            });
          }
          for (const archived of appliedRule.archivedItems) {
            options.collectors.archived.push(archived);
          }
          for (const created of appliedRule.createdCards) {
            options.collectors.createdCards.push(created);
          }
        }
      }

      if (appliedRule.stopped || appliedRule.archived) {
        stopped = true;
        break;
      }

      if (appliedRule.moved && !force) {
        const chained = await this.executeRules(
          current,
          { kind: 'moved', fromListId: appliedRule.fromListId, toListId: current.idList },
          applied,
          depth + 1,
          false,
          undefined,
          options,
        );
        current = chained.card;
        if (chained.stopped) {
          stopped = true;
          break;
        }
      }
    }

    return { card: current, touched, stopped };
  }

  private async executeRule(
    card: TrelloCard,
    rule: Rule,
    catalog: ProcessCatalog = {},
  ): Promise<{
    card: TrelloCard;
    touched: boolean;
    moved: boolean;
    stopped: boolean;
    archived: boolean;
    fromListId: string;
    actions: string[];
    comments: Array<{ text: string; actionId?: string }>;
    archivedItems: RuleRunArchive[];
    createdCards: RuleRunCreatedCard[];
  }> {
    const fromListId = card.idList;
    const moveCandidate = rule.actions.find((action) => action.type === 'moveToList' && action.listId);
    const previousMoveCandidate = rule.actions.find((action) => action.type === 'moveToPreviousList');
    const boardMoveCandidate = rule.actions.find(
      (action) => action.type === 'moveToBoard' && action.targetBoardId && action.targetListId,
    );
    let targetListId = moveCandidate?.listId;
    let boardLists: Array<{ id: string; name: string }> | null = null;
    if (previousMoveCandidate && !targetListId && !boardMoveCandidate) {
      const lists = await this.getLists(rule.boardId).catch(() => null);
      if (lists) {
        boardLists = lists;
        const previousListId = await getPreviousListId(card.id);
        if (
          previousListId &&
          previousListId !== card.idList &&
          lists.some((list) => list.id === previousListId)
        ) {
          targetListId = previousListId;
        } else if (
          previousMoveCandidate.listId &&
          previousMoveCandidate.listId !== card.idList &&
          lists.some((list) => list.id === previousMoveCandidate.listId)
        ) {
          targetListId = previousMoveCandidate.listId;
        }
      }
    } else if (targetListId) {
      // Nunca move para uma lista de outro quadro: a regra é presa ao quadro dela.
      // Se a consulta falhar, não pode seguir sem a lista: o cartão ficaria no
      // lugar e o processo seria marcado como tratado. Falha para tentar de novo.
      try {
        boardLists = await this.getLists(rule.boardId);
      } catch (cause) {
        throw new TrelloError(
          'unknown',
          cause instanceof Error
            ? `Não foi possível conferir a lista de destino: ${cause.message}`
            : 'Não foi possível conferir a lista de destino.',
        );
      }
      if (!boardLists.some((list) => list.id === targetListId)) {
        throw new TrelloError(
          'validation',
          'A lista de destino desta regra não existe mais neste quadro. Escolha outra lista.',
        );
      }
    }
    const moveToTop = rule.actions.some((action) => action.type === 'moveToTop');
    const moveToBottom = rule.actions.some((action) => action.type === 'moveToBottom');
    const adds = rule.actions.filter((action) => action.type === 'addLabel' && Boolean(action.labelId));
    const removes = rule.actions.filter((action) => action.type === 'removeLabel' && Boolean(action.labelId));
    const addMembers = rule.actions.filter(
      (action) => action.type === 'addMember' && Boolean(action.memberId),
    );
    const removeMembers = rule.actions.filter(
      (action) => action.type === 'removeMember' && Boolean(action.memberId),
    );
    const startAction = rule.actions.find((action) => action.type === 'setStartDate');
    const dueAction = rule.actions.find((action) => action.type === 'setDueDate');
    const clearDates = rule.actions.some((action) => action.type === 'clearDates');
    const descriptionAction = rule.actions.find((action) => action.type === 'setDescription');
    const nameAction = rule.actions.find((action) => action.type === 'setCardName');
    const comments = rule.actions.filter(
      (action) => action.type === 'addComment' && Boolean(action.text?.trim()),
    );
    const checklistActions = rule.actions.filter(
      (action) => action.type === 'applyChecklist' && Boolean(action.templateId || action.templateName),
    );
    const followUpActions = rule.actions.filter(
      (action) => action.type === 'createFollowUpCard' && Boolean(action.targetListId),
    );
    const markComplete = rule.actions.some((action) => action.type === 'markComplete');
    const reopen = rule.actions.some((action) => action.type === 'reopenCard');
    const archive = rule.actions.some((action) => action.type === 'archiveCard');
    const stopChain = rule.actions.some((action) => action.type === 'stopChain');

    let touched = false;
    const actions: string[] = [];

    for (const action of adds) {
      if (card.labels.some((label) => label.id === action.labelId)) continue;
      await this.client.post(`/cards/${card.id}/idLabels`, { value: action.labelId });
      touched = true;
      actions.push(`Adicionar etiqueta${action.labelName ? ` "${action.labelName}"` : ''}`);
    }

    for (const action of removes) {
      if (!card.labels.some((label) => label.id === action.labelId)) continue;
      await this.client.delete(`/cards/${card.id}/idLabels/${action.labelId}`);
      touched = true;
      actions.push(`Remover etiqueta${action.labelName ? ` "${action.labelName}"` : ''}`);
    }

    for (const action of addMembers) {
      if ((card.idMembers ?? []).includes(action.memberId!)) continue;
      await this.client.post(`/cards/${card.id}/idMembers`, { value: action.memberId });
      touched = true;
      actions.push(`Adicionar responsável${action.memberName ? ` "${action.memberName}"` : ''}`);
    }

    for (const action of removeMembers) {
      if (!(card.idMembers ?? []).includes(action.memberId!)) continue;
      await this.client.delete(`/cards/${card.id}/idMembers/${action.memberId}`);
      touched = true;
      actions.push(`Remover responsável${action.memberName ? ` "${action.memberName}"` : ''}`);
    }

    const shouldMoveBoard = Boolean(
      boardMoveCandidate &&
        (card.idBoard !== boardMoveCandidate.targetBoardId ||
          card.idList !== boardMoveCandidate.targetListId),
    );
    const shouldMoveList = Boolean(!shouldMoveBoard && targetListId && targetListId !== card.idList);
    const finalListId = shouldMoveBoard
      ? boardMoveCandidate!.targetListId!
      : shouldMoveList && targetListId
        ? targetListId
        : card.idList;
    const finalListName =
      boardLists?.find((list) => list.id === finalListId)?.name ?? card.list?.name ?? '';

    const body: Record<string, string | boolean> = {};
    if (shouldMoveBoard && boardMoveCandidate) {
      body.idBoard = boardMoveCandidate.targetBoardId!;
      body.idList = boardMoveCandidate.targetListId!;
      body.pos = moveToTop ? 'top' : 'bottom';
    } else if (shouldMoveList || moveToTop || moveToBottom) {
      body.pos = moveToTop ? 'top' : 'bottom';
      if (shouldMoveList && targetListId) body.idList = targetListId;
    }

    const now = new Date();
    const linkedRecords = card.links
      .map((link) => catalog[link])
      .filter((record): record is NonNullable<typeof record> => Boolean(record));
    const primaryRecord = linkedRecords[0];
    const textContext = {
      processNumber: card.links[0],
      cardName: card.name,
      boardName: card.board?.name ?? '',
      listName: finalListName,
      ruleName: rule.name,
      processType: primaryRecord?.processType ?? '',
      specification: primaryRecord?.specification ?? '',
      markers: linkedRecords.flatMap((record) => record.markers ?? []),
      assignee: primaryRecord?.assignee ?? '',
      due: card.due,
      labelNames: card.labels.map((label) => label.name || label.color || '').filter(Boolean),
      now,
    };

    if (descriptionAction) {
      const rendered = renderRuleComment(descriptionAction.text ?? '', textContext);
      if (rendered) {
        const mode = descriptionAction.mode ?? 'append';
        const next = applyRuleText(card.description ?? '', rendered, mode, 'description');
        if (next !== (card.description ?? '')) {
          body.desc = renderLinks(next, card.links);
          touched = true;
          actions.push(mode === 'replace' ? 'Substituir descrição' : 'Alterar descrição');
        }
      }
    }

    if (nameAction) {
      const rendered = renderRuleComment(nameAction.text ?? '', textContext);
      if (rendered) {
        const mode = nameAction.mode ?? 'append';
        const next = applyRuleText(card.name, rendered, mode, 'name');
        if (next !== card.name) {
          body.name = next;
          touched = true;
          actions.push(mode === 'replace' ? 'Substituir nome do cartão' : 'Alterar nome do cartão');
        }
      }
    }

    const dateTarget = (action: typeof startAction, value: string | null | undefined): string | null => {
      if (!action) return null;
      if (action.onlyIfEmpty && value) return null;
      const base = action.fromCurrent && value ? new Date(value) : now;
      const safeBase = Number.isNaN(base.getTime()) ? now : base;
      const opts = { businessDays: action.businessDays, time: action.time };
      if (ruleDateMatches(value, action.days, safeBase, opts)) return null;
      return ruleDate(action.days ?? 0, safeBase, opts);
    };

    if (clearDates) {
      if (card.start || card.due) {
        body.start = 'null';
        body.due = 'null';
        touched = true;
        actions.push('Limpar início e término');
      }
    } else {
      const startTarget = dateTarget(startAction, card.start);
      const dueTarget = dateTarget(dueAction, card.due);
      if (startTarget) {
        body.start = startTarget;
        touched = true;
        actions.push(
          `Definir início (${ruleDateLabel(startAction?.days ?? 0, {
            businessDays: startAction?.businessDays,
            time: startAction?.time,
          })}${startAction?.fromCurrent ? ', a partir da data atual' : ''})`,
        );
      }
      if (dueTarget) {
        body.due = dueTarget;
        touched = true;
        actions.push(
          `Definir término (${ruleDateLabel(dueAction?.days ?? 0, {
            businessDays: dueAction?.businessDays,
            time: dueAction?.time,
          })}${dueAction?.fromCurrent ? ', a partir da data atual' : ''})`,
        );
      }
    }

    if (markComplete && !card.dueComplete) {
      body.dueComplete = true;
      touched = true;
      actions.push('Marcar como concluído');
    } else if (reopen && card.dueComplete) {
      body.dueComplete = false;
      touched = true;
      actions.push('Reabrir cartão');
    }

    if (Object.keys(body).length > 0) {
      await this.client.put(`/cards/${card.id}`, body);
      touched = true;
      if (shouldMoveBoard) {
        actions.push('Mover para outro quadro');
      } else if (shouldMoveList) {
        const listName = boardLists?.find((list) => list.id === targetListId)?.name ?? 'lista';
        actions.push(
          `Mover para a lista "${listName}"${moveToTop ? ' no topo' : moveToBottom ? ' no fim' : ''}`,
        );
      } else if (moveToTop) {
        actions.push('Mover para o topo');
      } else if (moveToBottom) {
        actions.push('Mover para o fim');
      }
    }

    const createdComments: Array<{ text: string; actionId?: string }> = [];
    if (comments.length > 0) {
      for (const comment of comments) {
        const text = renderRuleComment(comment.text ?? '', textContext);
        if (!text) continue;
        const response = await this.client.post<{ id?: string }>(`/cards/${card.id}/actions/comments`, {
          text,
        });
        touched = true;
        actions.push('Adicionar comentário');
        createdComments.push({ text, actionId: response?.id });
      }
    }

    if (checklistActions.length > 0) {
      let templates;
      try {
        templates = await listChecklistTemplates();
      } catch (cause) {
        throw new TrelloError(
          'unknown',
          cause instanceof Error
            ? `Não foi possível ler os modelos de checklist: ${cause.message}`
            : 'Não foi possível ler os modelos de checklist.',
        );
      }
      let existing: TrelloChecklist[];
      try {
        existing = await this.getChecklists(card.id, true);
      } catch (cause) {
        throw new TrelloError(
          'unknown',
          cause instanceof Error
            ? `Não foi possível ler as checklists do cartão: ${cause.message}`
            : 'Não foi possível ler as checklists do cartão.',
        );
      }
      for (const action of checklistActions) {
        const template =
          templates.find((item) => item.id === action.templateId) ??
          (action.templateName
            ? templates.find(
                (item) =>
                  item.name.trim().toLocaleLowerCase('pt-BR') ===
                  action.templateName?.trim().toLocaleLowerCase('pt-BR'),
              )
            : undefined);
        if (!template) {
          throw new TrelloError(
            'validation',
            `O modelo de checklist${action.templateName ? ` "${action.templateName}"` : ''} desta regra não existe mais. Escolha outro modelo.`,
          );
        }
        const nameKey = template.name.trim().toLocaleLowerCase('pt-BR');
        if (existing.some((item) => item.name.trim().toLocaleLowerCase('pt-BR') === nameKey)) {
          continue;
        }
        await this.createChecklistWithItems(card.id, template.name, template.items);
        existing.push({ id: '', name: template.name, idCard: card.id, checkItems: [] });
        touched = true;
        actions.push(`Aplicar checklist "${template.name}"`);
      }
    }

    const createdCards: RuleRunCreatedCard[] = [];
    for (const action of followUpActions) {
      const renderedTitle =
        renderRuleComment(action.text?.trim() || 'Acompanhamento: {titulo}', textContext) ||
        `Acompanhamento: ${card.name}`;
      const due =
        action.days !== undefined
          ? ruleDate(action.days, now, { businessDays: action.businessDays, time: action.time })
          : undefined;
      if (action.cloneCard) {
        const cloned = await this.client.post<TrelloCardApi>('/cards', {
          idCardSource: card.id,
          idList: action.targetListId,
          keepFromSource: 'all',
        });
        if (cloned?.id) {
          const patch: Record<string, string> = { name: renderedTitle };
          if (due) patch.due = due;
          if (action.keepSeiLinks === false) {
            patch.desc = stripLinks(card.desc);
          }
          await this.client.put(`/cards/${cloned.id}`, patch);
          createdCards.push({ cardId: cloned.id, cardName: renderedTitle });
          touched = true;
          actions.push(`Clonar cartão "${renderedTitle}"`);
        }
      } else {
        const baseDesc = `Criado automaticamente pela regra "${rule.name}" a partir de "${card.name}".`;
        const desc =
          action.keepSeiLinks !== false && card.links.length > 0
            ? renderLinks(baseDesc, card.links)
            : baseDesc;
        const postBody: Record<string, string> = {
          name: renderedTitle,
          desc,
          idList: action.targetListId!,
          pos: 'bottom',
        };
        if (due) postBody.due = due;
        const created = await this.client.post<TrelloCardApi>('/cards', postBody);
        if (created?.id) {
          createdCards.push({ cardId: created.id, cardName: renderedTitle });
          touched = true;
          actions.push(`Criar acompanhamento "${renderedTitle}"`);
        }
      }
    }

    const archivedItems: RuleRunArchive[] = [];
    if (archive && !card.closed) {
      await this.client.put(`/cards/${card.id}`, { closed: true });
      await removeCardFromCaches(card.id, card.idBoard);
      await this.forgetRecentLinked(card.id);
      await forgetCards([card.id]);
      archivedItems.push({ cardId: card.id, cardName: card.name });
      touched = true;
      actions.push('Arquivar cartão');
      return {
        card: { ...card, closed: true },
        touched: true,
        moved: false,
        stopped: true,
        archived: true,
        fromListId,
        actions,
        comments: createdComments,
        archivedItems,
        createdCards,
      };
    }

    if (stopChain) {
      actions.push('Encerrar cadeia de regras');
    }

    if (!touched) {
      return {
        card,
        touched: false,
        moved: false,
        stopped: stopChain,
        archived: false,
        fromListId,
        actions,
        comments: [],
        archivedItems: [],
        createdCards: [],
      };
    }

    const updated = await this.getCard(card.id, true);
    return {
      card: updated,
      touched: true,
      moved: updated.idList !== fromListId || updated.idBoard !== card.idBoard,
      stopped: stopChain,
      archived: false,
      fromListId,
      actions,
      comments: createdComments,
      archivedItems,
      createdCards,
    };
  }

  private async loadRuleDescribeNames(rule: Rule): Promise<{
    listNames: Record<string, string>;
    boardNames: Record<string, string>;
    labelNames: Record<string, string>;
    memberNames: Record<string, string>;
  }> {
    const listNames: Record<string, string> = {};
    const boardNames: Record<string, string> = {};
    const labelNames: Record<string, string> = {};
    const memberNames: Record<string, string> = {};

    const boardIds = new Set<string>([rule.boardId]);
    for (const action of rule.actions) {
      if (action.targetBoardId) boardIds.add(action.targetBoardId);
    }

    const boards = await this.getBoards().catch(() => [] as TrelloBoard[]);
    for (const board of boards) boardNames[board.id] = board.name;

    await Promise.all(
      Array.from(boardIds).map(async (boardId) => {
        const lists = await this.getLists(boardId).catch(() => [] as TrelloList[]);
        for (const list of lists) listNames[list.id] = list.name;
      }),
    );

    const labels = await this.getBoardLabels(rule.boardId).catch(() => [] as TrelloLabel[]);
    for (const label of labels) labelNames[label.id] = label.name || label.color || 'etiqueta';

    const needsMembers = rule.actions.some(
      (action) => action.type === 'addMember' || action.type === 'removeMember',
    );
    if (needsMembers) {
      const members = await this.getBoardMembers(rule.boardId).catch(() => [] as TrelloMember[]);
      for (const member of members) memberNames[member.id] = member.fullName || member.username;
    }

    return { listNames, boardNames, labelNames, memberNames };
  }

  async previewRuleNow(ruleId: string): Promise<{
    applied: number;
    total: number;
    items: Array<{ cardId: string; cardName: string; listName: string; changes: string[] }>;
  }> {
    const rules = await getRules();
    const rule = rules.find((item) => item.id === ruleId);
    if (!rule) throw new TrelloError('validation', 'Regra não encontrada.');
    if (ruleIssue(rule)) throw new TrelloError('validation', ruleIssue(rule) ?? 'Regra incompleta.');

    const allowsUnlinked = rule.requiresSeiLink === false;
    const cards = await this.getBoardCards(rule.boardId, true, true, false);
    const catalog = await this.safeProcessCatalog();
    const names = await this.loadRuleDescribeNames(rule);
    const now = new Date();
    const scoped = cards.filter(
      (card) => card.idBoard === rule.boardId && (allowsUnlinked || card.links.length > 0),
    );
    const matching = scoped.filter((card) => {
      const context = this.buildEvalContext(card, catalog, { now });
      return ruleAppliesNow(rule, card, context) && ruleWouldChange(rule, card, now);
    });
    const items = matching.slice(0, 100).map((card) => ({
      cardId: card.id,
      cardName: card.name,
      listName: card.list?.name ?? names.listNames[card.idList] ?? '',
      changes: describeRuleActionsForCard(rule, card, { now, ...names }),
    }));
    return { applied: matching.length, total: scoped.length, items };
  }

  async testRuleOnCard(
    rule: Rule,
    cardId: string,
  ): Promise<{
    matched: boolean;
    wouldChange: boolean;
    triggerMatches: boolean;
    reasons: Array<{ id: string; label: string; passed: boolean; detail: string }>;
    changes: string[];
  }> {
    const issue = ruleIssue(rule);
    if (issue) {
      return {
        matched: false,
        wouldChange: false,
        triggerMatches: false,
        reasons: [{ id: 'ruleIssue', label: 'Validação da regra', passed: false, detail: issue }],
        changes: [],
      };
    }
    const card = await this.getCard(cardId, false).catch(() => this.getCard(cardId, true));
    const catalog = await this.safeProcessCatalog();
    const names = await this.loadRuleDescribeNames(rule);
    const now = new Date();
    const evalContext = this.buildEvalContext(card, catalog, { now });
    const reasons: Array<{ id: string; label: string; passed: boolean; detail: string }> = [];

    const boardOk = card.idBoard === rule.boardId;
    reasons.push({
      id: 'board',
      label: 'Quadro',
      passed: boardOk,
      detail: boardOk ? 'Cartão está no quadro da regra' : 'Cartão está em outro quadro',
    });

    const seiOk =
      rule.requiresSeiLink === false ||
      card.links.length > 0 ||
      rule.trigger.type === 'processUnlinked';
    reasons.push({
      id: 'seiLink',
      label: 'Vínculo SEI',
      passed: seiOk,
      detail: seiOk ? 'Atende à exigência de vínculo SEI' : 'Cartão não possui vínculo SEI',
    });

    const condResult = evaluateRuleConditions(rule, card, evalContext);
    reasons.push(...condResult.checks);

    const triggerMatches = ruleAppliesNow({ ...rule, enabled: true }, card, evalContext);
    reasons.push({
      id: 'trigger',
      label: 'Gatilho atual',
      passed: triggerMatches,
      detail:
        rule.trigger.type === 'created'
          ? 'Gatilhos de criação só disparam ao criar novos cartões'
          : rule.trigger.type === 'leaveList' ||
              rule.trigger.type === 'processUnlinked' ||
              rule.trigger.type === 'checklistItemCompleted'
            ? 'Gatilhos de evento instantâneo só disparam no momento da ação'
            : triggerMatches
              ? 'Cartão atende à condição atual do gatilho'
              : 'Cartão não está na condição atual do gatilho',
    });

    const wouldChange = ruleWouldChange(rule, card, now);
    const changes = describeRuleActionsForCard(rule, card, { now, ...names });
    const matched = boardOk && seiOk && condResult.passed && triggerMatches;
    return { matched, wouldChange, triggerMatches, reasons, changes };
  }

  async applyRuleNow(
    ruleId: string,
    dryRun = false,
  ): Promise<{ applied: number; total: number; failed?: number }> {
    const rules = await getRules();
    const rule = rules.find((item) => item.id === ruleId);
    if (!rule) {
      throw new TrelloError('validation', 'Regra não encontrada.');
    }
    if (ruleIssue(rule)) {
      throw new TrelloError('validation', ruleIssue(rule) ?? 'Regra incompleta.');
    }

    const allowsUnlinked = rule.requiresSeiLink === false;
    // Leitura fresca direto do quadro da regra, sem reconcile: o preview não
    // pode executar regras automáticas nem usar cache/busca antiga.
    const cards = await this.getBoardCards(rule.boardId, true, true, false);
    const catalog = await this.safeProcessCatalog();
    // Só entram cartões do quadro da regra e que ainda mudariam algo.
    const scoped = cards.filter(
      (card) => card.idBoard === rule.boardId && (allowsUnlinked || card.links.length > 0),
    );
    const matching = scoped.filter((card) => {
      const context = this.buildEvalContext(card, catalog);
      return ruleAppliesNow(rule, card, context) && ruleWouldChange(rule, card);
    });
    if (dryRun) {
      return { applied: matching.length, total: scoped.length };
    }

    let applied = 0;
    let failed = 0;
    const touched: Array<{ card: TrelloCard; previousBoardId: string }> = [];
    const collectors = this.createRunCollectors();
    const counts = new Map<string, number>();
    const log: RuleLogEntry[] = [];

    for (const card of matching) {
      try {
        const result = await this.executeRules(
          card,
          { kind: 'seiUpdated' },
          new Set<string>(),
          0,
          true,
          rule.id,
          {
            counts,
            log,
            collectors,
            catalog,
          },
        );
        if (!result.touched) continue;

        applied += 1;
        if (!result.card.closed) touched.push({ card: result.card, previousBoardId: card.idBoard });
      } catch {
        // Uma falha isolada não interrompe a aplicação nos demais cartões.
        failed += 1;
      }
    }

    if (touched.length > 0) {
      const touchedCards = touched.map((entry) => entry.card);
      await Promise.all(
        touched.map((entry) =>
          patchCardInCaches(entry.card, entry.previousBoardId, { invalidateSearch: false }),
        ),
      );
      await this.rememberProcessCards(touchedCards);
      await this.rememberRecentLinked(touchedCards);
      await cacheDeleteByPrefix('search:');
      await mergeSyncSnapshot(touchedCards);
    }
    await recordRuleApplications(counts, 'manual');
    await pushRuleLog(log);

    if (this.hasRunChanges(collectors)) {
      await pushRuleRun({
        id: `run_${Date.now().toString(36)}`,
        at: Date.now(),
        ruleId: rule.id,
        ruleName: rule.name,
        source: 'manual',
        ...collectors,
      });
    }

    return { applied, total: scoped.length, failed };
  }

  /**
   * Dispara as regras de "processo SEI atualizado" quando a lista do SEI
   * detecta novidade. Idempotente por `(processNumber, unreadSince, cardId, ruleId)`.
   */
  async applySeiUpdateRules(
    processNumbers: string[],
  ): Promise<{ applied: number; failedProcesses: string[] }> {
    const processes = new Set(
      processNumbers
        .map((number) => normalizeProcessNumber(number))
        .filter((number): number is string => Boolean(number)),
    );
    if (processes.size === 0) return { applied: 0, failedProcesses: [] };

    // `strict`: se a busca/consulta falhar, não usa cache velho. O processo
    // continua pendente e a regra é tentada de novo na próxima leitura.
    const allLinked = await this.getAllLinkedCards(true, true);
    const rules = await getRules();
    const ruleBoardIds = Array.from(
      new Set(
        rules
          .filter(
            (rule) =>
              rule.enabled && rule.trigger.type === 'seiUpdated' && Boolean(rule.boardId),
          )
          .map((rule) => rule.boardId),
      ),
    );
    const boardResults = await mapLimit(ruleBoardIds, 2, async (boardId) => {
      try {
        return { cards: await this.getBoardCards(boardId, true, true), failed: false };
      } catch {
        return { cards: [] as TrelloCard[], failed: true };
      }
    });
    const boardsFailed = boardResults.some((result) => result.failed);
    const cards = mergeById(
      ...boardResults.map((result) => result.cards),
      allLinked,
    );
    const relevant = cards.filter((card) => card.links.some((link) => processes.has(link)));
    if (relevant.length === 0) {
      return {
        applied: 0,
        failedProcesses: boardsFailed ? Array.from(processes) : [],
      };
    }

    const catalog = await this.safeProcessCatalog();
    const firedKeys = await getFiredRuleKeys();
    const newlyFiredKeys = new Set<string>();
    const collectors = this.createRunCollectors();

    let applied = 0;
    const failed = new Set<string>();
    const touched: Array<{ card: TrelloCard; previousBoardId: string }> = [];
    const counts = new Map<string, number>();
    const log: RuleLogEntry[] = [];
    let lastRuleId = '';
    let lastRuleName = '';

    for (const card of relevant) {
      try {
        const result = await this.executeRules(
          card,
          { kind: 'seiUpdated' },
          new Set<string>(),
          0,
          false,
          undefined,
          {
            counts,
            log,
            collectors,
            catalog,
            firedKeys,
            newlyFiredKeys,
            idempotencyCheck: (rule, currentCard) => {
              if (rule.trigger.type !== 'seiUpdated') return null;
              const matchingLinks = currentCard.links.filter((link) => processes.has(link));
              if (matchingLinks.length === 0) return null;
              return matchingLinks.map((processNumber) => {
                const record = catalog[processNumber];
                const unreadSince = record?.unreadSince ?? record?.updatedAt ?? 0;
                return seiRuleKey(processNumber, unreadSince, currentCard.id, rule.id);
              });
            },
            onRuleApplied: (rule) => {
              lastRuleId = rule.id;
              lastRuleName = rule.name;
            },
          },
        );
        if (result.touched) {
          applied += 1;
          if (!result.card.closed) {
            touched.push({ card: result.card, previousBoardId: card.idBoard });
          }
        }
      } catch {
        for (const link of card.links) {
          if (processes.has(link)) failed.add(link);
        }
      }
    }

    if (boardsFailed) {
      const covered = new Set(relevant.flatMap((card) => card.links));
      for (const number of processes) {
        if (!covered.has(number)) failed.add(number);
      }
    }

    if (newlyFiredKeys.size > 0) {
      await markRulesFired(Array.from(newlyFiredKeys));
    }

    if (touched.length > 0) {
      const touchedCards = touched.map((entry) => entry.card);
      await Promise.all(
        touched.map((entry) =>
          patchCardInCaches(entry.card, entry.previousBoardId, { invalidateSearch: false }),
        ),
      );
      await this.rememberProcessCards(touchedCards);
      await this.rememberRecentLinked(touchedCards);
      await cacheDeleteByPrefix('search:');
      await mergeSyncSnapshot(touchedCards);
    }
    await recordRuleApplications(counts, 'auto');
    await pushRuleLog(log);
    if (this.hasRunChanges(collectors)) {
      await pushRuleRun({
        id: `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        at: Date.now(),
        ruleId: counts.size === 1 ? lastRuleId : 'auto',
        ruleName:
          counts.size === 1
            ? lastRuleName || 'Novidade do SEI'
            : `Regras automáticas (${counts.size})`,
        source: 'auto',
        ...collectors,
      });
    }
    return { applied, failedProcesses: Array.from(failed) };
  }

  /**
   * Dispara as regras `seiAssigned` e `seiMarkerAdded` quando a lista do SEI
   * detecta mudança de atribuição ou novo marcador em processo já conhecido.
   * Retorna imediatamente com zero chamadas HTTP se não houver regra ativa.
   */
  async applySeiMetadataRules(input: {
    assigned: string[];
    markers: string[];
  }): Promise<{ applied: number }> {
    const assignedSet = new Set(
      input.assigned
        .map((number) => normalizeProcessNumber(number))
        .filter((number): number is string => Boolean(number)),
    );
    const markerSet = new Set(
      input.markers
        .map((number) => normalizeProcessNumber(number))
        .filter((number): number is string => Boolean(number)),
    );
    if (assignedSet.size === 0 && markerSet.size === 0) return { applied: 0 };

    const rules = await getRules();
    const activeRules = rules.filter(
      (rule) =>
        rule.enabled &&
        Boolean(rule.boardId) &&
        ((rule.trigger.type === 'seiAssigned' && assignedSet.size > 0) ||
          (rule.trigger.type === 'seiMarkerAdded' && markerSet.size > 0)),
    );
    if (activeRules.length === 0) return { applied: 0 };

    const boardIds = Array.from(new Set(activeRules.map((rule) => rule.boardId)));
    const boardResults = await mapLimit(boardIds, 2, async (boardId) => {
      try {
        return await this.getBoardCards(boardId, true, false, false);
      } catch {
        return [] as TrelloCard[];
      }
    });
    const allCards = mergeById(...boardResults);
    const relevant = allCards.filter((card) =>
      card.links.some((link) => assignedSet.has(link) || markerSet.has(link)),
    );
    if (relevant.length === 0) return { applied: 0 };

    const catalog = await this.safeProcessCatalog();
    const firedKeys = await getFiredRuleKeys();
    const newlyFiredKeys = new Set<string>();
    const collectors = this.createRunCollectors();
    const counts = new Map<string, number>();
    const log: RuleLogEntry[] = [];
    const touched: Array<{ card: TrelloCard; previousBoardId: string }> = [];
    let applied = 0;
    let lastRuleId = '';
    let lastRuleName = '';

    for (const card of relevant) {
      let current = card;
      let cardTouched = false;
      const kinds: Array<'seiAssigned' | 'seiMarkerAdded'> = [];
      if (card.links.some((link) => assignedSet.has(link))) kinds.push('seiAssigned');
      if (card.links.some((link) => markerSet.has(link))) kinds.push('seiMarkerAdded');

      for (const kind of kinds) {
        try {
          const result = await this.executeRules(
            current,
            { kind },
            new Set<string>(),
            0,
            false,
            undefined,
            {
              counts,
              log,
              collectors,
              catalog,
              firedKeys,
              newlyFiredKeys,
              idempotencyCheck: (rule, currentCard) => {
                if (rule.trigger.type === 'seiAssigned' && kind === 'seiAssigned') {
                  const links = currentCard.links.filter((link) => assignedSet.has(link));
                  return links
                    .map((processNumber) => {
                      const assignee = catalog[processNumber]?.assignee ?? '';
                      return assignee
                        ? seiAssignedRuleKey(processNumber, assignee, currentCard.id, rule.id)
                        : '';
                    })
                    .filter(Boolean);
                }
                if (rule.trigger.type === 'seiMarkerAdded' && kind === 'seiMarkerAdded') {
                  const links = currentCard.links.filter((link) => markerSet.has(link));
                  return links
                    .map((processNumber) => {
                      const markers = [...(catalog[processNumber]?.markers ?? [])]
                        .map((item) => item.trim().toLocaleLowerCase('pt-BR'))
                        .sort()
                        .join('|');
                      return markers
                        ? seiMarkerRuleKey(processNumber, markers, currentCard.id, rule.id)
                        : '';
                    })
                    .filter(Boolean);
                }
                return null;
              },
              onRuleApplied: (rule) => {
                lastRuleId = rule.id;
                lastRuleName = rule.name;
              },
            },
          );
          current = result.card;
          if (result.touched) {
            applied += 1;
            cardTouched = true;
          }
          if (current.closed || result.stopped) break;
        } catch {
          // uma falha isolada não bloqueia os demais cartões
        }
      }
      if (cardTouched && !current.closed) {
        touched.push({ card: current, previousBoardId: card.idBoard });
      }
    }

    if (newlyFiredKeys.size > 0) {
      await markRulesFired(Array.from(newlyFiredKeys));
    }
    if (touched.length > 0) {
      const touchedCards = touched.map((entry) => entry.card);
      await Promise.all(
        touched.map((entry) =>
          patchCardInCaches(entry.card, entry.previousBoardId, { invalidateSearch: false }),
        ),
      );
      await this.rememberProcessCards(touchedCards);
      await this.rememberRecentLinked(touchedCards);
      await cacheDeleteByPrefix('search:');
      await mergeSyncSnapshot(touchedCards);
    }
    await recordRuleApplications(counts, 'auto');
    await pushRuleLog(log);
    if (this.hasRunChanges(collectors)) {
      await pushRuleRun({
        id: `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        at: Date.now(),
        ruleId: counts.size === 1 ? lastRuleId : 'auto-sei-meta',
        ruleName:
          counts.size === 1
            ? lastRuleName || 'Metadados do SEI'
            : `Regras SEI (${counts.size})`,
        source: 'auto',
        ...collectors,
      });
    }
    return { applied };
  }

  /**
   * Avalia regras proativas de prazo (`dueSoon`, `overdue`) e inatividade (`staleDays`).
   * Retorna imediatamente com zero chamadas HTTP se não houver regras ativas.
   */
  async applyScheduledDueRules(now = new Date()): Promise<{ applied: number }> {
    const rules = await getRules();
    const dueRules = rules.filter(
      (rule) =>
        rule.enabled &&
        Boolean(rule.boardId) &&
        (rule.trigger.type === 'dueSoon' ||
          rule.trigger.type === 'overdue' ||
          rule.trigger.type === 'staleDays'),
    );
    if (dueRules.length === 0) return { applied: 0 };

    const boardIds = Array.from(new Set(dueRules.map((rule) => rule.boardId)));
    const boardResults = await mapLimit(boardIds, 2, async (boardId) => {
      try {
        return await this.getBoardCards(boardId, true, false, false);
      } catch {
        return [] as TrelloCard[];
      }
    });
    const cards = mergeById(...boardResults);
    if (cards.length === 0) return { applied: 0 };

    const hasStaleRules = dueRules.some((rule) => rule.trigger.type === 'staleDays');
    const catalog = await this.safeProcessCatalog();
    const firedKeys = await getFiredRuleKeys();
    const newlyFiredKeys = new Set<string>();
    const collectors = this.createRunCollectors();
    const counts = new Map<string, number>();
    const log: RuleLogEntry[] = [];
    const touched: Array<{ card: TrelloCard; previousBoardId: string }> = [];
    let applied = 0;
    let lastRuleId = '';
    let lastRuleName = '';

    for (const card of cards) {
      if (card.dueComplete || card.closed) continue;
      if (!card.due && !hasStaleRules) continue;
      let current = card;
      let cardTouched = false;
      const kinds: Array<'overdue' | 'dueSoon' | 'staleDays'> = [];
      if (card.due) kinds.push('overdue', 'dueSoon');
      if (hasStaleRules && card.lastActivity) kinds.push('staleDays');

      for (const kind of kinds) {
        const result = await this.executeRules(
          current,
          { kind },
          new Set<string>(),
          0,
          false,
          undefined,
          {
            counts,
            log,
            collectors,
            catalog,
            now,
            firedKeys,
            newlyFiredKeys,
            idempotencyCheck: (rule, currentCard) => {
              if (
                (rule.trigger.type === 'dueSoon' || rule.trigger.type === 'overdue') &&
                currentCard.due
              ) {
                return [dueRuleKey(rule.trigger.type, currentCard.id, currentCard.due, rule.id)];
              }
              if (rule.trigger.type === 'staleDays' && currentCard.lastActivity) {
                const days = rule.trigger.staleDays ?? DEFAULT_STALE_DAYS;
                if (days > 0) {
                  return [staleRuleKey(currentCard.id, currentCard.lastActivity, rule.id)];
                }
              }
              return null;
            },
            onRuleApplied: (rule) => {
              lastRuleId = rule.id;
              lastRuleName = rule.name;
            },
          },
        );
        current = result.card;
        if (result.touched) {
          applied += 1;
          cardTouched = true;
        }
        if (current.dueComplete || current.closed || result.stopped) break;
      }
      if (cardTouched && !current.closed) {
        touched.push({ card: current, previousBoardId: card.idBoard });
      }
    }

    if (newlyFiredKeys.size > 0) {
      await markRulesFired(Array.from(newlyFiredKeys));
    }
    if (touched.length > 0) {
      const touchedCards = touched.map((entry) => entry.card);
      await Promise.all(
        touched.map((entry) =>
          patchCardInCaches(entry.card, entry.previousBoardId, { invalidateSearch: false }),
        ),
      );
      await this.rememberProcessCards(touchedCards);
      await this.rememberRecentLinked(touchedCards);
      await cacheDeleteByPrefix('search:');
      await mergeSyncSnapshot(touchedCards);
    }
    await recordRuleApplications(counts, 'auto');
    await pushRuleLog(log);
    if (this.hasRunChanges(collectors)) {
      await pushRuleRun({
        id: `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        at: Date.now(),
        ruleId: counts.size === 1 ? lastRuleId : 'auto-due',
        ruleName:
          counts.size === 1
            ? lastRuleName || 'Regra de prazo'
            : `Regras de prazo (${counts.size})`,
        source: 'auto',
        ...collectors,
      });
    }
    return { applied };
  }

  /**
   * Desfaz uma execução de regras (manual ou automática): devolve cartões à
   * lista/quadro de origem, reverte etiquetas, membros, datas, conclusão,
   * textos, arquivamento, remove comentários e arquiva cartões de acompanhamento criados.
   */
  async undoRuleRun(runId?: string): Promise<{ reverted: number; total: number; cards: number }> {
    const runs = await getRuleRuns();
    const run = runId ? runs.find((item) => item.id === runId) : runs[0];
    if (!run) {
      throw new TrelloError('validation', 'Nenhuma aplicação em massa para desfazer.');
    }

    const touched: TrelloCard[] = [];
    let reverted = 0;

    for (const move of run.moves) {
      try {
        const card = await this.getCard(move.cardId, true);
        if (card.idList !== move.toListId) continue;
        if (move.toBoardId && card.idBoard !== move.toBoardId) continue;
        const body: Record<string, string> = { idList: move.fromListId };
        if (move.fromBoardId && move.fromBoardId !== move.toBoardId) {
          body.idBoard = move.fromBoardId;
        }
        await this.client.put(`/cards/${card.id}`, body);
        touched.push(await this.getCard(card.id, true));
        reverted += 1;
      } catch {
        // lista de origem removida ou cartão apagado: mantém como está
      }
    }

    for (const change of run.labels) {
      try {
        const card = await this.getCard(change.cardId, true);
        const has = card.labels.some((label) => label.id === change.labelId);
        if (change.added !== has) continue;
        if (change.added) {
          await this.client.delete(`/cards/${card.id}/idLabels/${change.labelId}`);
        } else {
          await this.client.post(`/cards/${card.id}/idLabels`, { value: change.labelId });
        }
        touched.push(await this.getCard(card.id, true));
        reverted += 1;
      } catch {
        // etiqueta removida ou cartão apagado: mantém como está
      }
    }

    for (const change of run.members ?? []) {
      try {
        const card = await this.getCard(change.cardId, true);
        const has = (card.idMembers ?? []).includes(change.memberId);
        if (change.added !== has) continue;
        if (change.added) {
          await this.client.delete(`/cards/${card.id}/idMembers/${change.memberId}`);
        } else {
          await this.client.post(`/cards/${card.id}/idMembers`, { value: change.memberId });
        }
        touched.push(await this.getCard(card.id, true));
        reverted += 1;
      } catch {
        // membro removido ou cartão apagado
      }
    }

    for (const change of run.dates) {
      try {
        const card = await this.getCard(change.cardId, true);
        if ((card.start ?? null) !== (change.start ?? null)) continue;
        if ((card.due ?? null) !== (change.due ?? null)) continue;
        const body: Record<string, string> = {};
        if ((change.previousStart ?? null) !== (card.start ?? null)) {
          body.start = change.previousStart ?? 'null';
        }
        if ((change.previousDue ?? null) !== (card.due ?? null)) {
          body.due = change.previousDue ?? 'null';
        }
        if (Object.keys(body).length === 0) continue;
        await this.client.put(`/cards/${card.id}`, body);
        touched.push(await this.getCard(card.id, true));
        reverted += 1;
      } catch {
        // cartão apagado ou data alterada depois: mantém como está
      }
    }

    for (const change of run.completes) {
      try {
        const card = await this.getCard(change.cardId, true);
        if (card.dueComplete !== change.value) continue;
        await this.client.put(`/cards/${card.id}`, { dueComplete: change.previous });
        touched.push(await this.getCard(card.id, true));
        reverted += 1;
      } catch {
        // cartão apagado ou conclusão alterada depois: mantém como está
      }
    }

    for (const change of run.descriptions ?? []) {
      try {
        const card = await this.getCard(change.cardId, true);
        if ((card.description ?? '') !== change.next) continue;
        await this.client.put(`/cards/${card.id}`, {
          desc: renderLinks(change.previous, card.links),
        });
        touched.push(await this.getCard(card.id, true));
        reverted += 1;
      } catch {
        // cartão apagado ou descrição alterada depois: mantém como está
      }
    }

    for (const change of run.names ?? []) {
      try {
        const card = await this.getCard(change.cardId, true);
        if (card.name !== change.next) continue;
        await this.client.put(`/cards/${card.id}`, { name: change.previous });
        touched.push(await this.getCard(card.id, true));
        reverted += 1;
      } catch {
        // cartão apagado ou nome alterado depois: mantém como está
      }
    }

    for (const archived of run.archived ?? []) {
      try {
        await this.client.put(`/cards/${archived.cardId}`, { closed: false });
        touched.push(await this.getCard(archived.cardId, true));
        reverted += 1;
      } catch {
        // cartão apagado
      }
    }

    for (const created of run.createdCards ?? []) {
      try {
        await this.client.put(`/cards/${created.cardId}`, { closed: true });
        await removeCardFromCaches(created.cardId);
        reverted += 1;
      } catch {
        // cartão apagado manualmente
      }
    }

    for (const comment of run.comments) {
      if (!comment.actionId) continue;
      try {
        await this.client.delete(`/actions/${comment.actionId}`);
        reverted += 1;
      } catch {
        // comentário apagado manualmente: mantém como está
      }
    }

    if (reverted > 0) {
      await invalidateAllCardCaches();
      if (touched.length > 0) await this.rememberProcessCards(touched);
    }
    if (touched.length > 0) await mergeSyncSnapshot(touched);
    await dropRuleRun(run.id);

    return {
      reverted,
      total: ruleRunChangeCount(run),
      cards: ruleRunCardCount(run),
    };
  }

  async undoLastRuleRun(): Promise<{ reverted: number; total: number; cards: number }> {
    return this.undoRuleRun();
  }

  async deleteCard(cardId: string): Promise<void> {
    let links: string[] = [];
    let boardId: string | undefined;
    try {
      const existing = await this.getCard(cardId, false);
      links = existing.links;
      boardId = existing.idBoard;
    } catch {
      links = [];
      boardId = undefined;
    }
    await this.client.delete(`/cards/${cardId}`);
    await removeCardFromCaches(cardId, boardId);
    await this.forgetRecentLinked(cardId);
    await forgetCards([cardId]);
    if (links.length > 0) await this.forgetCardFromAllProcesses(cardId, links);
  }

  async linkCards(cardIds: string[], processNumber: string): Promise<BulkLinkResult[]> {
    const unique = Array.from(new Set(cardIds.filter(Boolean)));
    const results = await mapLimit(unique, 2, async (cardId) => {
      try {
        const current = await this.getCard(cardId, true);
        if (hasLink(current.desc, processNumber)) {
          return { cardId, status: 'already' as const, card: current };
        }
        await this.client.put(`/cards/${cardId}`, {
          desc: addLink(current.desc, processNumber),
        });
        let card = await this.getCard(cardId, true);
        try {
          card = await this.runRules(card, { kind: 'processLinked' });
        } catch {
          // falha na regra não impede a vinculação do cartão
        }
        return { cardId, status: 'linked' as const, card };
      } catch (error) {
        return {
          cardId,
          status: 'error' as const,
          message: error instanceof Error ? error.message : 'Falha ao vincular o cartão.',
        };
      }
    });

    const linkedCards = results
      .map((result) => result.card)
      .filter((card): card is TrelloCard => Boolean(card));
    if (linkedCards.length > 0) {
      await Promise.all(
        linkedCards.map((card) =>
          patchCardInCaches(card, undefined, { invalidateSearch: false }),
        ),
      );
      await cacheDeleteByPrefix('search:');
    }
    await mergeSyncSnapshot(linkedCards);
    await this.rememberProcessCards(linkedCards);
    await this.rememberRecentLinked(linkedCards);
    return results;
  }

  async linkCardsToProcesses(cardIds: string[], processNumbers: string[]): Promise<BulkLinkResult[]> {
    const processes = Array.from(
      new Set(
        processNumbers
          .map((process) => normalizeProcessNumber(process))
          .filter((process): process is string => Boolean(process)),
      ),
    );
    if (processes.length === 0) {
      throw new TrelloError('validation', 'Informe pelo menos um número de processo válido.');
    }

    const unique = Array.from(new Set(cardIds.filter(Boolean)));
    const results = await mapLimit(unique, 2, async (cardId) => {
      try {
        const current = await this.getCard(cardId, true);
        const existing = parseLinks(current.desc);
        const newLinks = processes.filter((processNumber) => !existing.includes(processNumber));
        if (newLinks.length === 0) {
          return { cardId, status: 'already' as const, card: current };
        }
        const links = [...newLinks, ...existing];
        const desc = renderLinks(current.desc, links);
        await this.client.put(`/cards/${cardId}`, { desc });
        let card = await this.getCard(cardId, true);
        try {
          card = await this.runRules(card, { kind: 'processLinked' });
        } catch {
          // falha na regra não impede a vinculação do cartão
        }
        return { cardId, status: 'linked' as const, card };
      } catch (error) {
        return {
          cardId,
          status: 'error' as const,
          message: error instanceof Error ? error.message : 'Falha ao vincular o cartão.',
        };
      }
    });

    const linkedCards = results
      .map((result) => result.card)
      .filter((card): card is TrelloCard => Boolean(card));
    if (linkedCards.length > 0) {
      await Promise.all(
        linkedCards.map((card) =>
          patchCardInCaches(card, undefined, { invalidateSearch: false }),
        ),
      );
      await cacheDeleteByPrefix('search:');
    }
    await mergeSyncSnapshot(linkedCards);
    await this.rememberProcessCards(linkedCards);
    await this.rememberRecentLinked(linkedCards);
    return results;
  }

  async unlinkCard(cardId: string, processNumber: string): Promise<TrelloCard> {
    const current = await this.getCard(cardId, true);
    if (!hasLink(current.desc, processNumber)) return current;
    await this.client.put(`/cards/${cardId}`, {
      desc: removeLink(current.desc, processNumber),
    });
    let updated = await this.getCard(cardId, true);
    try {
      updated = await this.runRules(updated, { kind: 'processUnlinked' });
    } catch {
      // falha na regra não impede a desvinculação do cartão
    }
    await mergeSyncSnapshot([updated]);
    await this.forgetCardFromProcess(cardId, processNumber);
    await this.rememberProcessCards([updated]);
    if (updated.links.length > 0 && !updated.closed) {
      await this.rememberRecentLinked([updated]);
    } else {
      await this.forgetRecentLinked(updated.id);
    }
    await patchCardInCaches(updated);
    return updated;
  }

  async getBoardLabels(boardId: string, fresh = false): Promise<TrelloLabel[]> {
    const load = async () => {
      const labels = await this.client.get<TrelloLabel[]>(`/boards/${boardId}/labels`, {
        fields: LABEL_FIELDS,
        limit: MAX_CARDS,
      });
      return (labels ?? []).filter((label) => Boolean(label?.id));
    };

    if (fresh) {
      const labels = await load();
      await cacheSet(`labels:${boardId}`, labels);
      return labels;
    }

    return cacheGetOrSet(`labels:${boardId}`, CACHE_TTL.boardLabels, load);
  }

  async getBoardMembers(boardId: string, fresh = false): Promise<TrelloMember[]> {
    const load = async () => {
      const members = await this.client.get<TrelloMember[]>(`/boards/${boardId}/members`, {
        fields: MEMBER_FIELDS,
      });
      return (Array.isArray(members) ? members : [])
        .filter((member) => Boolean(member?.id))
        .sort((a, b) =>
          (a.fullName || a.username || '').localeCompare(b.fullName || b.username || '', 'pt-BR'),
        );
    };

    if (fresh) {
      const members = await load();
      await cacheSet(`members:${boardId}`, members);
      return members;
    }

    return cacheGetOrSet(`members:${boardId}`, CACHE_TTL.boardLabels, load);
  }

  async createLabel(boardId: string, name: string, color: string): Promise<TrelloLabel> {
    const label = await this.client.post<TrelloLabel>('/labels', {
      idBoard: boardId,
      name: name.trim(),
      color,
    });
    await cacheDelete(`labels:${boardId}`);
    return label;
  }

  async updateLabel(
    boardId: string,
    labelId: string,
    patch: { name?: string; color?: string },
  ): Promise<TrelloLabel> {
    const body: Record<string, string> = {};
    if (patch.name !== undefined) body.name = patch.name.trim();
    if (patch.color !== undefined) body.color = patch.color;
    const label = await this.client.put<TrelloLabel>(`/labels/${labelId}`, body);
    await cacheDeleteByPrefixes([
      `labels:${boardId}`,
      `boardcards:${boardId}`,
      `boardmeta:${boardId}`,
      'all-linked',
      'card:',
      'search:',
    ]);
    return label;
  }

  async deleteLabel(boardId: string, labelId: string): Promise<void> {
    await this.client.delete(`/labels/${labelId}`);
    await cacheDeleteByPrefixes([
      `labels:${boardId}`,
      `boardcards:${boardId}`,
      `boardmeta:${boardId}`,
      'all-linked',
      'card:',
      'search:',
    ]);
  }

  async addLabelToCard(cardId: string, labelId: string): Promise<TrelloCard> {
    await this.client.post(`/cards/${cardId}/idLabels`, { value: labelId });
    let card = await this.getCard(cardId, true);
    card = await this.runRules(card, { kind: 'labelAdded', labelId });
    await mergeSyncSnapshot([card]);
    await patchCardInCaches(card);
    return card;
  }

  async removeLabelFromCard(cardId: string, labelId: string): Promise<TrelloCard> {
    await this.client.delete(`/cards/${cardId}/idLabels/${labelId}`);
    let card = await this.getCard(cardId, true);
    card = await this.runRules(card, { kind: 'labelRemoved', labelId });
    await mergeSyncSnapshot([card]);
    await patchCardInCaches(card);
    return card;
  }

  async getAttachments(cardId: string): Promise<TrelloAttachment[]> {
    const attachments = await this.client.get<TrelloAttachment[]>(`/cards/${cardId}/attachments`, {
      fields: ATTACHMENT_FIELDS,
    });
    return (attachments ?? []).filter((attachment) => Boolean(attachment?.id));
  }

  async addAttachmentUrl(cardId: string, url: string, name?: string): Promise<TrelloAttachment> {
    const attachment = await this.client.post<TrelloAttachment>(`/cards/${cardId}/attachments`, {
      url,
      name: name?.trim() || undefined,
    });
    await invalidateCardBadges(cardId);
    try {
      let card = await this.getCard(cardId, true);
      card = await this.runRules(card, { kind: 'attachmentAdded' });
      await mergeSyncSnapshot([card]);
      await patchCardInCaches(card);
    } catch {
      // falha na avaliação da regra não impede o anexo
    }
    return attachment;
  }

  async addAttachmentFile(
    cardId: string,
    bytes: Uint8Array,
    name: string,
    mimeType: string,
  ): Promise<TrelloAttachment> {
    const attachment = await this.client.postMultipart<TrelloAttachment>(`/cards/${cardId}/attachments`, {
      bytes,
      name,
      mimeType,
    });
    await invalidateCardBadges(cardId);
    try {
      let card = await this.getCard(cardId, true);
      card = await this.runRules(card, { kind: 'attachmentAdded' });
      await mergeSyncSnapshot([card]);
      await patchCardInCaches(card);
    } catch {
      // falha na avaliação da regra não impede o anexo
    }
    return attachment;
  }

  async deleteAttachment(cardId: string, attachmentId: string): Promise<void> {
    await this.client.delete(`/cards/${cardId}/attachments/${attachmentId}`);
    await invalidateCardBadges(cardId);
  }

  async copyCard(cardId: string, listId: string): Promise<TrelloCard> {
    const raw = await this.client.post<TrelloCardApi>('/cards', {
      idCardSource: cardId,
      idList: listId,
      keepFromSource: 'all',
    });
    const card = toCard(raw);
    await cacheDeleteByPrefixes([
      raw?.idBoard ? `boardcards:${raw.idBoard}` : 'boardcards:',
      raw?.idBoard ? `boardmeta:${raw.idBoard}` : 'boardmeta:',
      'all-linked',
      'search:',
    ]);
    if (card.links.length > 0 && !card.closed) {
      await this.rememberProcessCards([card]);
      await this.rememberRecentLinked([card]);
    }
    return card;
  }

  async createCardMirror(cardId: string, listId: string): Promise<{ card: TrelloCard; group: MirrorGroup }> {
    const card = await this.copyCard(cardId, listId);
    const group = await addMirror(cardId, card.id);
    return { card, group };
  }

  private mirrorSync: Promise<{ updated: number }> | null = null;

  private async syncMirrorGroup(group: MirrorGroup): Promise<number> {
    let cards: TrelloCard[] = [];
    let batched = false;
    if (group.cardIds.length >= 2 && typeof this.client.batchGet === 'function') {
      try {
        const urls = group.cardIds.map(
          (id) => `/cards/${id}?fields=${CARD_FIELDS}&board=true&list=true`,
        );
        const batchResults = await this.client.batchGet<TrelloCardApi>(urls, 'low');
        const rawCards: TrelloCard[] = [];
        for (const [index, result] of batchResults.entries()) {
          const id = group.cardIds[index]!;
          if (result.ok && result.data) {
            rawCards.push(toCard(result.data));
          } else if (result.status === 404) {
            await removeMirrorCard(id);
          }
        }
        cards = await this.applyBoardLabels(rawCards);
        batched = true;
      } catch {
        cards = [];
      }
    }
    if (!batched) {
      for (const id of group.cardIds) {
        try {
          cards.push(await this.getCard(id, true));
        } catch (error) {
          // Só remove do grupo quando o Trello confirma que o cartão não existe.
          // Falhas de rede, limite ou credenciais não podem quebrar o espelho.
          if (error instanceof TrelloError && error.code === 'not_found') {
            await removeMirrorCard(id);
          }
        }
      }
    }
    if (cards.length < 2) return 0;

    const activity = (card: TrelloCard) => {
      const value = card.lastActivity ? new Date(card.lastActivity).getTime() : 0;
      return Number.isFinite(value) ? value : 0;
    };
    const source = [...cards].sort((a, b) => activity(b) - activity(a))[0];
    if (!source) return 0;

    let updated = 0;
    for (const card of cards) {
      if (card.id === source.id) continue;
      if (card.name === source.name && card.desc === source.desc) continue;
      await this.client.put(`/cards/${card.id}`, {
        name: source.name,
        desc: source.desc,
      });
      updated += 1;
    }
    if (updated > 0) await invalidateAllCardCaches();
    return updated;
  }

  async syncMirrorsForCard(cardId: string): Promise<{ updated: number }> {
    const group = await getMirrorGroup(cardId);
    if (!group) return { updated: 0 };
    return { updated: await this.syncMirrorGroup(group) };
  }

  async syncMirrors(): Promise<{ updated: number }> {
    if (this.mirrorSync) return this.mirrorSync;
    this.mirrorSync = (async () => {
      const groups = await listMirrorGroups();
      let updated = 0;
      for (const group of groups) {
        try {
          updated += await this.syncMirrorGroup(group);
        } catch {
          // um grupo com problema não interrompe os demais
        }
      }
      return { updated };
    })().finally(() => {
      this.mirrorSync = null;
    });
    return this.mirrorSync;
  }

  async removeMirror(cardId: string): Promise<void> {
    await removeMirrorCard(cardId);
  }

  async deleteMirrorGroup(groupId: string): Promise<void> {
    await removeMirrorGroup(groupId);
  }

  async copyBoard(boardId: string, name: string): Promise<TrelloBoard> {
    const board = await this.client.post<TrelloBoard>('/boards', {
      name: name.trim(),
      idBoardSource: boardId,
      keepFromSource: 'cards',
      prefs_permissionLevel: 'private',
    });
    await cacheDelete('boards');
    return { id: board?.id ?? '', name: board?.name ?? name.trim() };
  }

  async getChecklists(cardId: string, fresh = false): Promise<TrelloChecklist[]> {
    const key = `checklists:${cardId}`;
    const load = async () => {
      const checklists = await this.client.get<TrelloChecklist[]>(`/cards/${cardId}/checklists`, {
        fields: 'id,name,idCard',
        checkItems: 'all',
        checkItem_fields: 'id,name,state,pos',
      });
      return (checklists ?? []).map((checklist) => ({
        ...checklist,
        checkItems: Array.isArray(checklist.checkItems) ? checklist.checkItems : [],
      }));
    };
    if (fresh) {
      const value = await load();
      await cacheSet(key, value);
      return value;
    }
    return cacheGetOrSet(key, 30_000, load);
  }

  async createChecklist(cardId: string, name: string): Promise<TrelloChecklist[]> {
    await this.client.post('/checklists', {
      idCard: cardId,
      name: name.trim() || 'Checklist',
      pos: 'bottom',
    });
    await Promise.all([invalidateCardBadges(cardId), cacheDelete(`checklists:${cardId}`)]);
    return this.getChecklists(cardId, true);
  }

  async addCheckItem(checklistId: string, name: string): Promise<TrelloChecklistItem> {
    const item = await this.client.post<TrelloChecklistItem>(`/checklists/${checklistId}/checkItems`, {
      name: name.trim(),
      pos: 'bottom',
    });
    await cacheDeleteByPrefixes(['card:', 'checklists:', 'all-linked', 'boardcards:']);
    return item;
  }

  /** Cria uma checklist já com os itens de um modelo (uma única invalidação). */
  async createChecklistWithItems(
    cardId: string,
    name: string,
    items: string[],
  ): Promise<TrelloChecklist[]> {
    const created = await this.client.post<TrelloChecklist>('/checklists', {
      idCard: cardId,
      name: name.trim() || 'Checklist',
      pos: 'bottom',
    });
    const checklistId = created?.id;
    if (checklistId) {
      try {
        for (const item of items) {
          const clean = item.trim();
          if (!clean) continue;
          await this.client.post(`/checklists/${checklistId}/checkItems`, {
            name: clean,
            pos: 'bottom',
          });
        }
      } catch (cause) {
        // Não deixa uma checklist vazia/parcial no cartão: a regra passaria a
        // considerá-la aplicada e os itens ficariam faltando para sempre.
        try {
          await this.client.delete(`/checklists/${checklistId}`);
        } catch {
          // melhor esforço: o erro original é o que importa para o usuário
        }
        await Promise.all([invalidateCardBadges(cardId), cacheDelete(`checklists:${cardId}`)]);
        throw cause;
      }
    }
    await Promise.all([invalidateCardBadges(cardId), cacheDelete(`checklists:${cardId}`)]);
    return this.getChecklists(cardId, true);
  }

  async getComments(cardId: string): Promise<TrelloComment[]> {
    type Action = {
      id: string;
      date: string;
      data?: { text?: string };
      memberCreator?: {
        id?: string;
        fullName?: string;
        username?: string;
        initials?: string;
        avatarUrl?: string | null;
      } | null;
    };
    const actions = await this.client.get<Action[]>(`/cards/${cardId}/actions`, {
      filter: 'commentCard',
      limit: 100,
      fields: 'id,date,data',
      memberCreator: 'true',
      memberCreator_fields: 'id,fullName,username,initials,avatarUrl',
    });
    return (actions ?? [])
      .filter((action) => typeof action.data?.text === 'string' && action.data.text.trim())
      .map((action) => ({
        id: action.id,
        date: action.date,
        text: action.data?.text ?? '',
        author: action.memberCreator
          ? {
              id: action.memberCreator.id,
              fullName: action.memberCreator.fullName || action.memberCreator.username || 'Membro',
              username: action.memberCreator.username,
              initials: action.memberCreator.initials,
              avatarUrl: action.memberCreator.avatarUrl ?? null,
            }
          : null,
      }))
      .reverse();
  }

  async addComment(cardId: string, text: string): Promise<TrelloComment> {
    const clean = text.trim();
    if (!clean) throw new TrelloError('validation', 'Escreva o comentário.');
    const action = await this.client.post<{
      id: string;
      date: string;
      data?: { text?: string };
      memberCreator?: {
        id?: string;
        fullName?: string;
        username?: string;
        initials?: string;
        avatarUrl?: string | null;
      } | null;
    }>(`/cards/${cardId}/actions/comments`, { text: clean });
    await invalidateCardBadges(cardId);
    return {
      id: action?.id ?? `comment_${Date.now().toString(36)}`,
      date: action?.date ?? new Date().toISOString(),
      text: action?.data?.text ?? clean,
      author: action?.memberCreator
        ? {
            id: action.memberCreator.id,
            fullName: action.memberCreator.fullName || action.memberCreator.username || 'Membro',
            username: action.memberCreator.username,
            initials: action.memberCreator.initials,
            avatarUrl: action.memberCreator.avatarUrl ?? null,
          }
        : null,
    };
  }

  async updateCheckItem(
    cardId: string,
    checkItemId: string,
    patch: { state?: 'complete' | 'incomplete'; name?: string; pos?: number; itemName?: string },
  ): Promise<void> {
    const body: Record<string, string | number> = {};
    if (patch.state) body.state = patch.state;
    if (typeof patch.name === 'string' && patch.name.trim()) body.name = patch.name.trim();
    if (typeof patch.pos === 'number' && Number.isFinite(patch.pos)) body.pos = patch.pos;
    if (Object.keys(body).length === 0) return;
    const updatedItem = await this.client.put<{ id?: string; name?: string } | undefined>(
      `/cards/${cardId}/checkItem/${checkItemId}`,
      body,
    );
    await Promise.all([invalidateCardBadges(cardId), cacheDelete(`checklists:${cardId}`)]);
    if (patch.state === 'complete') {
      try {
        const completedName = updatedItem?.name ?? patch.itemName ?? patch.name;
        await markRulesFired([checkItemRuleKey(cardId, checkItemId)]);
        let card = await this.getCard(cardId, true);
        const events: RuleEvent[] = [
          { kind: 'checklistItemCompleted', checkItemName: completedName },
        ];
        if (
          (card.checklistItems ?? 0) > 0 &&
          (card.checklistChecked ?? 0) >= (card.checklistItems ?? 0)
        ) {
          events.push({ kind: 'checklistCompleted' });
        }
        card = await this.applyRuleEvents(card, events);
        await mergeSyncSnapshot([card]);
        await patchCardInCaches(card);
      } catch {
        // falha na avaliação da regra não impede marcar o item como concluído
      }
    }
  }

  async deleteCheckItem(checklistId: string, checkItemId: string): Promise<void> {
    await this.client.delete(`/checklists/${checklistId}/checkItems/${checkItemId}`);
    await cacheDeleteByPrefixes(['card:', 'checklists:', 'all-linked', 'boardcards:']);
  }

  async deleteChecklist(checklistId: string): Promise<void> {
    await this.client.delete(`/checklists/${checklistId}`);
    await cacheDeleteByPrefixes(['card:', 'checklists:', 'all-linked', 'boardcards:']);
  }

  async testConnection(): Promise<ConnectionInfo> {
    const me = await this.client.get<{ id: string; username: string; fullName?: string }>('/members/me', {
      fields: 'id,username,fullName',
    });
    const boards = await this.getBoards();
    return {
      id: me.id,
      username: me.username,
      fullName: me.fullName ?? me.username,
      boardCount: boards.length,
    };
  }

  private async rememberRecentLinked(cards: TrelloCard[]): Promise<void> {
    const now = Date.now();
    const existing =
      (await cacheGet<RecentLinkedEntry[]>(RECENT_LINKED_KEY, Number.POSITIVE_INFINITY)) ?? [];
    const map = new Map<string, RecentLinkedEntry>();
    for (const entry of existing) {
      if (!entry?.card?.id || now - entry.at >= RECENT_LINKED_TTL_MS) continue;
      map.set(entry.card.id, entry);
    }
    let changed = false;
    for (const card of cards) {
      if (!card?.id) continue;
      if (card.links.length > 0 && !card.closed) {
        map.set(card.id, { card, at: now });
        changed = true;
      } else if (map.delete(card.id)) {
        changed = true;
      }
    }
    if (!changed && map.size === existing.length) return;
    const trimmed = Array.from(map.values())
      .sort((a, b) => b.at - a.at)
      .slice(0, RECENT_LINKED_MAX);
    await cacheSet(RECENT_LINKED_KEY, trimmed);
  }

  private async forgetRecentLinked(cardId: string): Promise<void> {
    const existing = await cacheGet<RecentLinkedEntry[]>(RECENT_LINKED_KEY, Number.POSITIVE_INFINITY);
    if (!existing || existing.length === 0) return;
    const next = existing.filter((entry) => entry?.card?.id !== cardId);
    if (next.length === existing.length) return;
    await cacheSet(RECENT_LINKED_KEY, next);
  }

  /**
   * A busca global do Trello pode levar alguns segundos para indexar cartões
   * recém-criados ou vinculados em quadros secundários. Aqui mesclamos os
   * cartões confirmados recentemente para que não sumam logo após a criação.
   */
  private async mergeRecentLinked(current: TrelloCard[]): Promise<TrelloCard[]> {
    const existing = await cacheGet<RecentLinkedEntry[]>(RECENT_LINKED_KEY, Number.POSITIVE_INFINITY);
    if (!existing || existing.length === 0) return current;

    const now = Date.now();
    const seen = new Set(current.map((card) => card.id));
    const freshEntries: RecentLinkedEntry[] = [];
    const keepImmediate: TrelloCard[] = [];
    const toVerify: TrelloCard[] = [];

    for (const entry of existing) {
      if (!entry?.card?.id || now - entry.at >= RECENT_LINKED_TTL_MS) continue;
      freshEntries.push(entry);
      if (seen.has(entry.card.id)) continue;
      if (now - entry.at < RECENT_LINKED_FRESH_MS) {
        keepImmediate.push(entry.card);
      } else {
        toVerify.push(entry.card);
      }
    }

    if (freshEntries.length !== existing.length) {
      await cacheSet(RECENT_LINKED_KEY, freshEntries);
    }

    const verified: TrelloCard[] = [];
    if (toVerify.length >= 2 && typeof this.client.batchGet === 'function') {
      try {
        const urls = toVerify.map(
          (card) => `/cards/${card.id}?fields=${CARD_FIELDS}&board=true&list=true`,
        );
        const batchResults = await this.client.batchGet<TrelloCardApi>(urls);
        const rawCards = batchResults
          .filter((item): item is { ok: true; status: number; data: TrelloCardApi } =>
            Boolean(item.ok && item.data),
          )
          .map((item) => toCard(item.data));
        const normalized = await this.applyBoardLabels(rawCards);
        for (const card of normalized) {
          if (card.links.length > 0 && !card.closed) verified.push(card);
        }
      } catch {
        for (const card of toVerify) verified.push(card);
      }
    } else if (toVerify.length > 0) {
      const checked = await Promise.all(
        toVerify.map(async (card) => {
          try {
            const freshCard = await this.getCard(card.id, true);
            return freshCard.links.length > 0 && !freshCard.closed ? freshCard : null;
          } catch (error) {
            if (error instanceof TrelloError && error.code === 'not_found') return null;
            return card;
          }
        }),
      );
      for (const card of checked) {
        if (card) verified.push(card);
      }
    }

    if (keepImmediate.length === 0 && verified.length === 0) return current;
    return mergeById(current, keepImmediate, verified);
  }

  /**
   * Guarda os cartões no cache de cada processo vinculado. Assim um cartão
   * criado ou vinculado em quadro secundário aparece na próxima abertura do
   * painel sem depender da indexação da busca do Trello.
   */
  private async rememberProcessCards(cards: TrelloCard[]): Promise<void> {
    const byProcess = new Map<string, TrelloCard[]>();
    for (const card of cards) {
      for (const link of card.links) {
        const process = sanitizeProcessForQuery(link);
        if (!process) continue;
        const list = byProcess.get(process) ?? [];
        list.push(card);
        byProcess.set(process, list);
      }
    }
    await Promise.all(
      Array.from(byProcess.entries()).map(async ([process, list]) => {
        const key = `process:${process}`;
        const existing =
          (await cacheGet<TrelloCard[]>(key, Number.POSITIVE_INFINITY)) ?? [];
        // Os cartões recebidos vêm primeiro para substituir a versão antiga do cache.
        await cacheSet(key, mergeById(list, existing));
      }),
    );
  }

  private async forgetCardFromProcess(cardId: string, processNumber: string): Promise<void> {
    const process = sanitizeProcessForQuery(processNumber);
    if (!process) return;
    const key = `process:${process}`;
    const existing = await cacheGet<TrelloCard[]>(key, Number.POSITIVE_INFINITY);
    if (!existing) return;
    await cacheSet(
      key,
      existing.filter((card) => card.id !== cardId),
    );
  }

  private async forgetCardFromAllProcesses(cardId: string, links: string[]): Promise<void> {
    await Promise.all(links.map((link) => this.forgetCardFromProcess(cardId, link)));
  }

  /**
   * Cartões já conhecidos deste processo que a leitura nova não trouxe (por
   * exemplo, porque a busca do Trello ainda não indexou um quadro secundário).
   * Reconferimos cada um pelo ID e mantemos os que continuam vinculados.
   */
  private async recoverProcessCards(
    process: string,
    known: TrelloCard[],
    current: TrelloCard[],
  ): Promise<TrelloCard[]> {
    const seen = new Set(current.map((card) => card.id));
    const missing = known.filter((card) => !seen.has(card.id));
    if (missing.length === 0) return current;

    let recovered: Array<TrelloCard | null> | null = null;
    if (missing.length >= 2 && typeof this.client.batchGet === 'function') {
      try {
        const urls = missing.map(
          (card) => `/cards/${card.id}?fields=${CARD_FIELDS}&board=true&list=true`,
        );
        const batchResults = await this.client.batchGet<TrelloCardApi>(urls);
        const rawCards = batchResults
          .filter((item): item is { ok: true; status: number; data: TrelloCardApi } =>
            Boolean(item.ok && item.data),
          )
          .map((item) => toCard(item.data));
        const normalized = await this.applyBoardLabels(rawCards);
        recovered = normalized.map((card) => (card.links.includes(process) ? card : null));
      } catch {
        recovered = null;
      }
    }

    if (recovered === null) {
      recovered = await Promise.all(
        missing.map(async (card) => {
          try {
            const freshCard = await this.getCard(card.id, true);
            return freshCard.links.includes(process) ? freshCard : null;
          } catch {
            return null;
          }
        }),
      );
    }

    return mergeById(
      current,
      recovered.filter((card): card is TrelloCard => Boolean(card)),
    );
  }
}
