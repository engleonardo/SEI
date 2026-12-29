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
} from '../domain/types';
import { normalizeProcessNumber, sanitizeProcessForQuery } from '../domain/process';
import { addLink, hasLink, parseLinks, removeLink, renderLinks, stripLinks } from '../link/marker';
import { findProcessNumbers, snippetFor, type LinkCandidate } from '../link/scan';
import { getRules } from '../storage/rules';
import {
  forgetCards,
  getSyncSnapshot,
  mergeSyncSnapshot,
  replaceSyncSnapshot,
  type CardSnapshot,
} from '../storage/sync';
import {
  applyRuleText,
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
  type RuleEvent,
  type RuleRunComment,
  type RuleRunComplete,
  type RuleRunDate,
  type RuleRunLabel,
  type RuleRunMove,
  type RuleRunText,
} from '../domain/rules';
import { dropLastRuleRun, getLastRuleRun, pushRuleRun } from '../storage/rule-runs';
import { recordRuleApplications } from '../storage/rule-stats';
import { pushRuleLog, type RuleLogEntry } from '../storage/rule-log';
import { getSettings } from '../storage/settings';
import { getProcessCatalog } from '../storage/processes';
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
  cacheUpdate,
} from './cache';
import { TrelloClient, TrelloError, type TrelloCredentials } from './client';
import { toCard, toCards } from './normalize';

const CARD_FIELDS =
  'id,name,desc,shortUrl,start,due,dueComplete,idBoard,idList,idChecklists,labels,dateLastActivity,badges';
const BOARD_FIELDS = 'id,name,dateLastActivity';
const LIST_FIELDS = 'id,name,pos';
const LABEL_FIELDS = 'id,name,color';
const ATTACHMENT_FIELDS = 'id,name,url,bytes,date,mimeType,isUpload';
const MAX_CARDS = 1000;
const FULL_SYNC_MAX_AGE_MS = 5 * 60_000;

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
          const cards = await load();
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
    await this.patchCardInCaches(created);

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

    let event: RuleEvent | null = null;
    if (patch.idList && patch.idList !== current.idList) {
      event = { kind: 'moved', fromListId: current.idList, toListId: patch.idList };
    } else if (patch.dueComplete === true && !current.dueComplete) {
      event = { kind: 'completed' };
    }

    if (event) updated = await this.runRules(updated, event);
    await mergeSyncSnapshot([updated]);
    await this.rememberProcessCards([updated]);
    await this.patchCardInCaches(updated, current.idBoard);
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
    }

    if (events.length === 0) return card;
    return this.applyRuleEvents(card, events);
  }

  private async applyRuleEvents(card: TrelloCard, events: RuleEvent[]): Promise<TrelloCard> {
    let current = card;
    const applied = new Set<string>();
    const counts = new Map<string, number>();
    const log: RuleLogEntry[] = [];
    for (const event of events) {
      const state = await this.executeRules(current, event, applied, 0, false, undefined, counts, log);
      current = state.card;
    }
    await recordRuleApplications(counts, 'auto');
    await pushRuleLog(log);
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
    const comments: RuleRunComment[] = [];
    const { card: result } = await this.executeRules(
      card,
      event,
      new Set<string>(),
      0,
      false,
      undefined,
      counts,
      log,
      comments,
    );
    await recordRuleApplications(counts, 'auto');
    await pushRuleLog(log);
    return result;
  }

  private async executeRules(
    card: TrelloCard,
    event: RuleEvent,
    applied: Set<string>,
    depth: number,
    force: boolean,
    only?: string,
    counts?: Map<string, number>,
    log?: RuleLogEntry[],
    comments?: RuleRunComment[],
  ): Promise<{ card: TrelloCard; touched: boolean }> {
    if (depth >= 5) return { card, touched: false };

    const rules = await getRules();
    let current = card;
    let touched = false;

    for (const rule of rules) {
      if (applied.has(rule.id)) continue;
      if (!rule.boardId || card.idBoard !== rule.boardId) continue;
      if (rule.requiresSeiLink !== false && card.links.length === 0) continue;
      if (only && rule.id !== only) continue;
      if (!force && !ruleMatches(rule, event, current)) continue;
      if (force && rule.actions.length === 0) continue;

      applied.add(rule.id);
      const appliedRule = await this.executeRule(current, rule);
      if (!appliedRule.touched) continue;

      touched = true;
      current = appliedRule.card;
      if (counts) counts.set(rule.id, (counts.get(rule.id) ?? 0) + 1);
      if (log) {
        log.push({
          at: Date.now(),
          ruleId: rule.id,
          ruleName: rule.name,
          cardId: current.id,
          cardName: current.name,
          source: force ? 'manual' : 'auto',
          actions: appliedRule.actions,
        });
      }
      if (comments) {
        for (const comment of appliedRule.comments) {
          comments.push({
            cardId: current.id,
            cardName: current.name,
            actionId: comment.actionId,
            text: comment.text,
          });
        }
      }

      if (appliedRule.moved) {
        const chained = await this.executeRules(
          current,
          { kind: 'moved', fromListId: appliedRule.fromListId, toListId: current.idList },
          applied,
          depth + 1,
          false,
          undefined,
          counts,
          log,
          comments,
        );
        current = chained.card;
      }
    }

    return { card: current, touched };
  }

  private async executeRule(
    card: TrelloCard,
    rule: Rule,
  ): Promise<{
    card: TrelloCard;
    touched: boolean;
    moved: boolean;
    fromListId: string;
    actions: string[];
    comments: Array<{ text: string; actionId?: string }>;
  }> {
    const fromListId = card.idList;
    const moveCandidate = rule.actions.find((action) => action.type === 'moveToList' && action.listId);
    const targetListId = moveCandidate?.listId;
    let boardLists: Array<{ id: string; name: string }> | null = null;
    if (targetListId) {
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
    const markComplete = rule.actions.some((action) => action.type === 'markComplete');
    const reopen = rule.actions.some((action) => action.type === 'reopenCard');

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

    const shouldMoveList = Boolean(targetListId && targetListId !== card.idList);
    const finalListId = shouldMoveList && targetListId ? targetListId : card.idList;
    const finalListName =
      boardLists?.find((list) => list.id === finalListId)?.name ?? card.list?.name ?? '';

    const body: Record<string, string | boolean> = {};
    if (shouldMoveList || moveToTop || moveToBottom) {
      body.pos = moveToTop ? 'top' : 'bottom';
      if (shouldMoveList && targetListId) body.idList = targetListId;
    }

    const now = new Date();
    const textContext = {
      processNumber: card.links[0],
      cardName: card.name,
      boardName: card.board?.name ?? '',
      listName: finalListName,
      ruleName: rule.name,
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
      if (ruleDateMatches(value, action.days, safeBase)) return null;
      return ruleDate(action.days ?? 0, safeBase);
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
          `Definir início (${ruleDateLabel(startAction?.days ?? 0)}${
            startAction?.fromCurrent ? ', a partir da data atual' : ''
          })`,
        );
      }
      if (dueTarget) {
        body.due = dueTarget;
        touched = true;
        actions.push(
          `Definir término (${ruleDateLabel(dueAction?.days ?? 0)}${
            dueAction?.fromCurrent ? ', a partir da data atual' : ''
          })`,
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
      if (shouldMoveList) {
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

    if (!touched) {
      return {
        card,
        touched: false,
        moved: false,
        fromListId,
        actions: [],
        comments: [],
      };
    }

    const updated = await this.getCard(card.id, true);
    return {
      card: updated,
      touched: true,
      moved: updated.idList !== fromListId,
      fromListId,
      actions,
      comments: createdComments,
    };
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
    const catalog = await getProcessCatalog();
    // Só entram cartões do quadro da regra e que ainda mudariam algo.
    const scoped = cards.filter(
      (card) => card.idBoard === rule.boardId && (allowsUnlinked || card.links.length > 0),
    );
    const matching = scoped.filter(
      (card) =>
        ruleAppliesNow(rule, card, {
          seiUnread: card.links.some((link) => Boolean(catalog[link]?.unread)),
        }) && ruleWouldChange(rule, card),
    );
    if (dryRun) {
      return { applied: matching.length, total: scoped.length };
    }

    let applied = 0;
    let failed = 0;
    const touched: TrelloCard[] = [];
    const moves: RuleRunMove[] = [];
    const labels: RuleRunLabel[] = [];
    const dates: RuleRunDate[] = [];
    const comments: RuleRunComment[] = [];
    const completes: RuleRunComplete[] = [];
    const descriptions: RuleRunText[] = [];
    const names: RuleRunText[] = [];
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
          counts,
          log,
          comments,
        );
        if (!result.touched) continue;

        applied += 1;
        touched.push(result.card);
        this.collectRuleRunDiff(
          card,
          result.card,
          moves,
          labels,
          dates,
          completes,
          descriptions,
          names,
        );
      } catch {
        // Uma falha isolada não interrompe a aplicação nas demais cartões.
        failed += 1;
      }
    }

    if (touched.length > 0) {
      await Promise.all(
        touched.map((card) => this.patchCardInCaches(card, undefined, { invalidateSearch: false })),
      );
      await this.rememberProcessCards(touched);
      await cacheDeleteByPrefix('search:');
      await mergeSyncSnapshot(touched);
    }
    await recordRuleApplications(counts, 'manual');
    await pushRuleLog(log);

    if (
      moves.length > 0 ||
      labels.length > 0 ||
      dates.length > 0 ||
      comments.length > 0 ||
      completes.length > 0 ||
      descriptions.length > 0 ||
      names.length > 0
    ) {
      await pushRuleRun({
        id: `run_${Date.now().toString(36)}`,
        at: Date.now(),
        ruleId: rule.id,
        ruleName: rule.name,
        moves,
        labels,
        dates,
        comments,
        completes,
        descriptions,
        names,
      });
    }

    return { applied, total: scoped.length, failed };
  }

  /**
   * Dispara as regras de "processo SEI atualizado" quando a lista do SEI
   * detecta novidade. Vale para todos os cartões vinculados ao processo,
   * desde que estejam no quadro da regra.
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
    // A busca do Trello pode não indexar um cartão recém-atualizado. Lê também
    // os quadros das regras de novidade para não perder a regra por isso.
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
        // Um quadro removido/indisponível não pode impedir as novidades dos
        // demais. Ele fica marcado para não consumirmos processos sem prova.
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

    let applied = 0;
    const failed = new Set<string>();
    const touched: TrelloCard[] = [];
    const counts = new Map<string, number>();
    const log: RuleLogEntry[] = [];

    for (const card of relevant) {
      try {
        const result = await this.executeRules(
          card,
          { kind: 'seiUpdated' },
          new Set<string>(),
          0,
          false,
          undefined,
          counts,
          log,
        );
        if (result.touched) {
          applied += 1;
          touched.push(result.card);
        }
      } catch {
        // Mantém o processo pendente para a próxima leitura tentar de novo.
        for (const link of card.links) {
          if (processes.has(link)) failed.add(link);
        }
      }
    }

    if (boardsFailed) {
      // Processos que não apareceram em nenhum cartão podem estar justamente
      // no quadro que falhou: mantém pendentes em vez de consumir a novidade.
      const covered = new Set(relevant.flatMap((card) => card.links));
      for (const number of processes) {
        if (!covered.has(number)) failed.add(number);
      }
    }

    if (touched.length > 0) {
      await Promise.all(
        touched.map((card) => this.patchCardInCaches(card, undefined, { invalidateSearch: false })),
      );
      await this.rememberProcessCards(touched);
      await cacheDeleteByPrefix('search:');
      await mergeSyncSnapshot(touched);
    }
    await recordRuleApplications(counts, 'auto');
    await pushRuleLog(log);
    return { applied, failedProcesses: Array.from(failed) };
  }

  private collectRuleRunDiff(
    before: TrelloCard,
    after: TrelloCard,
    moves: RuleRunMove[],
    labels: RuleRunLabel[],
    dates: RuleRunDate[],
    completes: RuleRunComplete[],
    descriptions: RuleRunText[],
    names: RuleRunText[],
  ): void {
    if (after.idList !== before.idList) {
      moves.push({
        cardId: after.id,
        cardName: before.name,
        fromListId: before.idList,
        toListId: after.idList,
      });
    }

    const beforeLabels = new Set(before.labels.map((label) => label.id));
    const afterLabels = new Set(after.labels.map((label) => label.id));
    for (const label of afterLabels) {
      if (!beforeLabels.has(label)) {
        labels.push({ cardId: after.id, cardName: before.name, labelId: label, added: true });
      }
    }
    for (const label of beforeLabels) {
      if (!afterLabels.has(label)) {
        labels.push({ cardId: after.id, cardName: before.name, labelId: label, added: false });
      }
    }

    if ((before.start ?? null) !== (after.start ?? null) || (before.due ?? null) !== (after.due ?? null)) {
      dates.push({
        cardId: after.id,
        cardName: before.name,
        previousStart: before.start,
        previousDue: before.due,
        start: after.start,
        due: after.due,
      });
    }

    if (before.dueComplete !== after.dueComplete) {
      completes.push({
        cardId: after.id,
        cardName: before.name,
        previous: before.dueComplete,
        value: after.dueComplete,
      });
    }

    if ((before.description ?? '') !== (after.description ?? '')) {
      descriptions.push({
        cardId: after.id,
        cardName: before.name,
        previous: before.description ?? '',
        next: after.description ?? '',
      });
    }

    if (before.name !== after.name) {
      names.push({
        cardId: after.id,
        cardName: before.name,
        previous: before.name,
        next: after.name,
      });
    }
  }

  /**
   * Desfaz a última aplicação manual ("Aplicar agora"): devolve cada cartão à
   * lista de origem, reverte etiquetas, datas, conclusão e remove os
   * comentários criados. Cartões alterados depois da aplicação são preservados.
   */
  async undoLastRuleRun(): Promise<{ reverted: number; total: number; cards: number }> {
    const run = await getLastRuleRun();
    if (!run) {
      throw new TrelloError('validation', 'Nenhuma aplicação em massa para desfazer.');
    }

    const touched: TrelloCard[] = [];
    let reverted = 0;

    for (const move of run.moves) {
      try {
        const card = await this.getCard(move.cardId, true);
        if (card.idList !== move.toListId) continue;
        await this.client.put(`/cards/${card.id}`, { idList: move.fromListId });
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
      await this.invalidateCardCaches();
      if (touched.length > 0) await this.rememberProcessCards(touched);
    }
    if (touched.length > 0) await mergeSyncSnapshot(touched);
    await dropLastRuleRun();

    return {
      reverted,
      total: ruleRunChangeCount(run),
      cards: ruleRunCardCount(run),
    };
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
    await this.removeCardFromCaches(cardId, boardId);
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
        const card = await this.getCard(cardId, true);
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
          this.patchCardInCaches(card, undefined, { invalidateSearch: false }),
        ),
      );
      await cacheDeleteByPrefix('search:');
    }
    await mergeSyncSnapshot(linkedCards);
    await this.rememberProcessCards(linkedCards);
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
        const card = await this.getCard(cardId, true);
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
          this.patchCardInCaches(card, undefined, { invalidateSearch: false }),
        ),
      );
      await cacheDeleteByPrefix('search:');
    }
    await mergeSyncSnapshot(linkedCards);
    await this.rememberProcessCards(linkedCards);
    return results;
  }

  async unlinkCard(cardId: string, processNumber: string): Promise<TrelloCard> {
    const current = await this.getCard(cardId, true);
    if (!hasLink(current.desc, processNumber)) return current;
    await this.client.put(`/cards/${cardId}`, {
      desc: removeLink(current.desc, processNumber),
    });
    const updated = await this.getCard(cardId, true);
    await mergeSyncSnapshot([updated]);
    await this.forgetCardFromProcess(cardId, processNumber);
    await this.rememberProcessCards([updated]);
    await this.patchCardInCaches(updated);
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
    const card = await this.getCard(cardId, true);
    await mergeSyncSnapshot([card]);
    await this.patchCardInCaches(card);
    return card;
  }

  async removeLabelFromCard(cardId: string, labelId: string): Promise<TrelloCard> {
    await this.client.delete(`/cards/${cardId}/idLabels/${labelId}`);
    const card = await this.getCard(cardId, true);
    await mergeSyncSnapshot([card]);
    await this.patchCardInCaches(card);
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
    await this.invalidateCardBadges(cardId);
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
    await this.invalidateCardBadges(cardId);
    return attachment;
  }

  async deleteAttachment(cardId: string, attachmentId: string): Promise<void> {
    await this.client.delete(`/cards/${cardId}/attachments/${attachmentId}`);
    await this.invalidateCardBadges(cardId);
  }

  async copyCard(cardId: string, listId: string): Promise<TrelloCard> {
    const raw = await this.client.post<TrelloCardApi>('/cards', {
      idCardSource: cardId,
      idList: listId,
      keepFromSource: 'all',
    });
    await cacheDeleteByPrefixes([
      raw?.idBoard ? `boardcards:${raw.idBoard}` : 'boardcards:',
      raw?.idBoard ? `boardmeta:${raw.idBoard}` : 'boardmeta:',
      'all-linked',
      'search:',
    ]);
    return toCard(raw);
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
    if (updated > 0) await this.invalidateCardCaches();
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
    await Promise.all([this.invalidateCardBadges(cardId), cacheDelete(`checklists:${cardId}`)]);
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
        await Promise.all([this.invalidateCardBadges(cardId), cacheDelete(`checklists:${cardId}`)]);
        throw cause;
      }
    }
    await Promise.all([this.invalidateCardBadges(cardId), cacheDelete(`checklists:${cardId}`)]);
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
    await this.invalidateCardBadges(cardId);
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
    patch: { state?: 'complete' | 'incomplete'; name?: string; pos?: number },
  ): Promise<void> {
    const body: Record<string, string | number> = {};
    if (patch.state) body.state = patch.state;
    if (typeof patch.name === 'string' && patch.name.trim()) body.name = patch.name.trim();
    if (typeof patch.pos === 'number' && Number.isFinite(patch.pos)) body.pos = patch.pos;
    if (Object.keys(body).length === 0) return;
    await this.client.put(`/cards/${cardId}/checkItem/${checkItemId}`, body);
    await Promise.all([this.invalidateCardBadges(cardId), cacheDelete(`checklists:${cardId}`)]);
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

  private async patchCardInCaches(
    card: TrelloCard,
    previousBoardId?: string,
    options?: { invalidateSearch?: boolean },
  ): Promise<void> {
    const tasks: Promise<unknown>[] = [
      cacheSet(`card:${card.id}`, card),
      cacheUpdate<TrelloCard[]>(`boardcards:${card.idBoard}`, (cards) => {
        const index = cards.findIndex((item) => item.id === card.id);
        if (index === -1) return [...cards, card];
        const next = [...cards];
        next[index] = card;
        return next;
      }),
      cacheUpdate<TrelloCard[]>('all-linked', (cards) => {
        const index = cards.findIndex((item) => item.id === card.id);
        if (card.links.length === 0) {
          return index === -1 ? cards : cards.filter((item) => item.id !== card.id);
        }
        if (index === -1) return [...cards, card];
        const next = [...cards];
        next[index] = card;
        return next;
      }),
    ];
    if (previousBoardId && previousBoardId !== card.idBoard) {
      tasks.push(
        cacheUpdate<TrelloCard[]>(`boardcards:${previousBoardId}`, (cards) => {
          const next = cards.filter((item) => item.id !== card.id);
          return next.length === cards.length ? cards : next;
        }),
      );
    }
    if (options?.invalidateSearch !== false) {
      tasks.push(cacheDeleteByPrefix('search:'));
    }
    await Promise.all(tasks);
  }

  private async removeCardFromCaches(cardId: string, boardId?: string): Promise<void> {
    const tasks: Promise<unknown>[] = [
      cacheDelete(`card:${cardId}`),
      cacheDelete(`checklists:${cardId}`),
      cacheUpdate<TrelloCard[]>('all-linked', (cards) => {
        const next = cards.filter((item) => item.id !== cardId);
        return next.length === cards.length ? cards : next;
      }),
    ];
    if (boardId) {
      tasks.push(
        cacheDelete(`boardmeta:${boardId}`),
        cacheUpdate<TrelloCard[]>(`boardcards:${boardId}`, (cards) => {
          const next = cards.filter((item) => item.id !== cardId);
          return next.length === cards.length ? cards : next;
        }),
        cacheDeleteByPrefix('search:'),
      );
    } else {
      tasks.push(cacheDeleteByPrefixes(['boardcards:', 'boardmeta:', 'search:']));
    }
    await Promise.all(tasks);
  }

  private async invalidateCardBadges(cardId: string): Promise<void> {
    const cached = await cacheGet<TrelloCard>(`card:${cardId}`, Number.POSITIVE_INFINITY);
    await Promise.all([
      cacheDelete(`card:${cardId}`),
      cacheDeleteByPrefixes([
        'all-linked',
        cached?.idBoard ? `boardcards:${cached.idBoard}` : 'boardcards:',
      ]),
    ]);
  }

  private async invalidateCardCaches(): Promise<void> {
    await cacheDeleteByPrefixes([
      'card:',
      'all-linked',
      'boardcards:',
      'boardmeta:',
      'search:',
      'checklists:',
    ]);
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
