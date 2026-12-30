import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toCard } from './normalize';
import type { TrelloCardApi } from '../domain/types';
import type { TrelloClient } from './client';
import { cacheDelete, cacheDeleteByPrefix, cacheDeleteByPrefixes, cacheGet, cacheSet } from './cache';
import { TrelloRepository } from './repository';

const mocks = vi.hoisted(() => ({
  settings: {
    appKey: 'key',
    appToken: 'token',
    defaultBoardId: 'board-1',
    defaultBoardName: 'Quadro',
    defaultListId: 'list-1',
    defaultListName: 'Lista',
    activatedOrigins: [],
    allSites: false,
    autoSeiHosts: false,
    theme: 'auto' as const,
    compact: true,
    autoRefreshMinutes: 0,
  },
  rules: [] as Array<Record<string, unknown>>,
}));

vi.mock('../storage/settings', () => ({
  getSettings: async () => mocks.settings,
}));

vi.mock('../storage/rules', () => ({
  getRules: async () => mocks.rules,
}));

const runState = vi.hoisted(() => ({ runs: [] as Array<Record<string, unknown>> }));

vi.mock('../storage/rule-runs', () => ({
  getLastRuleRun: async () => runState.runs[0] ?? null,
  getRuleRuns: async () => [...runState.runs],
  pushRuleRun: async (run: Record<string, unknown>) => {
    runState.runs.unshift(run);
  },
  dropRuleRun: async (runId?: string) => {
    if (runId) {
      runState.runs = runState.runs.filter((run) => run.id !== runId);
    } else {
      runState.runs.shift();
    }
  },
  dropLastRuleRun: async () => {
    runState.runs.shift();
  },
  clearRuleRuns: async () => {
    runState.runs = [];
  },
}));

const firedState = vi.hoisted(() => ({ keys: new Set<string>() }));

vi.mock('../storage/rule-idempotency', async () => {
  const actual = await vi.importActual<typeof import('../storage/rule-idempotency')>(
    '../storage/rule-idempotency',
  );
  return {
    ...actual,
    getFiredRuleKeys: async () => new Set(firedState.keys),
    markRulesFired: async (keys: string[]) => {
      for (const key of keys) firedState.keys.add(key);
    },
    clearRuleIdempotency: async () => {
      firedState.keys.clear();
    },
  };
});

const statsState = vi.hoisted(() => ({
  stats: {} as Record<string, { applied: number; lastAt: number; lastSource: 'auto' | 'manual' }>,
}));

vi.mock('../storage/rule-stats', () => ({
  recordRuleApplications: async (counts: Map<string, number>, source: 'auto' | 'manual') => {
    for (const [id, count] of counts) {
      const previous = statsState.stats[id]?.applied ?? 0;
      statsState.stats[id] = {
        applied: previous + count,
        lastAt: Date.now(),
        lastSource: source,
      };
    }
  },
  getRuleStats: async () => ({ ...statsState.stats }),
  clearRuleStats: async () => {
    statsState.stats = {};
  },
}));

const catalogState = vi.hoisted(() => ({
  catalog: {} as Record<
    string,
    {
      unread: boolean;
      unreadSince?: number;
      processType?: string;
      specification?: string;
      markers?: string[];
      assignee?: string;
    }
  >,
}));

vi.mock('../storage/processes', () => ({
  getProcessCatalog: async () => ({ ...catalogState.catalog }),
}));

const logState = vi.hoisted(() => ({ entries: [] as Array<Record<string, unknown>> }));

vi.mock('../storage/rule-log', () => ({
  pushRuleLog: async (entries: Array<Record<string, unknown>>) => {
    logState.entries.unshift(...entries);
  },
  getRuleLog: async () => [...logState.entries],
  clearRuleLog: async () => {
    logState.entries = [];
  },
}));

const syncState = vi.hoisted(() => ({
  snapshot: {} as Record<string, unknown>,
}));

interface SnapshotCard {
  id: string;
  idBoard: string;
  idList: string;
  dueComplete: boolean;
  name: string;
  description: string;
  due: string | null;
  labels: Array<{ id: string }>;
  idMembers?: string[];
  checklistItems?: number;
  checklistChecked?: number;
  attachmentCount?: number;
  links?: string[];
}

function snapshotEntry(card: SnapshotCard, previousListId?: string) {
  return {
    idBoard: card.idBoard,
    idList: card.idList,
    ...(previousListId ? { previousListId } : {}),
    dueComplete: card.dueComplete,
    name: card.name,
    description: card.description,
    due: card.due,
    labelIds: card.labels.map((label) => label.id).sort(),
    idMembers: [...(card.idMembers ?? [])].sort(),
    ...(card.checklistItems !== undefined ? { checklistItems: card.checklistItems } : {}),
    ...(card.checklistChecked !== undefined ? { checklistChecked: card.checklistChecked } : {}),
    ...(card.attachmentCount !== undefined ? { attachmentCount: card.attachmentCount } : {}),
    ...(card.links !== undefined ? { links: [...card.links].sort() } : {}),
  };
}

function storeSnapshot(cards: SnapshotCard[], replace = false) {
  const prev = syncState.snapshot as Record<string, { idList?: string; previousListId?: string }>;
  if (replace) syncState.snapshot = {};
  for (const card of cards) {
    const existing = prev[card.id];
    const previousListId =
      existing?.idList && existing.idList !== card.idList
        ? existing.idList
        : existing?.previousListId;
    syncState.snapshot[card.id] = snapshotEntry(card, previousListId);
  }
}

vi.mock('../storage/sync', () => ({
  getSyncSnapshot: async () => ({ ...syncState.snapshot }),
  snapshotOf: snapshotEntry,
  getPreviousListId: async (cardId: string) =>
    (syncState.snapshot[cardId] as { previousListId?: string } | undefined)?.previousListId,
  mergeSyncSnapshot: async (cards: SnapshotCard[]) => storeSnapshot(cards),
  replaceSyncSnapshot: async (cards: SnapshotCard[]) => storeSnapshot(cards, true),
  forgetCards: async (ids: string[]) => {
    for (const id of ids) delete syncState.snapshot[id];
  },
  clearSyncSnapshot: async () => {
    syncState.snapshot = {};
  },
}));

vi.mock('./cache', () => ({
  CACHE_TTL: {
    boards: 1,
    boardLists: 1,
    boardCards: 1,
    boardLabels: 1,
    processCards: 1,
    allLinkedCards: 1,
  },
  cacheGetOrSet: (_key: string, _ttl: number, factory: () => Promise<unknown>) => factory(),
  cacheGet: vi.fn(async () => null),
  cacheSet: vi.fn(async () => undefined),
  cacheUpdate: vi.fn(async () => false),
  cacheDelete: vi.fn(async () => undefined),
  cacheDeleteByPrefix: vi.fn(async () => undefined),
  cacheDeleteByPrefixes: vi.fn(async () => undefined),
}));

const PROCESS = '11111.111111/2024-11';
const OTHER = '22222.222222/2025-12';
const WARN = 'Não altere as informações abaixo.';

function rawCard(overrides: Partial<TrelloCardApi> = {}): TrelloCardApi {
  return {
    id: 'card-1',
    name: 'Cartão',
    desc: '',
    shortUrl: 'https://trello.com/c/1',
    due: null,
    dueComplete: false,
    idBoard: 'board-1',
    idList: 'list-1',
    idChecklists: [],
    labels: [],
    board: { id: 'board-1', name: 'Quadro' },
    list: { id: 'list-1', name: 'Lista' },
    ...overrides,
  };
}

function fakeClient() {
  return {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  } as unknown as TrelloClient;
}

function repository(client: TrelloClient) {
  return new TrelloRepository(async () => ({ key: 'key', token: 'token' }), client);
}

beforeEach(() => {
  mocks.rules = [];
  syncState.snapshot = {};
  runState.runs = [];
  firedState.keys.clear();
  statsState.stats = {};
  catalogState.catalog = {};
  logState.entries = [];
  mocks.settings = {
    ...mocks.settings,
    defaultBoardId: 'board-1',
    defaultBoardName: 'Quadro',
    defaultListId: 'list-1',
    defaultListName: 'Lista',
  };
});

describe('TrelloRepository', () => {
  it('cria cartão com marcador do processo na lista padrão', async () => {
    const client = fakeClient();
    vi.mocked(client.post).mockResolvedValue(rawCard({ id: 'card-new', desc: `SEI ${PROCESS}` }));
    vi.mocked(client.get).mockResolvedValue(rawCard({ id: 'card-new', desc: `SEI ${PROCESS}` }));

    const repo = repository(client);
    const card = await repo.createCard({
      name: 'Novo',
      description: 'Descrição',
      processNumber: PROCESS,
    });

    expect(client.post).toHaveBeenCalledWith(
      '/cards',
      expect.objectContaining({
        name: 'Novo',
        idList: 'list-1',
        desc: `Descrição\n\n---\n${WARN}\nSEI ${PROCESS}`,
      }),
    );
    expect(card.links).toEqual([PROCESS]);
  });

  it('atualiza descrição preservando vínculos existentes', async () => {
    const client = fakeClient();
    vi.mocked(client.get)
      .mockResolvedValueOnce(rawCard({ desc: `SEI ${PROCESS}\nSEI ${OTHER}\nAntiga` }))
      .mockResolvedValueOnce(rawCard({ desc: `Nova\nSEI ${PROCESS}\nSEI ${OTHER}` }));
    vi.mocked(client.put).mockResolvedValue({});

    const repo = repository(client);
    const updated = await repo.updateCard('card-1', { description: 'Nova' });

    expect(client.put).toHaveBeenCalledWith('/cards/card-1', {
      desc: `Nova\n\n---\n${WARN}\nSEI ${PROCESS}\nSEI ${OTHER}`,
    });
    expect(updated.description).toBe('Nova');
  });

  it('não deixa nome vazio', async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValue(rawCard());
    const repo = repository(client);
    await expect(repo.updateCard('card-1', { name: '   ' })).rejects.toMatchObject({
      code: 'validation',
    });
  });

  it('vincula cartão sem vínculo e ignora duplicado', async () => {
    const client = fakeClient();
    vi.mocked(client.get)
      .mockResolvedValueOnce(rawCard({ desc: 'Descrição' }))
      .mockResolvedValueOnce(rawCard({ desc: `Descrição\nSEI ${PROCESS}` }))
      .mockResolvedValueOnce(rawCard({ desc: `Descrição\nSEI ${PROCESS}` }));
    vi.mocked(client.put).mockResolvedValue({});

    const repo = repository(client);
    const results = await repo.linkCards(['card-1', 'card-1'], PROCESS);

    expect(results).toHaveLength(1);
    expect(results[0]?.status).toBe('linked');
    expect(client.put).toHaveBeenCalledWith('/cards/card-1', {
      desc: `Descrição\n\n---\n${WARN}\nSEI ${PROCESS}`,
    });
  });

  it('não regrava vínculo já existente', async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValue(rawCard({ desc: `SEI ${PROCESS}\nDescrição` }));
    const repo = repository(client);
    const results = await repo.linkCards(['card-1'], PROCESS);
    expect(results[0]?.status).toBe('already');
    expect(client.put).not.toHaveBeenCalled();
  });

  it('vincula um cartão a vários processos em uma única gravação', async () => {
    const client = fakeClient();
    const third = '33333.333333/2026-01';
    vi.mocked(client.get)
      .mockResolvedValueOnce(rawCard({ desc: 'Descrição' }))
      .mockResolvedValueOnce(rawCard({ desc: `Descrição\nSEI ${PROCESS}\nSEI ${OTHER}\nSEI ${third}` }));
    vi.mocked(client.put).mockResolvedValue({});

    const repo = repository(client);
    const results = await repo.linkCardsToProcesses(['card-1'], [PROCESS, OTHER, third, PROCESS]);

    expect(results[0]?.status).toBe('linked');
    expect(client.put).toHaveBeenCalledTimes(1);
    expect(client.put).toHaveBeenCalledWith('/cards/card-1', {
      desc: `Descrição\n\n---\n${WARN}\nSEI ${PROCESS}\nSEI ${OTHER}\nSEI ${third}`,
    });
  });

  it('desvincula apenas o processo atual', async () => {
    const client = fakeClient();
    vi.mocked(client.get)
      .mockResolvedValueOnce(rawCard({ desc: `Descrição\n\nSEI ${PROCESS}\nSEI ${OTHER}` }))
      .mockResolvedValueOnce(rawCard({ desc: `Descrição\n\nSEI ${OTHER}` }));
    vi.mocked(client.put).mockResolvedValue({});

    const repo = repository(client);
    const updated = await repo.unlinkCard('card-1', PROCESS);

    expect(client.put).toHaveBeenCalledWith('/cards/card-1', {
      desc: `Descrição\n\n---\n${WARN}\nSEI ${OTHER}`,
    });
    expect(updated.links).toEqual([OTHER]);
  });

  it('exige lista padrão para criar cartão', async () => {
    mocks.settings = { ...mocks.settings, defaultListId: '' };
    const client = fakeClient();
    const repo = repository(client);
    await expect(repo.createCard({ name: 'Sem destino' })).rejects.toMatchObject({
      code: 'not_configured',
    });
  });

  it('aplica regra de conclusão apenas em cartão vinculado', async () => {
    mocks.rules = [
      {
        id: 'rule-1',
        name: 'Concluído vai para concluídos',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'completed' },
        actions: [
          { type: 'addLabel', labelId: 'label-done' },
          { type: 'moveToList', listId: 'list-done' },
        ],
      },
    ];
    const client = fakeClient();
    let cardFetches = 0;
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/boards/board-1/lists') {
        return [
          { id: 'list-1', name: 'Lista' },
          { id: 'list-done', name: 'Concluídos' },
        ];
      }
      if (path.startsWith('/boards/')) return [];
      cardFetches += 1;
      if (cardFetches >= 3) {
        return rawCard({
          desc: `SEI ${PROCESS}`,
          idList: 'list-done',
          list: { id: 'list-done', name: 'Concluídos' },
          labels: [{ id: 'label-done', name: 'Concluído', color: 'green' }],
        });
      }
      return rawCard({ desc: `SEI ${PROCESS}` });
    });
    vi.mocked(client.put).mockResolvedValue({});
    vi.mocked(client.post).mockResolvedValue({});

    const repo = repository(client);
    const updated = await repo.updateCard('card-1', { dueComplete: true });

    expect(client.post).toHaveBeenCalledWith('/cards/card-1/idLabels', {
      value: 'label-done',
    });
    expect(client.put).toHaveBeenCalledWith('/cards/card-1', {
      pos: 'bottom',
      idList: 'list-done',
    });
    expect(updated.list?.id).toBe('list-done');
    expect(statsState.stats['rule-1']).toMatchObject({ applied: 1, lastSource: 'auto' });
  });

  it('move para a lista e para o topo quando as duas ações estão na regra', async () => {
    mocks.rules = [
      {
        id: 'rule-top-list',
        name: 'Concluído vai para concluídos no topo',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'completed' },
        actions: [{ type: 'moveToList', listId: 'list-done' }, { type: 'moveToTop' }],
      },
    ];

    let currentList = 'list-1';
    let complete = false;
    const client = fakeClient();
    const stateCard = () =>
      rawCard({
        desc: `SEI ${PROCESS}`,
        idList: currentList,
        list: { id: currentList, name: currentList === 'list-done' ? 'Concluídos' : 'Lista' },
        dueComplete: complete,
      });

    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/boards/board-1/lists') {
        return [
          { id: 'list-1', name: 'Lista' },
          { id: 'list-done', name: 'Concluídos' },
        ];
      }
      if (path.startsWith('/boards/')) return [];
      return stateCard();
    });
    vi.mocked(client.put).mockImplementation(async (path: string, body?: unknown) => {
      if (path === '/cards/card-1') {
        const patch = body as { idList?: string; dueComplete?: boolean } | undefined;
        if (patch?.idList) currentList = patch.idList;
        if (typeof patch?.dueComplete === 'boolean') complete = patch.dueComplete;
      }
      return {};
    });

    const repo = repository(client);
    await repo.updateCard('card-1', { dueComplete: true });

    expect(client.put).toHaveBeenCalledWith('/cards/card-1', {
      pos: 'top',
      idList: 'list-done',
    });
    expect(logState.entries[0]).toMatchObject({
      ruleId: 'rule-top-list',
      actions: ['Mover para a lista "Concluídos" no topo'],
    });
  });

  it('não aplica regras em cartão sem vínculo com o SEI', async () => {
    mocks.rules = [
      {
        id: 'rule-1',
        name: 'Concluído vai para concluídos',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'completed' },
        actions: [{ type: 'moveToList', listId: 'list-done' }],
      },
    ];
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValue(rawCard({ desc: 'Sem vínculo' }));
    vi.mocked(client.put).mockResolvedValue({});

    const repo = repository(client);
    await repo.updateCard('card-1', { dueComplete: true });

    expect(client.put).toHaveBeenCalledTimes(1);
    expect(client.put).toHaveBeenCalledWith('/cards/card-1', { dueComplete: true });
  });

  it('detecta mudança feita no Trello e aplica a regra na atualização', async () => {
    mocks.settings = { ...mocks.settings, defaultBoardId: '' };
    mocks.rules = [
      {
        id: 'rule-top',
        name: 'Entrou em qualquer lista, vai para o topo',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'enterAnyList' },
        actions: [{ type: 'moveToTop' }],
      },
    ];

    let remoteList = 'list-1';
    const client = fakeClient();
    const remoteCard = () =>
      rawCard({
        desc: `SEI ${PROCESS}`,
        idList: remoteList,
        list: { id: remoteList, name: 'Lista remota' },
      });

    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/search') return { cards: [remoteCard()] };
      if (path.startsWith('/boards/')) return [];
      return remoteCard();
    });
    vi.mocked(client.put).mockResolvedValue({});

    const repo = repository(client);

    // Primeira leitura apenas registra o estado atual, sem disparar regra.
    await repo.getAllLinkedCards(true);
    expect(client.put).not.toHaveBeenCalled();

    // Usuário move o cartão direto no Trello.
    remoteList = 'list-2';
    await repo.getAllLinkedCards(true);
    expect(client.put).toHaveBeenCalledWith('/cards/card-1', { pos: 'top' });

    // Nova atualização não repete a regra já aplicada.
    const calls = vi.mocked(client.put).mock.calls.length;
    await repo.getAllLinkedCards(true);
    expect(vi.mocked(client.put).mock.calls.length).toBe(calls);
  });

  it('trata cartão novo em quadro já acompanhado como entrada na lista', async () => {
    mocks.settings = { ...mocks.settings, defaultBoardId: '' };
    mocks.rules = [
      {
        id: 'rule-enter',
        name: 'Entrou na lista recebe etiqueta',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'enterList', listId: 'list-1' },
        actions: [{ type: 'addLabel', labelId: 'label-new', labelName: 'Novo' }],
      },
    ];

    storeSnapshot([
      {
        id: 'old-card',
        idBoard: 'board-1',
        idList: 'list-2',
        dueComplete: false,
        name: 'Antigo',
        description: '',
        due: null,
        labels: [],
      },
    ]);

    let hasLabel = false;
    const client = fakeClient();
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/search') {
        return {
          cards: [rawCard({ id: 'card-new', desc: `SEI ${PROCESS}`, idList: 'list-1' })],
        };
      }
      if (path.startsWith('/boards/')) return [];
      return rawCard({
        id: 'card-new',
        desc: `SEI ${PROCESS}`,
        idList: 'list-1',
        labels: hasLabel ? [{ id: 'label-new', name: 'Novo', color: 'blue' }] : [],
      });
    });
    vi.mocked(client.post).mockImplementation(async () => {
      hasLabel = true;
      return {};
    });

    const repo = repository(client);
    await repo.getAllLinkedCards(true);

    expect(client.post).toHaveBeenCalledWith('/cards/card-new/idLabels', {
      value: 'label-new',
    });
  });

  it('aplica regra em cartão sem vínculo quando a regra permite', async () => {
    mocks.settings = { ...mocks.settings, defaultBoardId: '' };
    mocks.rules = [
      {
        id: 'rule-unlinked',
        name: 'Entrou na lista recebe etiqueta',
        enabled: true,
        boardId: 'board-1',
        requiresSeiLink: false,
        trigger: { type: 'enterList', listId: 'list-1' },
        actions: [{ type: 'addLabel', labelId: 'label-new', labelName: 'Novo' }],
      },
    ];

    storeSnapshot([
      {
        id: 'old-card',
        idBoard: 'board-1',
        idList: 'list-2',
        dueComplete: false,
        name: 'Antigo',
        description: '',
        due: null,
        labels: [],
      },
    ]);

    let hasLabel = false;
    const client = fakeClient();
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/members/me/boards') return [{ id: 'board-1', name: 'Quadro' }];
      if (path === '/boards/board-1/lists') return [{ id: 'list-1', name: 'Lista', pos: 1 }];
      if (path === '/boards/board-1/cards') {
        return [rawCard({ id: 'card-new', desc: 'Sem vínculo', idList: 'list-1' })];
      }
      return rawCard({
        id: 'card-new',
        desc: 'Sem vínculo',
        idList: 'list-1',
        labels: hasLabel ? [{ id: 'label-new', name: 'Novo', color: 'blue' }] : [],
      });
    });
    vi.mocked(client.post).mockImplementation(async () => {
      hasLabel = true;
      return {};
    });

    const repo = repository(client);
    await repo.getBoardCards('board-1', true);

    expect(client.post).toHaveBeenCalledWith('/cards/card-new/idLabels', {
      value: 'label-new',
    });
  });

  it('aplicar agora respeita a condição do gatilho', async () => {
    mocks.settings = { ...mocks.settings, defaultBoardId: '' };
    mocks.rules = [
      {
        id: 'rule-done',
        name: 'Concluído vai para concluídos',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'completed' },
        actions: [{ type: 'moveToList', listId: 'list-done' }],
      },
    ];

    const client = fakeClient();
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/search') {
        return {
          cards: [
            rawCard({ id: 'card-1', desc: `SEI ${PROCESS}`, dueComplete: true }),
            rawCard({ id: 'card-2', desc: `SEI ${PROCESS}`, dueComplete: false }),
          ],
        };
      }
      if (path === '/boards/board-1/lists') {
        return [
          { id: 'list-1', name: 'Lista' },
          { id: 'list-done', name: 'Concluídos' },
        ];
      }
      if (path === '/boards/board-1/cards') {
        return [
          rawCard({ id: 'card-1', desc: `SEI ${PROCESS}`, dueComplete: true }),
          rawCard({ id: 'card-2', desc: `SEI ${PROCESS}`, dueComplete: false }),
        ];
      }
      if (path === '/members/me/boards') return [{ id: 'board-1', name: 'Quadro' }];
      if (path.startsWith('/boards/')) return [];
      if (path === '/cards/card-1') {
        return rawCard({
          id: 'card-1',
          desc: `SEI ${PROCESS}`,
          dueComplete: true,
          idList: 'list-done',
          list: { id: 'list-done', name: 'Concluídos' },
        });
      }
      return rawCard({ id: 'card-2', desc: `SEI ${PROCESS}` });
    });
    vi.mocked(client.put).mockResolvedValue({});

    const repo = repository(client);

    // Prévia não altera nada e conta apenas os cartões concluídos.
    const preview = await repo.applyRuleNow('rule-done', true);
    expect(preview).toEqual({ applied: 1, total: 2 });
    expect(client.put).not.toHaveBeenCalled();

    // Aplicação real atinge só o cartão concluído.
    const result = await repo.applyRuleNow('rule-done');
    expect(result.applied).toBe(1);
    expect(client.put).toHaveBeenCalledTimes(1);
    expect(client.put).toHaveBeenCalledWith('/cards/card-1', {
      pos: 'bottom',
      idList: 'list-done',
    });
    expect(runState.runs[0]).toMatchObject({
      ruleId: 'rule-done',
      moves: [{ cardId: 'card-1', fromListId: 'list-1', toListId: 'list-done' }],
    });
    expect(statsState.stats['rule-done']).toMatchObject({ applied: 1, lastSource: 'manual' });
  });

  it('desfaz a última aplicação devolvendo o cartão à lista original', async () => {
    mocks.settings = { ...mocks.settings, defaultBoardId: '' };
    mocks.rules = [
      {
        id: 'rule-done',
        name: 'Concluído vai para concluídos',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'completed' },
        actions: [{ type: 'moveToList', listId: 'list-done' }],
      },
    ];

    let currentList = 'list-1';
    const client = fakeClient();
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/search') {
        return {
          cards: [
            rawCard({
              id: 'card-1',
              desc: `SEI ${PROCESS}`,
              dueComplete: true,
              idList: currentList,
              list: { id: currentList, name: 'Lista' },
            }),
          ],
        };
      }
      if (path === '/boards/board-1/lists') {
        return [
          { id: 'list-1', name: 'Lista' },
          { id: 'list-done', name: 'Concluídos' },
        ];
      }
      if (path === '/boards/board-1/cards') {
        return [
          rawCard({
            id: 'card-1',
            desc: `SEI ${PROCESS}`,
            dueComplete: true,
            idList: currentList,
            list: { id: currentList, name: 'Lista' },
          }),
        ];
      }
      if (path === '/members/me/boards') return [{ id: 'board-1', name: 'Quadro' }];
      if (path.startsWith('/boards/')) return [];
      return rawCard({
        id: 'card-1',
        desc: `SEI ${PROCESS}`,
        dueComplete: true,
        idList: currentList,
        list: { id: currentList, name: 'Lista' },
      });
    });
    vi.mocked(client.put).mockImplementation(async (path: string, body?: unknown) => {
      if (path === '/cards/card-1') {
        const patch = body as { idList?: string } | undefined;
        if (patch?.idList) currentList = patch.idList;
      }
      return {};
    });

    const repo = repository(client);
    await repo.applyRuleNow('rule-done');
    expect(currentList).toBe('list-done');

    const undone = await repo.undoLastRuleRun();
    expect(undone.reverted).toBe(1);
    expect(undone.cards).toBe(1);
    expect(currentList).toBe('list-1');
    expect(runState.runs).toHaveLength(0);
  });

  it('ao criar o cartão, aplica datas, comentário e conclusão', async () => {
    mocks.rules = [
      {
        id: 'rule-created',
        name: 'Ao criar, organiza o cartão',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'created' },
        actions: [
          { type: 'setStartDate', days: 0 },
          { type: 'setDueDate', days: 7 },
          { type: 'addComment', text: 'Processo {processo} criado em {data}.' },
          { type: 'markComplete' },
        ],
      },
    ];

    const client = fakeClient();
    const state = {
      start: null as string | null,
      due: null as string | null,
      dueComplete: false,
    };
    vi.mocked(client.get).mockImplementation(async () =>
      rawCard({
        id: 'card-new',
        desc: `SEI ${PROCESS}`,
        start: state.start,
        due: state.due,
        dueComplete: state.dueComplete,
      }),
    );
    vi.mocked(client.post).mockImplementation(async (path: string) => {
      if (path === '/cards') return rawCard({ id: 'card-new', desc: `SEI ${PROCESS}` });
      if (path.endsWith('/actions/comments')) return { id: 'action-1' };
      return {};
    });
    vi.mocked(client.put).mockImplementation(async (_path: string, body?: unknown) => {
      const patch = body as Record<string, string | boolean> | undefined;
      if (typeof patch?.start === 'string') state.start = patch.start;
      if (typeof patch?.due === 'string') state.due = patch.due;
      if (typeof patch?.dueComplete === 'boolean') state.dueComplete = patch.dueComplete;
      return {};
    });

    const repo = repository(client);
    const card = await repo.createCard({
      name: 'Cartão novo',
      processNumber: PROCESS,
      listId: 'list-1',
    });

    expect(card.start).toBeTruthy();
    expect(card.due).toBeTruthy();
    expect(card.dueComplete).toBe(true);
    expect(client.put).toHaveBeenCalledWith(
      '/cards/card-new',
      expect.objectContaining({ dueComplete: true }),
    );

    const comment = vi
      .mocked(client.post)
      .mock.calls.find(([path]) => path === '/cards/card-new/actions/comments');
    expect(comment?.[1]).toBeTruthy();
    expect((comment?.[1] as { text: string }).text).toContain(PROCESS);
    expect(logState.entries[0]).toMatchObject({
      ruleId: 'rule-created',
      cardId: 'card-new',
      actions: expect.arrayContaining(['Adicionar comentário']),
    });
  });

  it('desfaz datas, conclusão e comentário da última aplicação', async () => {
    mocks.settings = { ...mocks.settings, defaultBoardId: '' };
    mocks.rules = [
      {
        id: 'rule-date',
        name: 'Concluído recebe prazo e comentário',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'completed' },
        actions: [
          { type: 'setDueDate', days: 0 },
          { type: 'addComment', text: 'Concluído em {data}.' },
        ],
      },
    ];

    const state = {
      due: null as string | null,
      dueComplete: true,
    };
    const client = fakeClient();
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/search') {
        return {
          cards: [
            rawCard({
              id: 'card-1',
              desc: `SEI ${PROCESS}`,
              due: state.due,
              dueComplete: state.dueComplete,
            }),
          ],
        };
      }
      if (path === '/boards/board-1/cards') {
        return [
          rawCard({
            id: 'card-1',
            desc: `SEI ${PROCESS}`,
            due: state.due,
            dueComplete: state.dueComplete,
          }),
        ];
      }
      if (path === '/members/me/boards') return [{ id: 'board-1', name: 'Quadro' }];
      if (path.startsWith('/boards/')) return [];
      return rawCard({
        id: 'card-1',
        desc: `SEI ${PROCESS}`,
        due: state.due,
        dueComplete: state.dueComplete,
      });
    });
    vi.mocked(client.post).mockResolvedValue({ id: 'action-9' });
    vi.mocked(client.put).mockImplementation(async (_path: string, body?: unknown) => {
      const patch = body as Record<string, string | boolean> | undefined;
      if (patch?.due === 'null') state.due = null;
      else if (typeof patch?.due === 'string') state.due = patch.due;
      if (typeof patch?.dueComplete === 'boolean') state.dueComplete = patch.dueComplete;
      return {};
    });

    const repo = repository(client);
    const applied = await repo.applyRuleNow('rule-date');

    expect(applied.applied).toBe(1);
    expect(state.due).toBeTruthy();
    expect(runState.runs[0]).toMatchObject({
      ruleId: 'rule-date',
      dates: [{ cardId: 'card-1', previousDue: null }],
      comments: [{ cardId: 'card-1', actionId: 'action-9' }],
    });

    const undone = await repo.undoLastRuleRun();
    expect(undone.reverted).toBe(2);
    expect(state.due).toBeNull();
    expect(client.delete).toHaveBeenCalledWith('/actions/action-9');
  });

  it('altera descrição e nome e desfaz preservando o vínculo', async () => {
    mocks.settings = { ...mocks.settings, defaultBoardId: '' };
    mocks.rules = [
      {
        id: 'rule-text',
        name: 'Atualiza texto',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'seiUpdated' },
        actions: [
          { type: 'setDescription', mode: 'append', text: 'Atualizado em {data}.' },
          { type: 'setCardName', mode: 'prepend', text: '[SEI]' },
        ],
      },
    ];

    const state = { desc: `SEI ${PROCESS}`, name: 'Cartão' };
    const client = fakeClient();
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/members/me/boards') return [{ id: 'board-1', name: 'Quadro' }];
      if (path === '/boards/board-1/lists') return [{ id: 'list-1', name: 'Lista' }];
      if (path === '/boards/board-1/cards') {
        return [rawCard({ id: 'card-1', desc: state.desc, name: state.name, idList: 'list-1' })];
      }
      return rawCard({ id: 'card-1', desc: state.desc, name: state.name, idList: 'list-1' });
    });
    vi.mocked(client.put).mockImplementation(async (path: string, body?: unknown) => {
      if (path === '/cards/card-1') {
        const patch = body as { desc?: string; name?: string } | undefined;
        if (typeof patch?.desc === 'string') state.desc = patch.desc;
        if (typeof patch?.name === 'string') state.name = patch.name;
      }
      return {};
    });

    const repo = repository(client);
    catalogState.catalog = { [PROCESS]: { unread: true } };
    const result = await repo.applyRuleNow('rule-text');

    expect(result.applied).toBe(1);
    expect(state.desc).toContain(`SEI ${PROCESS}`);
    expect(state.desc).toContain('Atualizado em');
    expect(state.name.startsWith('[SEI] ')).toBe(true);
    expect(runState.runs[0]).toMatchObject({
      descriptions: [{ cardId: 'card-1' }],
      names: [{ cardId: 'card-1' }],
    });

    await repo.undoLastRuleRun();
    expect(state.desc).toContain(`SEI ${PROCESS}`);
    expect(state.desc).not.toContain('Atualizado em');
    expect(state.name).toBe('Cartão');
  });

  it('aplica regra de novidade do SEI só nos cartões do quadro da regra', async () => {
    mocks.settings = { ...mocks.settings, defaultBoardId: '' };
    mocks.rules = [
      {
        id: 'rule-sei',
        name: 'Processo atualizado recebe etiqueta',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'seiUpdated' },
        actions: [{ type: 'addLabel', labelId: 'label-novo' }],
      },
    ];

    const client = fakeClient();
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/members/me/boards') return [{ id: 'board-1', name: 'DEMANDAS ENG' }];
      if (path === '/search') {
        return {
          cards: [
            rawCard({ id: 'card-1', desc: `SEI ${PROCESS}` }),
            rawCard({
              id: 'card-2',
              desc: `SEI ${PROCESS}`,
              idBoard: 'board-2',
              board: { id: 'board-2', name: 'Outro quadro' },
            }),
          ],
        };
      }
      if (path.startsWith('/boards/')) return [];
      return rawCard({
        id: 'card-1',
        desc: `SEI ${PROCESS}`,
        labels: [{ id: 'label-novo', name: 'Novo', color: 'blue' }],
      });
    });
    vi.mocked(client.post).mockResolvedValue({});

    const repo = repository(client);
    const result = await repo.applySeiUpdateRules([PROCESS]);

    expect(result.applied).toBe(1);
    expect(client.post).toHaveBeenCalledWith('/cards/card-1/idLabels', {
      value: 'label-novo',
    });
    expect(client.post).toHaveBeenCalledTimes(1);
  });

  it('mantém a novidade pendente quando a lista de destino da regra não existe', async () => {
    mocks.settings = { ...mocks.settings, defaultBoardId: '' };
    mocks.rules = [
      {
        id: 'rule-sei',
        name: 'Processo atualizado vai para lista removida',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'seiUpdated' },
        actions: [{ type: 'moveToList', listId: 'list-removida' }],
      },
    ];

    const client = fakeClient();
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/members/me/boards') return [{ id: 'board-1', name: 'Quadro' }];
      if (path === '/search') {
        return { cards: [rawCard({ id: 'card-1', desc: `SEI ${PROCESS}` })] };
      }
      if (path === '/boards/board-1/lists') {
        return [{ id: 'list-1', name: 'Lista' }];
      }
      if (path === '/boards/board-1/cards') {
        return [rawCard({ id: 'card-1', desc: `SEI ${PROCESS}` })];
      }
      return rawCard({ id: 'card-1', desc: `SEI ${PROCESS}` });
    });

    const repo = repository(client);
    const result = await repo.applySeiUpdateRules([PROCESS]);

    expect(result.applied).toBe(0);
    expect(result.failedProcesses).toContain(PROCESS);
    expect(client.put).not.toHaveBeenCalled();
  });

  it('move o cartão que está na lista do gatilho quando o processo é atualizado', async () => {
    mocks.settings = { ...mocks.settings, defaultBoardId: 'board-1' };
    mocks.rules = [
      {
        id: 'rule-sei-list',
        name: 'Aguardando info atualizado vai para Demandas',
        enabled: true,
        boardId: 'board-1',
        requiresSeiLink: true,
        trigger: { type: 'seiUpdated', listId: 'list-aguardando' },
        actions: [{ type: 'moveToList', listId: 'list-demandas' }, { type: 'moveToTop' }],
      },
    ];

    let currentList = 'list-aguardando';
    const client = fakeClient();
    const card = () =>
      rawCard({
        id: 'card-1',
        desc: `SEI ${PROCESS}`,
        idList: currentList,
        list: { id: currentList, name: currentList === 'list-demandas' ? 'Demandas' : 'Aguardando info' },
      });

    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/members/me/boards') return [{ id: 'board-1', name: 'DEMANDAS ENG' }];
      if (path === '/boards/board-1/lists') {
        return [
          { id: 'list-aguardando', name: 'Aguardando info' },
          { id: 'list-demandas', name: 'Demandas' },
        ];
      }
      if (path === '/boards/board-1/labels') return [];
      if (path === '/boards/board-1/cards') return [card()];
      if (path === '/search') return { cards: [card()] };
      if (path.startsWith('/boards/')) return [];
      return card();
    });
    vi.mocked(client.put).mockImplementation(async (path: string, body?: unknown) => {
      if (path === '/cards/card-1') {
        const patch = body as { idList?: string } | undefined;
        if (patch?.idList) currentList = patch.idList;
      }
      return {};
    });

    const repo = repository(client);
    const result = await repo.applySeiUpdateRules([PROCESS]);

    expect(result.applied).toBe(1);
    expect(client.put).toHaveBeenCalledWith('/cards/card-1', {
      pos: 'top',
      idList: 'list-demandas',
    });
    expect(currentList).toBe('list-demandas');
  });

  it('encontra o cartão pelo quadro da regra mesmo se a busca não retornar nada', async () => {
    mocks.settings = { ...mocks.settings, defaultBoardId: '' };
    mocks.rules = [
      {
        id: 'rule-sei-board',
        name: 'Aguardando info atualizado vai para Demandas',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'seiUpdated', listId: 'list-aguardando' },
        actions: [{ type: 'moveToList', listId: 'list-demandas' }],
      },
    ];

    let currentList = 'list-aguardando';
    const card = () =>
      rawCard({
        id: 'card-1',
        desc: `SEI ${PROCESS}`,
        idList: currentList,
        list: { id: currentList, name: currentList === 'list-demandas' ? 'Demandas' : 'Aguardando info' },
      });
    const client = fakeClient();
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/search') return { cards: [] };
      if (path === '/members/me/boards') return [{ id: 'board-1', name: 'DEMANDAS ENG' }];
      if (path === '/boards/board-1/lists') {
        return [
          { id: 'list-aguardando', name: 'Aguardando info' },
          { id: 'list-demandas', name: 'Demandas' },
        ];
      }
      if (path === '/boards/board-1/labels') return [];
      if (path === '/boards/board-1/cards') return [card()];
      if (path.startsWith('/boards/')) return [];
      return card();
    });
    vi.mocked(client.put).mockImplementation(async (_path: string, body?: unknown) => {
      const patch = body as { idList?: string } | undefined;
      if (patch?.idList) currentList = patch.idList;
      return {};
    });

    const repo = repository(client);
    const result = await repo.applySeiUpdateRules([PROCESS]);

    expect(result.applied).toBe(1);
    expect(currentList).toBe('list-demandas');
  });

  it('usa o cartão fresco do quadro da regra em vez da busca antiga', async () => {
    mocks.settings = { ...mocks.settings, defaultBoardId: '' };
    mocks.rules = [
      {
        id: 'rule-sei-fresh',
        name: 'Aguardando info atualizado vai para Demandas',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'seiUpdated', listId: 'list-aguardando' },
        actions: [{ type: 'moveToList', listId: 'list-demandas' }],
      },
    ];

    let currentList = 'list-aguardando';
    const stale = rawCard({
      id: 'card-1',
      desc: `SEI ${PROCESS}`,
      idList: 'list-demandas',
      list: { id: 'list-demandas', name: 'Demandas' },
    });
    const fresh = () =>
      rawCard({
        id: 'card-1',
        desc: `SEI ${PROCESS}`,
        idList: currentList,
        list: { id: currentList, name: currentList === 'list-demandas' ? 'Demandas' : 'Aguardando info' },
      });
    const client = fakeClient();
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/search') return { cards: [stale] };
      if (path === '/members/me/boards') return [{ id: 'board-1', name: 'DEMANDAS ENG' }];
      if (path === '/boards/board-1/lists') {
        return [
          { id: 'list-aguardando', name: 'Aguardando info' },
          { id: 'list-demandas', name: 'Demandas' },
        ];
      }
      if (path === '/boards/board-1/labels') return [];
      if (path === '/boards/board-1/cards') return [fresh()];
      if (path.startsWith('/boards/')) return [];
      return fresh();
    });
    vi.mocked(client.put).mockImplementation(async (_path: string, body?: unknown) => {
      const patch = body as { idList?: string } | undefined;
      if (patch?.idList) currentList = patch.idList;
      return {};
    });

    const repo = repository(client);
    const result = await repo.applySeiUpdateRules([PROCESS]);

    expect(result.applied).toBe(1);
    expect(currentList).toBe('list-demandas');
  });

  it('mantém o processo pendente quando uma ação da regra falha', async () => {
    mocks.settings = { ...mocks.settings, defaultBoardId: '' };
    mocks.rules = [
      {
        id: 'rule-sei-fail',
        name: 'Aguardando info atualizado vai para Demandas',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'seiUpdated', listId: 'list-aguardando' },
        actions: [{ type: 'moveToList', listId: 'list-demandas' }],
      },
    ];

    const failing = rawCard({
      id: 'card-1',
      desc: `SEI ${PROCESS}`,
      idList: 'list-aguardando',
      list: { id: 'list-aguardando', name: 'Aguardando info' },
    });
    const client = fakeClient();
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/members/me/boards') return [{ id: 'board-1', name: 'DEMANDAS ENG' }];
      if (path === '/search') return { cards: [failing] };
      if (path === '/boards/board-1/lists') {
        return [
          { id: 'list-aguardando', name: 'Aguardando info' },
          { id: 'list-demandas', name: 'Demandas' },
        ];
      }
      if (path === '/boards/board-1/labels') return [];
      if (path.startsWith('/boards/')) return [];
      return failing;
    });
    vi.mocked(client.put).mockRejectedValue(new Error('falha temporária'));

    const repo = repository(client);
    const result = await repo.applySeiUpdateRules([PROCESS]);

    expect(result.applied).toBe(0);
    expect(result.failedProcesses).toContain(PROCESS);
  });

  it('não cai em cache velho quando a busca do SEI falha na aplicação de regra', async () => {
    mocks.settings = { ...mocks.settings, defaultBoardId: '' };
    mocks.rules = [
      {
        id: 'rule-sei-search',
        name: 'Regra de novidade',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'seiUpdated' },
        actions: [{ type: 'moveToTop' }],
      },
    ];

    const client = fakeClient();
    vi.mocked(client.get).mockRejectedValue(new Error('rate limit'));

    const repo = repository(client);

    await expect(repo.applySeiUpdateRules([PROCESS])).rejects.toThrow('rate limit');
  });

  it('aplicar agora ignora cartões que já estão na lista de destino', async () => {
    mocks.settings = { ...mocks.settings, defaultBoardId: '' };
    mocks.rules = [
      {
        id: 'rule-done',
        name: 'Concluído vai para concluídos',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'completed' },
        actions: [{ type: 'moveToList', listId: 'list-done' }],
      },
    ];

    const client = fakeClient();
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/search') {
        return {
          cards: [
            rawCard({
              id: 'card-1',
              desc: `SEI ${PROCESS}`,
              dueComplete: true,
              idList: 'list-done',
              list: { id: 'list-done', name: 'Concluídos' },
            }),
            rawCard({ id: 'card-2', desc: `SEI ${PROCESS}`, dueComplete: true }),
          ],
        };
      }
      if (path === '/boards/board-1/lists') {
        return [
          { id: 'list-1', name: 'Lista' },
          { id: 'list-done', name: 'Concluídos' },
        ];
      }
      if (path === '/boards/board-1/cards') {
        return [
          rawCard({
            id: 'card-1',
            desc: `SEI ${PROCESS}`,
            dueComplete: true,
            idList: 'list-done',
            list: { id: 'list-done', name: 'Concluídos' },
          }),
          rawCard({ id: 'card-2', desc: `SEI ${PROCESS}`, dueComplete: true }),
        ];
      }
      if (path === '/members/me/boards') return [{ id: 'board-1', name: 'Quadro' }];
      if (path.startsWith('/boards/')) return [];
      return rawCard({ id: 'card-2', desc: `SEI ${PROCESS}`, dueComplete: true });
    });

    const repo = repository(client);
    const preview = await repo.applyRuleNow('rule-done', true);
    expect(preview).toEqual({ applied: 1, total: 2 });
    expect(client.put).not.toHaveBeenCalled();
  });

  it('aplicar agora considera novidade do SEI no processo vinculado', async () => {
    mocks.settings = { ...mocks.settings, defaultBoardId: '' };
    mocks.rules = [
      {
        id: 'rule-sei',
        name: 'Processo atualizado segue para Demandas',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'seiUpdated' },
        actions: [{ type: 'moveToList', listId: 'list-2' }],
      },
    ];

    const client = fakeClient();
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/search') {
        return { cards: [rawCard({ id: 'card-1', desc: `SEI ${PROCESS}` })] };
      }
      if (path === '/boards/board-1/lists') {
        return [
          { id: 'list-1', name: 'Lista' },
          { id: 'list-2', name: 'Demandas' },
        ];
      }
      if (path === '/boards/board-1/cards') {
        return [rawCard({ id: 'card-1', desc: `SEI ${PROCESS}` })];
      }
      if (path === '/members/me/boards') return [{ id: 'board-1', name: 'Quadro' }];
      if (path.startsWith('/boards/')) return [];
      return rawCard({ id: 'card-1', desc: `SEI ${PROCESS}` });
    });
    vi.mocked(client.put).mockResolvedValue({});

    const repo = repository(client);

    catalogState.catalog = {};
    expect(await repo.applyRuleNow('rule-sei', true)).toEqual({ applied: 0, total: 1 });

    catalogState.catalog = { [PROCESS]: { unread: true } };
    expect(await repo.applyRuleNow('rule-sei', true)).toEqual({ applied: 1, total: 1 });
  });

  it('adiciona etiqueta quando o cartão entra na lista e registra a execução', async () => {
    mocks.settings = { ...mocks.settings, defaultBoardId: '' };
    mocks.rules = [
      {
        id: 'rule-label',
        name: 'Entrou na lista recebe etiqueta',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'enterList', listId: 'list-2' },
        actions: [{ type: 'addLabel', labelId: 'label-novo', labelName: 'Novo' }],
      },
    ];

    let currentList = 'list-1';
    let hasLabel = false;
    const client = fakeClient();
    vi.mocked(client.get).mockImplementation(async () =>
      rawCard({
        id: 'card-1',
        desc: `SEI ${PROCESS}`,
        idList: currentList,
        list: { id: currentList, name: 'Lista' },
        labels: hasLabel ? [{ id: 'label-novo', name: 'Novo', color: 'blue' }] : [],
      }),
    );
    vi.mocked(client.put).mockImplementation(async (_path: string, body?: unknown) => {
      const patch = body as { idList?: string } | undefined;
      if (patch?.idList) currentList = patch.idList;
      return {};
    });
    vi.mocked(client.post).mockImplementation(async () => {
      hasLabel = true;
      return {};
    });

    const repo = repository(client);
    const updated = await repo.updateCard('card-1', { idList: 'list-2' });

    expect(client.post).toHaveBeenCalledWith('/cards/card-1/idLabels', {
      value: 'label-novo',
    });
    expect(updated.labels.map((label) => label.id)).toEqual(['label-novo']);
    expect(logState.entries[0]).toMatchObject({
      ruleId: 'rule-label',
      cardId: 'card-1',
      source: 'auto',
      actions: ['Adicionar etiqueta "Novo"'],
    });
  });

  it('cria cartão e aplica regra de entrada na lista', async () => {
    mocks.rules = [
      {
        id: 'rule-label',
        name: 'Entrou na lista recebe etiqueta',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'enterList', listId: 'list-1' },
        actions: [{ type: 'addLabel', labelId: 'label-novo', labelName: 'Novo' }],
      },
    ];

    const client = fakeClient();
    let hasLabel = false;
    vi.mocked(client.post).mockImplementation(async (path: string) => {
      if (path === '/cards/card-new/idLabels') {
        hasLabel = true;
        return {};
      }
      return rawCard({ id: 'card-new', desc: `SEI ${PROCESS}` });
    });
    vi.mocked(client.get).mockImplementation(async () =>
      rawCard({
        id: 'card-new',
        desc: `SEI ${PROCESS}`,
        labels: hasLabel ? [{ id: 'label-novo', name: 'Novo', color: 'blue' }] : [],
      }),
    );

    const repo = repository(client);
    const card = await repo.createCard({
      name: 'Juliana Gomes',
      processNumber: PROCESS,
      listId: 'list-1',
    });

    expect(client.post).toHaveBeenCalledWith('/cards/card-new/idLabels', {
      value: 'label-novo',
    });
    expect(card.labels.map((label) => label.id)).toContain('label-novo');
    expect(logState.entries[0]).toMatchObject({
      ruleId: 'rule-label',
      cardId: 'card-new',
    });
  });

  it('encontra cartões sem vínculo com número de processo no comentário', async () => {
    const SEI_IN_TEXT = '44444.444444/2026-04';
    const client = fakeClient();
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/members/me/boards') return [{ id: 'board-1', name: 'Quadro' }];
      if (path === '/boards/board-1/lists') {
        return [{ id: 'list-1', name: 'Lista', pos: 1 }];
      }
      if (path === '/boards/board-1/cards') {
        return [
          rawCard({ id: 'card-1', desc: `SEI: ${SEI_IN_TEXT}\nNome: Ana` }),
          rawCard({ id: 'card-2', desc: `SEI ${PROCESS}` }),
          rawCard({ id: 'card-3', desc: 'Sem número de processo' }),
        ];
      }
      return [];
    });

    const repo = repository(client);
    const candidates = await repo.findUnlinkedCandidates('board-1');

    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      cardId: 'card-1',
      cardName: 'Cartão',
      processNumber: SEI_IN_TEXT,
    });
    expect(candidates[0]?.snippet).toContain(SEI_IN_TEXT);
  });

  it('cria quadro privado com listas padrão', async () => {
    const client = fakeClient();
    vi.mocked(client.post).mockResolvedValue({ id: 'board-new', name: 'Novo' });
    const repo = repository(client);

    const board = await repo.createBoard('  Novo  ');

    expect(client.post).toHaveBeenCalledWith('/boards', {
      name: 'Novo',
      prefs_permissionLevel: 'private',
      defaultLists: true,
    });
    expect(board).toEqual({ id: 'board-new', name: 'Novo' });
  });

  it('renomeia quadro', async () => {
    const client = fakeClient();
    vi.mocked(client.put).mockResolvedValue({ id: 'board-1', name: 'Renomeado' });
    const repo = repository(client);

    const board = await repo.renameBoard('board-1', '  Renomeado ');

    expect(client.put).toHaveBeenCalledWith('/boards/board-1', { name: 'Renomeado' });
    expect(board.name).toBe('Renomeado');
  });

  it('cria lista no fim do quadro', async () => {
    const client = fakeClient();
    vi.mocked(client.post).mockResolvedValue({ id: 'list-new', name: 'Nova' });
    const repo = repository(client);

    const list = await repo.createList('board-1', '  Nova  ');

    expect(client.post).toHaveBeenCalledWith('/boards/board-1/lists', {
      name: 'Nova',
      pos: 'bottom',
    });
    expect(list).toEqual({ id: 'list-new', name: 'Nova' });
  });

  it('renomeia lista', async () => {
    const client = fakeClient();
    vi.mocked(client.put).mockResolvedValue({ id: 'list-1', name: 'Renomeada' });
    const repo = repository(client);

    const list = await repo.renameList('board-1', 'list-1', '  Renomeada ');

    expect(client.put).toHaveBeenCalledWith('/lists/list-1', { name: 'Renomeada' });
    expect(list.name).toBe('Renomeada');
  });

  it('atualiza nome e cor da etiqueta', async () => {
    const client = fakeClient();
    vi.mocked(client.put).mockResolvedValue({ id: 'label-1', name: 'Nova', color: 'green' });
    const repo = repository(client);

    const label = await repo.updateLabel('board-1', 'label-1', {
      name: '  Nova ',
      color: 'green',
    });

    expect(client.put).toHaveBeenCalledWith('/labels/label-1', {
      name: 'Nova',
      color: 'green',
    });
    expect(label.color).toBe('green');
  });

  it('entrega o cache do processo sem consultar o Trello', async () => {
    const client = fakeClient();
    const cached = [{ id: 'card-1' }] as never;
    vi.mocked(cacheGet).mockResolvedValueOnce(cached);

    const repo = repository(client);
    const result = await repo.getCachedCardsForProcess(PROCESS);

    expect(result).toBe(cached);
    expect(cacheGet).toHaveBeenCalledWith(`process:${PROCESS}`, Number.POSITIVE_INFINITY);
    expect(client.get).not.toHaveBeenCalled();
  });

  it('remove a checklist criada quando um item do modelo falha', async () => {
    const client = fakeClient();
    vi.mocked(client.post)
      .mockResolvedValueOnce({
        id: 'checklist-1',
        name: 'Judicial',
        idCard: 'card-1',
        checkItems: [],
      })
      .mockRejectedValueOnce(new Error('falha ao criar item'));
    const repo = repository(client);

    await expect(
      repo.createChecklistWithItems('card-1', 'Judicial', ['Ler', 'Parecer']),
    ).rejects.toThrow('falha ao criar item');

    expect(client.delete).toHaveBeenCalledWith('/checklists/checklist-1');
  });

  it('guarda no cache do processo o cartão criado em quadro secundário', async () => {
    const client = fakeClient();
    vi.mocked(cacheGet).mockResolvedValue(null);
    vi.mocked(client.post).mockResolvedValue(
      rawCard({ id: 'card-new', desc: `SEI ${PROCESS}` }),
    );
    vi.mocked(client.get).mockResolvedValue(
      rawCard({ id: 'card-new', desc: `SEI ${PROCESS}` }),
    );
    const repo = repository(client);

    await repo.createCard({ name: 'Novo', processNumber: PROCESS, boardId: 'board-2' });

    expect(cacheSet).toHaveBeenCalledWith(
      `process:${PROCESS}`,
      expect.arrayContaining([expect.objectContaining({ id: 'card-new' })]),
    );
  });

  it('recupera pelo ID um cartão já conhecido que a busca não trouxe', async () => {
    const client = fakeClient();
    const known = {
      id: 'card-sec',
      name: 'Secundário',
      desc: `SEI ${PROCESS}`,
      description: '',
      shortUrl: '',
      start: null,
      due: null,
      dueComplete: false,
      idBoard: 'board-2',
      idList: 'list-2',
      idChecklists: [],
      labels: [],
      board: null,
      list: null,
      links: [PROCESS],
      hasChecklist: false,
      lastActivity: null,
    };
    vi.mocked(cacheGet).mockImplementation(async (key: string) =>
      key === `process:${PROCESS}` ? ([known] as never) : (null as never),
    );
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path.startsWith('/cards/card-sec')) {
        return rawCard({ id: 'card-sec', desc: `SEI ${PROCESS}` });
      }
      return [] as never;
    });
    const repo = repository(client);

    const result = await repo.getCardsForProcess(PROCESS, true);

    expect(result.map((card) => card.id)).toContain('card-sec');
  });

  it('envia idLabels no POST /cards e dispara regra created condicionada a etiqueta', async () => {
    mocks.rules = [
      {
        id: 'rule-label',
        name: 'Prioritário',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'created', labelIds: ['label-urgente'] },
        actions: [{ type: 'moveToTop' }],
        requiresSeiLink: true,
      },
    ];
    const client = fakeClient();
    const createdWithLabel = rawCard({
      id: 'card-lbl',
      desc: `SEI ${PROCESS}`,
      labels: [{ id: 'label-urgente', name: 'Urgente', color: 'red' }],
    });
    vi.mocked(client.post).mockResolvedValue(createdWithLabel);
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path.startsWith('/boards/board-1/labels')) {
        return [{ id: 'label-urgente', name: 'Urgente', color: 'red' }] as never;
      }
      return createdWithLabel as never;
    });
    vi.mocked(client.put).mockResolvedValue({} as never);

    const repo = repository(client);
    await repo.createCard({
      name: 'Com etiqueta',
      processNumber: PROCESS,
      labelIds: ['label-urgente', 'label-urgente'],
    });

    expect(client.post).toHaveBeenCalledWith(
      '/cards',
      expect.objectContaining({ idLabels: 'label-urgente' }),
    );
    expect(client.put).toHaveBeenCalledWith('/cards/card-lbl', { pos: 'top' });
  });

  it('grava em cache ao buscar getCard(id, true) e getChecklists(id, true)', async () => {
    const client = fakeClient();
    vi.mocked(cacheSet).mockClear();
    vi.mocked(cacheDeleteByPrefix).mockClear();
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/cards/card-1/checklists') {
        return [{ id: 'ck-1', name: 'Itens', idCard: 'card-1', checkItems: [] }] as never;
      }
      return rawCard({ id: 'card-1' }) as never;
    });

    const repo = repository(client);
    await repo.getCard('card-1', true);
    expect(cacheSet).toHaveBeenCalledWith('card:card-1', expect.objectContaining({ id: 'card-1' }));

    await repo.getChecklists('card-1', true);
    expect(cacheSet).toHaveBeenCalledWith('checklists:card-1', [
      { id: 'ck-1', name: 'Itens', idCard: 'card-1', checkItems: [] },
    ]);
    expect(cacheDeleteByPrefix).not.toHaveBeenCalledWith('checklists:card-1');
  });

  it('invalida o cache do cartão ao adicionar ou remover anexos', async () => {
    const client = fakeClient() as TrelloClient & { postMultipart: ReturnType<typeof vi.fn> };
    client.postMultipart = vi.fn().mockResolvedValue({ id: 'att-2', name: 'doc.pdf', url: 'https://x' });
    vi.mocked(client.post).mockResolvedValue({ id: 'att-1', name: 'Link', url: 'https://exemplo.gov.br' } as never);
    vi.mocked(client.delete).mockResolvedValue(undefined as never);
    vi.mocked(cacheDelete).mockClear();
    vi.mocked(cacheDeleteByPrefixes).mockClear();

    const repo = repository(client);
    await repo.addAttachmentUrl('card-1', 'https://exemplo.gov.br', 'Link');
    await repo.addAttachmentFile('card-1', new Uint8Array([1, 2]), 'doc.pdf', 'application/pdf');
    await repo.deleteAttachment('card-1', 'att-1');

    expect(cacheDelete).toHaveBeenCalledWith('card:card-1');
    expect(cacheDelete).toHaveBeenCalledTimes(3);
    expect(cacheDeleteByPrefixes).toHaveBeenCalledTimes(3);
  });

  it('não invalida caches por cartão dentro do loop de applyRuleNow', async () => {
    mocks.rules = [
      {
        id: 'rule-batch',
        name: 'Marcar todos',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'completed' },
        actions: [{ type: 'moveToTop' }],
        requiresSeiLink: true,
      },
    ];
    const cards = [
      rawCard({ id: 'c1', desc: `SEI ${PROCESS}`, dueComplete: true }),
      rawCard({ id: 'c2', desc: `SEI ${OTHER}`, dueComplete: true }),
    ];
    const client = fakeClient();
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/members/me/boards') return [{ id: 'board-1', name: 'Quadro' }] as never;
      if (path === '/boards/board-1/lists') return [{ id: 'list-1', name: 'Lista', pos: 1 }] as never;
      if (path === '/boards/board-1/cards') return cards as never;
      if (path === '/cards/c1') return cards[0] as never;
      if (path === '/cards/c2') return cards[1] as never;
      return [] as never;
    });
    vi.mocked(client.put).mockResolvedValue({} as never);
    vi.mocked(cacheDeleteByPrefix).mockClear();
    vi.mocked(cacheDeleteByPrefixes).mockClear();

    const repo = repository(client);
    const result = await repo.applyRuleNow('rule-batch');

    expect(result.applied).toBe(2);
    expect(cacheDeleteByPrefixes).not.toHaveBeenCalled();
    expect(cacheDeleteByPrefix).toHaveBeenCalledTimes(1);
    expect(cacheDeleteByPrefix).toHaveBeenCalledWith('search:');
  });

  it('busca quadro, listas, etiquetas e cartões em uma única chamada combinada', async () => {
    const client = fakeClient();
    vi.mocked(cacheSet).mockClear();
    vi.mocked(client.get).mockResolvedValueOnce({
      id: 'board-1',
      name: 'Contratos',
      dateLastActivity: '2026-12-28T10:00:00.000Z',
      lists: [{ id: 'list-1', name: 'Em análise', pos: 1 }],
      labels: [{ id: 'lbl-1', name: 'Urgente', color: 'red' }],
      cards: [
        rawCard({
          id: 'card-b1',
          desc: `SEI ${PROCESS}`,
          labels: [{ id: 'lbl-1', name: '', color: null }],
        }),
      ],
    } as never);

    const repo = repository(client);
    const cards = await repo.getBoardCards('board-1', true, true, false);

    expect(client.get).toHaveBeenCalledTimes(1);
    expect(client.get).toHaveBeenCalledWith(
      '/boards/board-1',
      expect.objectContaining({ lists: 'open', labels: 'all', cards: 'open' }),
    );
    expect(cards[0]?.labels[0]).toMatchObject({ id: 'lbl-1', name: 'Urgente', color: 'red' });
    expect(cacheSet).toHaveBeenCalledWith('lists:board-1', [{ id: 'list-1', name: 'Em análise', pos: 1 }]);
    expect(cacheSet).toHaveBeenCalledWith('labels:board-1', [{ id: 'lbl-1', name: 'Urgente', color: 'red' }]);
    expect(cacheSet).toHaveBeenCalledWith(
      'boardmeta:board-1',
      expect.objectContaining({ dateLastActivity: '2026-12-28T10:00:00.000Z' }),
    );
    expect(cacheSet).toHaveBeenCalledWith('boardcards:board-1', cards);
  });

  it('usa probe dateLastActivity para evitar baixar o quadro quando não houve alteração', async () => {
    const cachedCards = [
      { ...toCard(rawCard({ id: 'card-cached', desc: `SEI ${PROCESS}` })), board: { id: 'board-1', name: 'Q' } },
    ];
    vi.mocked(cacheGet).mockImplementation(async (key: string) => {
      if (key === 'boardcards:board-1') return cachedCards as never;
      if (key === 'boardmeta:board-1') {
        return { dateLastActivity: '2026-12-28T10:00:00.000Z', fullSyncAt: Date.now() } as never;
      }
      if (key === 'lists:board-1') return [{ id: 'list-1', name: 'Lista', pos: 1 }] as never;
      if (key === 'labels:board-1') return [] as never;
      return null as never;
    });
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValue({
      id: 'board-1',
      name: 'Q',
      dateLastActivity: '2026-12-28T10:00:00.000Z',
    } as never);

    const repo = repository(client);
    const same = await repo.getBoardCards('board-1', true);
    expect(same).toEqual(cachedCards);
    expect(client.get).toHaveBeenCalledTimes(1);
    expect(client.get).toHaveBeenCalledWith('/boards/board-1', { fields: 'id,name,dateLastActivity' });

    // Quando dateLastActivity muda ou forceFull=true, busca o bundle completo.
    vi.mocked(client.get)
      .mockResolvedValueOnce({ id: 'board-1', name: 'Q', dateLastActivity: '2026-12-28T12:00:00.000Z' } as never)
      .mockResolvedValueOnce({
        id: 'board-1',
        name: 'Q',
        dateLastActivity: '2026-12-28T12:00:00.000Z',
        lists: [{ id: 'list-1', name: 'Lista', pos: 1 }],
        labels: [],
        cards: [rawCard({ id: 'card-new', desc: `SEI ${PROCESS}` })],
      } as never);

    const updated = await repo.getBoardCards('board-1', true, true, false);
    expect(updated[0]?.id).toBe('card-new');
    expect(client.get).toHaveBeenCalledTimes(3);

    vi.mocked(client.get).mockClear();
    vi.mocked(client.get).mockResolvedValueOnce({
      id: 'board-1',
      name: 'Q',
      dateLastActivity: '2026-12-28T12:00:00.000Z',
      lists: [{ id: 'list-1', name: 'Lista', pos: 1 }],
      labels: [],
      cards: [rawCard({ id: 'card-forced', desc: `SEI ${PROCESS}` })],
    } as never);
    const forced = await repo.getBoardCards('board-1', true, true, false, true);
    expect(forced[0]?.id).toBe('card-forced');
    expect(client.get).toHaveBeenCalledTimes(1);
  });

  it('usa batchGet para completar etiquetas de múltiplos quadros fora do cache', async () => {
    vi.mocked(cacheGet).mockResolvedValue(null as never);
    const client = fakeClient() as TrelloClient & { batchGet: ReturnType<typeof vi.fn> };
    client.batchGet = vi.fn().mockResolvedValue([
      { ok: true, status: 200, data: [{ id: 'l1', name: 'Alta', color: 'red' }] },
      { ok: true, status: 200, data: [{ id: 'l2', name: 'Baixa', color: 'green' }] },
    ]);
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/search') {
        return {
          cards: [
            rawCard({ id: 'c1', idBoard: 'b1', labels: [{ id: 'l1', name: '', color: null }] }),
            rawCard({ id: 'c2', idBoard: 'b2', labels: [{ id: 'l2', name: '', color: null }] }),
          ],
        } as never;
      }
      return [] as never;
    });

    const repo = repository(client);
    const result = await repo.searchCardsByName('teste');
    expect(result).toHaveLength(2);
    // Verifica diretamente através de getCard / getAllLinkedCards com applyBoardLabels
    vi.mocked(client.get).mockResolvedValueOnce({
      cards: [
        rawCard({ id: 'c1', idBoard: 'b1', desc: `SEI ${PROCESS}`, labels: [{ id: 'l1', name: '', color: null }] }),
        rawCard({ id: 'c2', idBoard: 'b2', desc: `SEI ${OTHER}`, labels: [{ id: 'l2', name: '', color: null }] }),
      ],
    } as never);
    const linked = await repo.getAllLinkedCards(false);
    expect(client.batchGet).toHaveBeenCalledTimes(1);
    expect(linked[0]?.labels[0]).toMatchObject({ name: 'Alta', color: 'red' });
    expect(linked[1]?.labels[0]).toMatchObject({ name: 'Baixa', color: 'green' });
  });

  it('retorna cache de quadro e vinculados sem consultar o Trello', async () => {
    const client = fakeClient();
    const cachedBoard = [{ id: 'card-b' }] as never;
    const cachedLinked = [{ id: 'card-l' }] as never;
    vi.mocked(cacheGet).mockImplementation(async (key: string) => {
      if (key === 'boardcards:board-1') return cachedBoard;
      if (key === 'all-linked') return cachedLinked;
      return null as never;
    });

    const repo = repository(client);
    expect(await repo.getCachedBoardCards('board-1')).toBe(cachedBoard);
    expect(await repo.getCachedAllLinkedCards()).toBe(cachedLinked);
    expect(client.get).not.toHaveBeenCalled();
  });
});

describe('normalização de cartão', () => {
  it('lê a contagem de anexos dos badges', () => {
    const card = toCard({ id: 'card-1', name: 'Cartão', desc: '', badges: { attachments: 2 } });
    expect(card.attachmentCount).toBe(2);
  });

  it('usa zero quando não há badges', () => {
    const card = toCard({ id: 'card-2', name: 'Cartão', desc: '' });
    expect(card.attachmentCount).toBe(0);
  });
});

describe('automações v2 no repositório', () => {
  it('evita disparar seiUpdated duas vezes para o mesmo ciclo e dispara em nova novidade', async () => {
    mocks.settings = { ...mocks.settings, defaultBoardId: 'board-1' };
    mocks.rules = [
      {
        id: 'rule-sei-idem',
        name: 'Comentar novidade SEI',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'seiUpdated' },
        actions: [{ type: 'addComment', text: 'Atualizado: {tipo} - {atribuido}' }],
      },
    ];
    catalogState.catalog = {
      [PROCESS]: {
        unread: true,
        unreadSince: 1000,
        processType: 'Licitação',
        assignee: 'ana.souza',
      },
    };

    const client = fakeClient();
    const card = rawCard({ id: 'card-1', desc: `SEI ${PROCESS}` });
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/search') return { cards: [card] };
      if (path === '/boards/board-1/cards') return [card];
      if (path.startsWith('/boards/')) return [];
      return card;
    });
    vi.mocked(client.post).mockResolvedValue({ id: 'act-1' });

    const repo = repository(client);
    const first = await repo.applySeiUpdateRules([PROCESS]);
    expect(first.applied).toBe(1);
    expect(client.post).toHaveBeenCalledTimes(1);
    expect(client.post).toHaveBeenCalledWith('/cards/card-1/actions/comments', {
      text: 'Atualizado: Licitação - ana.souza',
    });

    // Mesmo unreadSince: idempotência bloqueia novo disparo
    const second = await repo.applySeiUpdateRules([PROCESS]);
    expect(second.applied).toBe(0);
    expect(client.post).toHaveBeenCalledTimes(1);

    // Nova novidade (novo unreadSince): dispara novamente
    catalogState.catalog[PROCESS]!.unreadSince = 2000;
    const third = await repo.applySeiUpdateRules([PROCESS]);
    expect(third.applied).toBe(1);
    expect(client.post).toHaveBeenCalledTimes(2);
  });

  it('applyScheduledDueRules não faz HTTP sem regras ativas e aplica dueSoon/overdue com idempotência', async () => {
    const client = fakeClient();
    const repo = repository(client);
    expect(await repo.applyScheduledDueRules()).toEqual({ applied: 0 });
    expect(client.get).not.toHaveBeenCalled();

    const now = new Date(2026, 0, 10, 12, 0, 0);
    const soonDue = new Date(2026, 0, 11, 12, 0, 0).toISOString();
    const overdueDue = new Date(2026, 0, 8, 12, 0, 0).toISOString();
    mocks.rules = [
      {
        id: 'rule-soon',
        name: 'Vence logo',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'dueSoon', dueWithinDays: 2 },
        actions: [{ type: 'addLabel', labelId: 'lbl-soon' }],
      },
      {
        id: 'rule-over',
        name: 'Atrasado',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'overdue' },
        actions: [{ type: 'addLabel', labelId: 'lbl-over' }],
      },
    ];

    const soonCard = rawCard({ id: 'card-soon', desc: `SEI ${PROCESS}`, due: soonDue });
    const overCard = rawCard({ id: 'card-over', desc: `SEI ${OTHER}`, due: overdueDue });
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/boards/board-1/cards') return [soonCard, overCard];
      if (path === '/boards/board-1/lists') return [{ id: 'list-1', name: 'Lista' }];
      if (path === '/boards/board-1/labels') return [];
      if (path === '/cards/card-soon') {
        return { ...soonCard, labels: [{ id: 'lbl-soon', name: 'Logo', color: 'yellow' }] };
      }
      if (path === '/cards/card-over') {
        return { ...overCard, labels: [{ id: 'lbl-over', name: 'Atraso', color: 'red' }] };
      }
      return soonCard;
    });
    vi.mocked(client.post).mockResolvedValue({});

    const run1 = await repo.applyScheduledDueRules(now);
    expect(run1.applied).toBe(2);
    expect(client.post).toHaveBeenCalledWith('/cards/card-soon/idLabels', { value: 'lbl-soon' });
    expect(client.post).toHaveBeenCalledWith('/cards/card-over/idLabels', { value: 'lbl-over' });

    // Reexecução no mesmo ciclo não repete chamadas
    const run2 = await repo.applyScheduledDueRules(now);
    expect(run2.applied).toBe(0);
    expect(client.post).toHaveBeenCalledTimes(2);
  });

  it('detecta reopened, labelAdded, labelRemoved e checklistCompleted na reconciliação externa e registra execução automática', async () => {
    mocks.rules = [
      {
        id: 'r-reopen',
        name: 'Ao reabrir',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'reopened' },
        actions: [{ type: 'addComment', text: 'Reaberto' }],
      },
      {
        id: 'r-ladd',
        name: 'Ao adicionar etiqueta',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'labelAdded', triggerLabelId: 'lbl-a' },
        actions: [{ type: 'addComment', text: 'Etiqueta adicionada' }],
      },
      {
        id: 'r-lrem',
        name: 'Ao remover etiqueta',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'labelRemoved', triggerLabelId: 'lbl-b' },
        actions: [{ type: 'addComment', text: 'Etiqueta removida' }],
      },
      {
        id: 'r-chk',
        name: 'Checklist concluída',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'checklistCompleted' },
        actions: [{ type: 'addComment', text: 'Checklist pronta' }],
      },
    ];

    storeSnapshot([
      {
        id: 'card-1',
        idBoard: 'board-1',
        idList: 'list-1',
        dueComplete: true,
        name: 'Cartão',
        description: `SEI ${PROCESS}`,
        due: null,
        labels: [{ id: 'lbl-b' }],
        checklistItems: 2,
        checklistChecked: 1,
      },
    ]);

    const updated = rawCard({
      id: 'card-1',
      desc: `SEI ${PROCESS}`,
      dueComplete: false,
      labels: [{ id: 'lbl-a', name: 'A', color: 'green' }],
      badges: { checkItems: 2, checkItemsChecked: 2 },
    });

    const client = fakeClient();
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/boards/board-1/cards') return [updated];
      if (path === '/boards/board-1/lists') return [{ id: 'list-1', name: 'Lista' }];
      if (path === '/boards/board-1/labels') return [];
      return updated;
    });
    let seq = 0;
    vi.mocked(client.post).mockImplementation(async () => ({ id: `comment-${++seq}` }));
    vi.mocked(client.delete).mockResolvedValue({});

    const repo = repository(client);
    await repo.getBoardCards('board-1', true, true, true);

    expect(client.post).toHaveBeenCalledWith('/cards/card-1/actions/comments', { text: 'Reaberto' });
    expect(client.post).toHaveBeenCalledWith('/cards/card-1/actions/comments', {
      text: 'Etiqueta adicionada',
    });
    expect(client.post).toHaveBeenCalledWith('/cards/card-1/actions/comments', {
      text: 'Etiqueta removida',
    });
    expect(client.post).toHaveBeenCalledWith('/cards/card-1/actions/comments', {
      text: 'Checklist pronta',
    });
    expect(runState.runs).toHaveLength(1);
    expect(runState.runs[0]?.source).toBe('auto');

    // Desfaz execução automática removendo os 4 comentários
    const undone = await repo.undoRuleRun(runState.runs[0]?.id as string);
    expect(undone.reverted).toBe(4);
    expect(client.delete).toHaveBeenCalledTimes(4);
    expect(runState.runs).toHaveLength(0);
  });

  it('executa e desfaz moveToBoard, addMember/removeMember, createFollowUpCard (novo e clone) e archiveCard', async () => {
    mocks.rules = [
      {
        id: 'r-combo',
        name: 'Fluxo completo',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'completed' },
        actions: [
          { type: 'moveToBoard', targetBoardId: 'board-2', targetListId: 'list-2' },
          { type: 'addMember', memberId: 'm-add', memberName: 'Ana' },
          { type: 'removeMember', memberId: 'm-rem', memberName: 'Bob' },
          {
            type: 'createFollowUpCard',
            targetListId: 'list-2',
            text: 'Follow-up {titulo}',
            keepSeiLinks: true,
          },
          {
            type: 'createFollowUpCard',
            targetListId: 'list-2',
            text: 'Clone {titulo}',
            cloneCard: true,
            keepSeiLinks: false,
          },
        ],
      },
    ];

    const baseCard = rawCard({
      id: 'card-1',
      name: 'Processo Alpha',
      desc: `Detalhes\n\nSEI ${PROCESS}`,
      dueComplete: true,
      idMembers: ['m-rem'],
    });
    const movedCard = rawCard({
      id: 'card-1',
      name: 'Processo Alpha',
      desc: `Detalhes\n\nSEI ${PROCESS}`,
      idBoard: 'board-2',
      idList: 'list-2',
      dueComplete: true,
      idMembers: ['m-add'],
    });

    let currentCard: TrelloCardApi = { ...baseCard, idMembers: [...(baseCard.idMembers ?? [])] };
    const client = fakeClient();
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/boards/board-1/cards') return [baseCard];
      if (path === '/boards/board-1/lists') return [{ id: 'list-1', name: 'Lista 1' }];
      if (path === '/boards/board-1/labels') return [];
      if (path === '/cards/card-1') return currentCard;
      return currentCard;
    });
    vi.mocked(client.put).mockImplementation(async (path: string, body: unknown) => {
      if (path === '/cards/card-1') {
        const b = body as Record<string, unknown>;
        if (b.idBoard === 'board-2') currentCard = { ...movedCard, idMembers: [...(currentCard.idMembers ?? [])] };
        if (b.idBoard === 'board-1') {
          currentCard = {
            ...currentCard,
            idBoard: 'board-1',
            idList: (b.idList as string) ?? 'list-1',
          };
        }
      }
      return {};
    });
    vi.mocked(client.post).mockImplementation(async (path: string, body: unknown) => {
      if (path === '/cards') {
        const b = body as Record<string, unknown>;
        return { id: b.idCardSource ? 'clone-1' : 'follow-1' };
      }
      if (path === '/cards/card-1/idMembers') {
        const value = (body as { value: string }).value;
        currentCard = {
          ...currentCard,
          idMembers: Array.from(new Set([...(currentCard.idMembers ?? []), value])),
        };
      }
      return {};
    });
    vi.mocked(client.delete).mockImplementation(async (path: string) => {
      if (path.startsWith('/cards/card-1/idMembers/')) {
        const memberId = path.split('/').pop();
        currentCard = {
          ...currentCard,
          idMembers: (currentCard.idMembers ?? []).filter((id) => id !== memberId),
        };
      }
      return {};
    });

    const repo = repository(client);
    const applied = await repo.applyRuleNow('r-combo');
    expect(applied.applied).toBe(1);
    expect(client.post).toHaveBeenCalledWith('/cards/card-1/idMembers', { value: 'm-add' });
    expect(client.delete).toHaveBeenCalledWith('/cards/card-1/idMembers/m-rem');
    expect(client.put).toHaveBeenCalledWith(
      '/cards/card-1',
      expect.objectContaining({ idBoard: 'board-2', idList: 'list-2' }),
    );
    expect(client.post).toHaveBeenCalledWith(
      '/cards',
      expect.objectContaining({ name: 'Follow-up Processo Alpha', idList: 'list-2' }),
    );
    expect(client.post).toHaveBeenCalledWith(
      '/cards',
      expect.objectContaining({ idCardSource: 'card-1', idList: 'list-2', keepFromSource: 'all' }),
    );

    // Desfaz tudo (inclusive moveToBoard, membros e arquivamento dos cartões criados)
    const undone = await repo.undoRuleRun();
    expect(undone.reverted).toBe(5);
    expect(client.put).toHaveBeenCalledWith('/cards/card-1', {
      idBoard: 'board-1',
      idList: 'list-1',
    });
    expect(client.delete).toHaveBeenCalledWith('/cards/card-1/idMembers/m-add');
    expect(client.post).toHaveBeenCalledWith('/cards/card-1/idMembers', { value: 'm-rem' });
    expect(client.put).toHaveBeenCalledWith('/cards/follow-1', { closed: true });
    expect(client.put).toHaveBeenCalledWith('/cards/clone-1', { closed: true });

    // Teste específico de archiveCard + desfazer
    mocks.rules = [
      {
        id: 'r-arch',
        name: 'Arquivar concluído',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'completed' },
        actions: [{ type: 'archiveCard' }],
      },
    ];
    currentCard = baseCard;
    vi.mocked(client.put).mockClear();
    await repo.applyRuleNow('r-arch');
    expect(client.put).toHaveBeenCalledWith('/cards/card-1', { closed: true });
    const undoneArch = await repo.undoRuleRun();
    expect(undoneArch.reverted).toBe(1);
    expect(client.put).toHaveBeenCalledWith('/cards/card-1', { closed: false });
  });

  it('stopChain interrompe regras subsequentes na mesma cadeia', async () => {
    mocks.rules = [
      {
        id: 'r-stop',
        name: 'Primeira encerra',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'completed' },
        actions: [{ type: 'addComment', text: 'Primeira' }, { type: 'stopChain' }],
      },
      {
        id: 'r-next',
        name: 'Segunda não deve rodar',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'completed' },
        actions: [{ type: 'addComment', text: 'Segunda' }],
      },
    ];

    const card = rawCard({ id: 'card-1', desc: `SEI ${PROCESS}`, dueComplete: false });
    const done = rawCard({ id: 'card-1', desc: `SEI ${PROCESS}`, dueComplete: true });
    const client = fakeClient();
    let isDone = false;
    vi.mocked(client.get).mockImplementation(async () => (isDone ? done : card));
    vi.mocked(client.put).mockImplementation(async () => {
      isDone = true;
      return {};
    });
    vi.mocked(client.post).mockResolvedValue({ id: 'c1' });

    const repo = repository(client);
    await repo.updateCard('card-1', { dueComplete: true });

    expect(client.post).toHaveBeenCalledTimes(1);
    expect(client.post).toHaveBeenCalledWith('/cards/card-1/actions/comments', { text: 'Primeira' });
  });

  it('previewRuleNow retorna diff somente-leitura e testRuleOnCard explica cada condição', async () => {
    const ruleDef = {
      id: 'r-prev',
      name: 'Mover urgentes',
      enabled: true,
      boardId: 'board-1',
      requiresSeiLink: true,
      trigger: {
        type: 'enterList' as const,
        listId: 'list-1',
        labelIds: ['lbl-1'],
      },
      actions: [{ type: 'moveToList' as const, listId: 'list-2' }],
    };
    mocks.rules = [ruleDef];

    const matchingCard = rawCard({
      id: 'card-ok',
      name: 'Urgente 1',
      desc: `SEI ${PROCESS}`,
      idList: 'list-1',
      labels: [{ id: 'lbl-1', name: 'Urgente', color: 'red' }],
    });
    const skippedCard = rawCard({
      id: 'card-no',
      name: 'Normal',
      desc: `SEI ${OTHER}`,
      idList: 'list-1',
      labels: [],
    });

    const client = fakeClient();
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/members/me/boards') return [{ id: 'board-1', name: 'Quadro 1' }];
      if (path === '/boards/board-1/cards') return [matchingCard, skippedCard];
      if (path === '/boards/board-1/lists') {
        return [
          { id: 'list-1', name: 'Entrada' },
          { id: 'list-2', name: 'Análise' },
        ];
      }
      if (path === '/boards/board-1/labels') {
        return [{ id: 'lbl-1', name: 'Urgente', color: 'red' }];
      }
      if (path === '/cards/card-ok') return matchingCard;
      if (path === '/cards/card-no') return skippedCard;
      return matchingCard;
    });

    const repo = repository(client);
    const preview = await repo.previewRuleNow('r-prev');
    expect(preview.applied).toBe(1);
    expect(preview.total).toBe(2);
    expect(preview.items).toEqual([
      {
        cardId: 'card-ok',
        cardName: 'Urgente 1',
        listName: 'Lista',
        changes: ['Mover para "Análise"'],
      },
    ]);
    expect(client.put).not.toHaveBeenCalled();

    const testOk = await repo.testRuleOnCard(ruleDef, 'card-ok');
    expect(testOk.matched).toBe(true);
    expect(testOk.wouldChange).toBe(true);
    expect(testOk.changes).toEqual(['Mover para "Análise"']);

    const testNo = await repo.testRuleOnCard(ruleDef, 'card-no');
    expect(testNo.matched).toBe(false);
    expect(testNo.reasons.some((reason) => reason.id === 'labelIds' && !reason.passed)).toBe(true);
  });

  it('mantém cartão recém-criado em quadro secundário visível mesmo com /search vazio', async () => {
    const store = new Map<string, unknown>();
    const prevGet = vi.mocked(cacheGet).getMockImplementation();
    const prevSet = vi.mocked(cacheSet).getMockImplementation();
    vi.mocked(cacheGet).mockImplementation(async (key: string) =>
      store.has(key) ? (store.get(key) as never) : null,
    );
    vi.mocked(cacheSet).mockImplementation(async (key: string, value: unknown) => {
      store.set(key, value);
    });

    try {
      const createdRaw = rawCard({
        id: 'card-sec-1',
        name: 'Contrato Administrativo',
        desc: `SEI ${PROCESS}`,
        idBoard: 'board-2',
        idList: 'list-2',
      });
      const client = fakeClient();
      vi.mocked(client.post).mockResolvedValue(createdRaw);
      vi.mocked(client.get).mockImplementation(async (path: string) => {
        if (path === '/cards/card-sec-1') return createdRaw;
        if (path === '/search') return { cards: [] };
        if (path === '/boards/board-1/cards') return [];
        if (path === '/members/me/boards') return [{ id: 'board-1', name: 'Principal' }, { id: 'board-2', name: 'Secundário' }];
        if (path === '/boards/board-2/lists') return [{ id: 'list-2', name: 'Entrada' }];
        if (path === '/boards/board-1/lists') return [{ id: 'list-1', name: 'Lista' }];
        return [];
      });

      const repo = repository(client);
      const created = await repo.createCard({
        name: 'Contrato Administrativo',
        processNumber: PROCESS,
        boardId: 'board-2',
        listId: 'list-2',
      });
      expect(created.id).toBe('card-sec-1');

      const linked = await repo.getAllLinkedCards(true);
      expect(linked.some((card) => card.id === 'card-sec-1')).toBe(true);
    } finally {
      if (prevGet) vi.mocked(cacheGet).mockImplementation(prevGet);
      if (prevSet) vi.mocked(cacheSet).mockImplementation(prevSet);
    }
  });

  it('moveToPreviousList retorna para a lista de origem ou usa fallback quando não há histórico', async () => {
    mocks.rules = [
      {
        id: 'r-reopen',
        name: 'Reaberto volta para origem',
        enabled: true,
        boardId: 'board-1',
        requiresSeiLink: true,
        trigger: { type: 'reopened' },
        actions: [{ type: 'moveToPreviousList', listId: 'list-fallback' }],
      },
    ];

    const client = fakeClient();
    const state = rawCard({
      id: 'card-orig',
      idList: 'list-origem',
      dueComplete: true,
      desc: `SEI ${PROCESS}`,
    });
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/cards/card-orig') return { ...state };
      if (path === '/members/me/boards') return [{ id: 'board-1', name: 'Quadro' }];
      if (path === '/boards/board-1/lists') {
        return [
          { id: 'list-origem', name: 'Em análise' },
          { id: 'list-concluido', name: 'Concluído' },
          { id: 'list-fallback', name: 'Triagem' },
        ];
      }
      return [];
    });
    vi.mocked(client.put).mockImplementation(async (_path: string, body: unknown) => {
      const patch = body as Partial<TrelloCardApi>;
      Object.assign(state, patch);
      return { ...state };
    });

    const repo = repository(client);
    await repo.updateCard('card-orig', { idList: 'list-concluido' });
    expect(state.idList).toBe('list-concluido');

    await repo.updateCard('card-orig', { dueComplete: false });
    expect(state.idList).toBe('list-origem');

    // Sem histórico de lista anterior: usa a lista de fallback configurada.
    syncState.snapshot = {};
    state.dueComplete = true;
    await repo.updateCard('card-orig', { dueComplete: false });
    expect(state.idList).toBe('list-fallback');
  });

  it('dispara dueDateChanged, staleDays, seiAssigned e seiMarkerAdded', async () => {
    mocks.rules = [
      {
        id: 'r-due-changed',
        name: 'Prazo alterado',
        enabled: true,
        boardId: 'board-1',
        requiresSeiLink: true,
        trigger: { type: 'dueDateChanged' },
        actions: [{ type: 'addComment', text: 'Prazo mudou' }],
      },
      {
        id: 'r-stale',
        name: 'Parado há 7 dias',
        enabled: true,
        boardId: 'board-1',
        requiresSeiLink: true,
        trigger: { type: 'staleDays', staleDays: 7 },
        actions: [{ type: 'addComment', text: 'Cartão parado' }],
      },
      {
        id: 'r-assigned',
        name: 'Atribuição mudou',
        enabled: true,
        boardId: 'board-1',
        requiresSeiLink: true,
        trigger: { type: 'seiAssigned' },
        actions: [{ type: 'addComment', text: 'Nova atribuição' }],
      },
      {
        id: 'r-marker',
        name: 'Marcador adicionado',
        enabled: true,
        boardId: 'board-1',
        requiresSeiLink: true,
        trigger: { type: 'seiMarkerAdded' },
        actions: [{ type: 'addComment', text: 'Novo marcador' }],
      },
    ];

    const oldDate = new Date(Date.now() - 10 * 86_400_000).toISOString();
    const cardState = rawCard({
      id: 'card-meta',
      idList: 'list-1',
      desc: `SEI ${PROCESS}`,
      due: null,
      dateLastActivity: oldDate,
    });
    const client = fakeClient();
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/cards/card-meta') return { ...cardState };
      if (path === '/boards/board-1/cards') return [{ ...cardState }];
      if (path === '/search') return { cards: [{ ...cardState }] };
      if (path === '/members/me/boards') return [{ id: 'board-1', name: 'Quadro' }];
      if (path === '/boards/board-1/lists') return [{ id: 'list-1', name: 'Entrada' }];
      return [];
    });
    vi.mocked(client.put).mockImplementation(async (_path: string, body: unknown) => {
      Object.assign(cardState, body as Partial<TrelloCardApi>);
      return { ...cardState };
    });
    vi.mocked(client.post).mockResolvedValue({ id: 'comment-1' });

    const repo = repository(client);
    await repo.updateCard('card-meta', { due: '2027-01-10T12:00:00.000Z' });
    expect(client.post).toHaveBeenCalledWith('/cards/card-meta/actions/comments', {
      text: 'Prazo mudou',
    });

    await repo.applyScheduledDueRules();
    expect(client.post).toHaveBeenCalledWith('/cards/card-meta/actions/comments', {
      text: 'Cartão parado',
    });

    catalogState.catalog[PROCESS] = {
      unread: false,
      assignee: 'joao',
      markers: ['Urgente'],
    };
    await repo.applySeiMetadataRules({ assigned: [PROCESS], markers: [PROCESS] });
    expect(client.post).toHaveBeenCalledWith('/cards/card-meta/actions/comments', {
      text: 'Nova atribuição',
    });
    expect(client.post).toHaveBeenCalledWith('/cards/card-meta/actions/comments', {
      text: 'Novo marcador',
    });
  });

  it('dispara attachmentAdded, checklistItemCompleted, processLinked e processUnlinked nas ações locais', async () => {
    mocks.rules = [
      {
        id: 'r-attach',
        name: 'Novo anexo',
        enabled: true,
        boardId: 'board-1',
        requiresSeiLink: true,
        trigger: { type: 'attachmentAdded' },
        actions: [{ type: 'addComment', text: 'Anexo recebido' }],
      },
      {
        id: 'r-item',
        name: 'Item parecer',
        enabled: true,
        boardId: 'board-1',
        requiresSeiLink: true,
        trigger: { type: 'checklistItemCompleted', checkItemText: 'Parecer' },
        actions: [{ type: 'addComment', text: 'Parecer concluído' }],
      },
      {
        id: 'r-chk-all',
        name: 'Checklist completa',
        enabled: true,
        boardId: 'board-1',
        requiresSeiLink: true,
        trigger: { type: 'checklistCompleted' },
        actions: [{ type: 'addComment', text: 'Checklist 100%' }],
      },
      {
        id: 'r-link',
        name: 'Processo vinculado',
        enabled: true,
        boardId: 'board-1',
        requiresSeiLink: true,
        trigger: { type: 'processLinked' },
        actions: [{ type: 'addComment', text: 'Vinculado ao SEI' }],
      },
      {
        id: 'r-unlink',
        name: 'Processo desvinculado',
        enabled: true,
        boardId: 'board-1',
        requiresSeiLink: true,
        trigger: { type: 'processUnlinked' },
        actions: [{ type: 'addComment', text: 'Desvinculado do SEI' }],
      },
    ];

    const state = rawCard({
      id: 'card-local',
      idList: 'list-1',
      desc: '',
      badges: { checkItems: 1, checkItemsChecked: 0, attachments: 0 },
    });

    const client = fakeClient();
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/cards/card-local') return { ...state };
      if (path === '/boards/board-1/lists') return [{ id: 'list-1', name: 'Entrada' }];
      return [];
    });
    vi.mocked(client.put).mockImplementation(async (path: string, body: unknown) => {
      if (path === '/cards/card-local') {
        Object.assign(state, body as Partial<TrelloCardApi>);
        return { ...state };
      }
      if (path === '/cards/card-local/checkItem/item-1') {
        state.badges = { ...(state.badges ?? {}), checkItems: 1, checkItemsChecked: 1 };
        return { id: 'item-1', name: 'Parecer técnico' };
      }
      return {};
    });
    vi.mocked(client.post).mockImplementation(async (path: string) => {
      if (path === '/cards/card-local/attachments') {
        state.badges = { ...(state.badges ?? {}), attachments: 1 };
        return { id: 'att-1', name: 'Anexo', url: 'https://example.com' };
      }
      return { id: 'comment-local' };
    });

    const repo = repository(client);
    await repo.linkCards(['card-local'], PROCESS);
    expect(client.post).toHaveBeenCalledWith('/cards/card-local/actions/comments', {
      text: 'Vinculado ao SEI',
    });

    await repo.addAttachmentUrl('card-local', 'https://example.com', 'Doc');
    expect(client.post).toHaveBeenCalledWith('/cards/card-local/actions/comments', {
      text: 'Anexo recebido',
    });

    await repo.updateCheckItem('card-local', 'item-1', {
      state: 'complete',
      itemName: 'Parecer técnico',
    });
    expect(firedState.keys.has('checkitem:card-local|item-1')).toBe(true);
    expect(client.post).toHaveBeenCalledWith('/cards/card-local/actions/comments', {
      text: 'Parecer concluído',
    });
    expect(client.post).toHaveBeenCalledWith('/cards/card-local/actions/comments', {
      text: 'Checklist 100%',
    });

    await repo.unlinkCard('card-local', PROCESS);
    expect(client.post).toHaveBeenCalledWith('/cards/card-local/actions/comments', {
      text: 'Desvinculado do SEI',
    });
  });

  it('detecta memberAdded, memberRemoved, attachmentAdded, processLinked, processUnlinked e checklistItemCompleted idempotente na sync remota', async () => {
    mocks.rules = [
      {
        id: 'r-madd',
        name: 'Membro adicionado',
        enabled: true,
        boardId: 'board-1',
        requiresSeiLink: false,
        trigger: { type: 'memberAdded', triggerMemberId: 'm-new' },
        actions: [{ type: 'addComment', text: 'Entrou m-new' }],
      },
      {
        id: 'r-mrem',
        name: 'Membro removido',
        enabled: true,
        boardId: 'board-1',
        requiresSeiLink: false,
        trigger: { type: 'memberRemoved', triggerMemberId: 'm-old' },
        actions: [{ type: 'addComment', text: 'Saiu m-old' }],
      },
      {
        id: 'r-att-rem',
        name: 'Anexo remoto',
        enabled: true,
        boardId: 'board-1',
        requiresSeiLink: false,
        trigger: { type: 'attachmentAdded' },
        actions: [{ type: 'addComment', text: 'Anexo remoto' }],
      },
      {
        id: 'r-link-rem',
        name: 'Vínculo remoto',
        enabled: true,
        boardId: 'board-1',
        requiresSeiLink: false,
        trigger: { type: 'processLinked' },
        actions: [{ type: 'addComment', text: 'Vínculo remoto' }],
      },
      {
        id: 'r-unlink-rem',
        name: 'Desvínculo remoto',
        enabled: true,
        boardId: 'board-1',
        requiresSeiLink: true,
        trigger: { type: 'processUnlinked' },
        actions: [{ type: 'addComment', text: 'Desvínculo remoto' }],
      },
      {
        id: 'r-item-rem',
        name: 'Item remoto',
        enabled: true,
        boardId: 'board-1',
        requiresSeiLink: false,
        trigger: { type: 'checklistItemCompleted', checkItemText: 'Assinatura' },
        actions: [{ type: 'addComment', text: 'Assinatura feita' }],
      },
    ];

    const secondProcess = '00002.000002/2026-02';
    storeSnapshot([
      {
        id: 'card-rem',
        idBoard: 'board-1',
        idList: 'list-1',
        dueComplete: false,
        name: 'Remoto',
        description: `SEI ${PROCESS}`,
        due: null,
        labels: [],
        idMembers: ['m-old'],
        attachmentCount: 0,
        links: [PROCESS],
        checklistItems: 2,
        checklistChecked: 0,
      },
    ]);

    const updated = rawCard({
      id: 'card-rem',
      idList: 'list-1',
      desc: `SEI ${secondProcess}`,
      idMembers: ['m-new'],
      badges: { attachments: 1, checkItems: 2, checkItemsChecked: 1 },
    });

    const client = fakeClient();
    let checklistCalls = 0;
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/boards/board-1/cards') return [updated];
      if (path === '/boards/board-1/lists') return [{ id: 'list-1', name: 'Entrada' }];
      if (path === '/cards/card-rem/checklists') {
        checklistCalls += 1;
        return [
          {
            id: 'cl-1',
            name: 'Fluxo',
            checkItems: [
              { id: 'ci-1', name: 'Assinatura da chefia', state: 'complete' },
              { id: 'ci-2', name: 'Publicação', state: 'incomplete' },
            ],
          },
        ];
      }
      return updated;
    });
    vi.mocked(client.post).mockResolvedValue({ id: 'comment-rem' });

    const repo = repository(client);
    await repo.getBoardCards('board-1', true, true, true);

    expect(checklistCalls).toBe(1);
    expect(client.post).toHaveBeenCalledWith('/cards/card-rem/actions/comments', { text: 'Entrou m-new' });
    expect(client.post).toHaveBeenCalledWith('/cards/card-rem/actions/comments', { text: 'Saiu m-old' });
    expect(client.post).toHaveBeenCalledWith('/cards/card-rem/actions/comments', { text: 'Anexo remoto' });
    expect(client.post).toHaveBeenCalledWith('/cards/card-rem/actions/comments', { text: 'Vínculo remoto' });
    expect(client.post).toHaveBeenCalledWith('/cards/card-rem/actions/comments', { text: 'Desvínculo remoto' });
    expect(client.post).toHaveBeenCalledWith('/cards/card-rem/actions/comments', { text: 'Assinatura feita' });

    // Nova sync com o mesmo item já marcado não deve re-disparar checklistItemCompleted
    const updated2 = rawCard({
      id: 'card-rem',
      idList: 'list-1',
      desc: `SEI ${secondProcess}`,
      idMembers: ['m-new'],
      badges: { attachments: 1, checkItems: 2, checkItemsChecked: 2 },
    });
    vi.mocked(client.get).mockImplementation(async (path: string) => {
      if (path === '/boards/board-1/cards') return [updated2];
      if (path === '/boards/board-1/lists') return [{ id: 'list-1', name: 'Entrada' }];
      if (path === '/cards/card-rem/checklists') {
        checklistCalls += 1;
        return [
          {
            id: 'cl-1',
            name: 'Fluxo',
            checkItems: [
              { id: 'ci-1', name: 'Assinatura da chefia', state: 'complete' },
              { id: 'ci-2', name: 'Publicação', state: 'complete' },
            ],
          },
        ];
      }
      return updated2;
    });
    vi.mocked(client.post).mockClear();
    await repo.getBoardCards('board-1', true, true, true);
    expect(checklistCalls).toBe(2);
    expect(client.post).not.toHaveBeenCalledWith('/cards/card-rem/actions/comments', {
      text: 'Assinatura feita',
    });
  });
});
