import { beforeEach, describe, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';
import {
  CONFIG_BOARD_NAME,
  cancelConfigSync,
  pushConfigNow,
  queueConfigSync,
  queueSeenSync,
  syncConfig,
} from './config';
import { listChecklistTemplates, saveChecklistTemplate } from '../storage/checklist-templates';
import { getSeenProcesses, mergeSeenProcesses, upsertProcessRecords } from '../storage/processes';
import { getSettings, saveSettings } from '../storage/settings';
import { getRules, saveRules } from '../storage/rules';

const trello = vi.hoisted(() => ({
  boards: [] as Array<{ id: string; name: string }>,
  lists: [] as Array<{ id: string; name: string; boardId: string }>,
  cards: [] as Array<{ id: string; name: string; desc: string; idList: string; boardId: string }>,
  sequence: 0,
  ops: [] as string[],
  failOnPut: false,
  failOnPost: false,
}));

vi.mock('../auth/credentials', () => ({
  loadTrelloCredentials: async () => ({ key: 'key', token: 'token' }),
  refreshTrelloCredentials: async () => false,
}));

vi.mock('../trello/client', () => ({
  TrelloClient: class {
    async get<T>(path: string): Promise<T> {
      trello.ops.push(`GET ${path}`);
      if (path === '/members/me/boards') return [...trello.boards] as T;
      const board = path.match(/^\/boards\/([^/]+)$/);
      if (board) {
        const found = trello.boards.find((item) => item.id === board[1]);
        if (!found) throw new Error('404');
        return { ...found } as T;
      }
      const list = path.match(/^\/lists\/([^/]+)$/);
      if (list) {
        const found = trello.lists.find((item) => item.id === list[1]);
        if (!found) throw new Error('404');
        return { id: found.id, name: found.name } as T;
      }
      const lists = path.match(/^\/boards\/([^/]+)\/lists$/);
      if (lists) {
        return trello.lists.filter((item) => item.boardId === lists[1]) as T;
      }
      const cards = path.match(/^\/boards\/([^/]+)\/cards$/);
      if (cards) {
        return trello.cards
          .filter((item) => item.boardId === cards[1])
          .map((item) => ({ ...item })) as T;
      }
      throw new Error(`GET inesperado: ${path}`);
    }

    async post<T>(path: string, body: Record<string, unknown>): Promise<T> {
      trello.ops.push(`POST ${path}`);
      if (trello.failOnPost) throw new Error('falha no POST');
      if (path === '/boards') {
        const board = { id: 'board-1', name: String(body.name) };
        trello.boards.push(board);
        return board as T;
      }
      if (/^\/boards\/[^/]+\/lists$/.test(path)) {
        const list = {
          id: 'list-config',
          name: String(body.name),
          boardId: 'board-1',
        };
        trello.lists.push(list);
        return list as T;
      }
      if (path === '/cards') {
        trello.sequence += 1;
        const card = {
          id: `card-${trello.sequence}`,
          name: String(body.name),
          desc: String(body.desc),
          idList: String(body.idList),
          boardId: 'board-1',
        };
        trello.cards.push(card);
        return card as T;
      }
      throw new Error(`POST inesperado: ${path}`);
    }

    async put<T>(path: string, body: Record<string, unknown>): Promise<T> {
      trello.ops.push(`PUT ${path}`);
      if (trello.failOnPut) throw new Error('falha no PUT');
      const card = path.match(/^\/cards\/([^/]+)$/);
      if (card) {
        const found = trello.cards.find((item) => item.id === card[1]);
        if (!found) throw new Error('404');
        if (typeof body.name === 'string') found.name = body.name;
        if (typeof body.desc === 'string') found.desc = body.desc;
        return { ...found } as T;
      }
      const board = path.match(/^\/boards\/([^/]+)$/);
      if (board) {
        const found = trello.boards.find((item) => item.id === board[1]);
        if (!found) throw new Error('404');
        if (typeof body.name === 'string') found.name = body.name;
        return { ...found } as T;
      }
      return undefined as T;
    }

    async delete(path: string): Promise<void> {
      trello.ops.push(`DELETE ${path}`);
      const card = path.match(/^\/cards\/([^/]+)$/);
      if (card) {
        trello.cards = trello.cards.filter((item) => item.id !== card[1]);
        return;
      }
      throw new Error(`DELETE inesperado: ${path}`);
    }
  },
}));

beforeEach(async () => {
  cancelConfigSync();
  await browser.storage.local.clear();
  trello.boards = [];
  trello.lists = [];
  trello.cards = [];
  trello.sequence = 0;
  trello.ops = [];
  trello.failOnPut = false;
  trello.failOnPost = false;
});

describe('sincronização de configurações', () => {
  it('envia o destino para o quadro de configuração e recupera em outro navegador', async () => {
    await saveSettings({
      defaultBoardId: 'board-x',
      defaultBoardName: 'Quadro X',
      defaultListId: 'list-x',
      defaultListName: 'Lista X',
    });

    await pushConfigNow();

    const remote = trello.cards.map((card) => card.desc).join('');
    expect(remote).toContain('"defaultListId":"list-x"');
    expect(remote).toContain('"defaultListName":"Lista X"');

    // Outro navegador: storage local vazio, mesmo quadro de configuração no Trello.
    await browser.storage.local.clear();
    await syncConfig({ force: true });

    const settings = await getSettings();
    expect(settings.defaultBoardId).toBe('board-x');
    expect(settings.defaultListId).toBe('list-x');
    expect(settings.defaultListName).toBe('Lista X');
  });

  it('envia o destino imediatamente ao salvar, sem esperar o debounce', async () => {
    await saveSettings({
      defaultBoardId: 'board-y',
      defaultBoardName: 'Quadro Y',
      defaultListId: 'list-y',
      defaultListName: 'Lista Y',
    });

    queueConfigSync({ immediate: true });

    await vi.waitFor(() => {
      const remote = trello.cards.map((card) => card.desc).join('');
      expect(remote).toContain('"defaultListId":"list-y"');
    });
  });

  it('preserva modelos locais ao puxar configuração antiga sem o campo templates', async () => {
    await saveChecklistTemplate({ name: 'Judicial', items: ['Ler os autos'] });
    trello.boards.push({ id: 'board-1', name: CONFIG_BOARD_NAME });
    trello.lists.push({ id: 'list-config', name: 'config', boardId: 'board-1' });
    trello.cards.push({
      id: 'card-1',
      name: 'config:0',
      desc: JSON.stringify({
        v: 1,
        updatedAt: Date.now() + 10_000,
        rules: [],
        settings: {
          defaultBoardId: 'board-remoto',
          defaultBoardName: 'Quadro remoto',
          defaultListId: 'list-remota',
          defaultListName: 'Lista remota',
        },
      }),
      idList: 'list-config',
      boardId: 'board-1',
    });

    await syncConfig({ force: true });

    const settings = await getSettings();
    expect(settings.defaultListId).toBe('list-remota');
    const templates = await listChecklistTemplates();
    expect(templates.some((template) => template.name === 'Judicial')).toBe(true);
  });

  it('preserva regras locais ao puxar configuração sem o campo rules', async () => {
    await saveRules([
      {
        id: 'rule-local',
        name: 'Regra local',
        enabled: true,
        boardId: 'board-1',
        trigger: { type: 'completed' },
        actions: [{ type: 'moveToTop' }],
        requiresSeiLink: true,
      },
    ]);
    trello.boards.push({ id: 'board-1', name: CONFIG_BOARD_NAME });
    trello.lists.push({ id: 'list-config', name: 'config', boardId: 'board-1' });
    trello.cards.push({
      id: 'card-1',
      name: 'config:0',
      desc: JSON.stringify({
        v: 1,
        updatedAt: Date.now() + 10_000,
        settings: { defaultBoardId: 'board-remoto' },
      }),
      idList: 'list-config',
      boardId: 'board-1',
    });

    await syncConfig({ force: true });

    const rules = await getRules();
    expect(rules.some((rule) => rule.id === 'rule-local')).toBe(true);
  });

  it('não apaga modelos e regras do remoto no primeiro push de um navegador novo', async () => {
    trello.boards.push({ id: 'board-1', name: CONFIG_BOARD_NAME });
    trello.lists.push({ id: 'list-config', name: 'config', boardId: 'board-1' });
    trello.cards.push({
      id: 'card-1',
      name: 'config:0',
      desc: JSON.stringify({
        v: 1,
        updatedAt: Date.now() - 10_000,
        rules: [
          {
            id: 'rule-remote',
            name: 'Regra da conta',
            enabled: true,
            boardId: 'board-x',
            trigger: { type: 'completed' },
            actions: [{ type: 'moveToTop' }],
          },
        ],
        settings: {
          defaultBoardId: 'board-remoto',
          defaultListId: 'list-remota',
          defaultBoardName: 'Quadro remoto',
          defaultListName: 'Lista remota',
        },
        templates: [{ id: 'tpl-1', name: 'Análise', items: ['Ler os autos'], updatedAt: 1 }],
      }),
      idList: 'list-config',
      boardId: 'board-1',
    });

    // Navegador novo: storage local vazio, mas o usuário já escolheu um destino.
    await browser.storage.local.clear();
    await saveSettings({
      defaultBoardId: 'board-local',
      defaultBoardName: 'Quadro local',
      defaultListId: 'list-local',
      defaultListName: 'Lista local',
    });

    await pushConfigNow();

    const remote = JSON.parse(trello.cards.map((card) => card.desc).join('')) as {
      rules: Array<{ id: string }>;
      templates: Array<{ id: string }>;
      settings: { defaultBoardId?: string };
    };
    expect(remote.rules.some((rule) => rule.id === 'rule-remote')).toBe(true);
    expect(remote.templates.some((template) => template.id === 'tpl-1')).toBe(true);
    expect(remote.settings.defaultBoardId).toBe('board-local');

    expect((await listChecklistTemplates()).some((template) => template.id === 'tpl-1')).toBe(true);
    expect((await getRules()).some((rule) => rule.id === 'rule-remote')).toBe(true);
  });

  it('recupera modelos ausentes quando a regra já aponta para eles', async () => {
    await saveRules([
      {
        id: 'rule-checklist',
        name: 'Aplica checklist',
        enabled: true,
        boardId: 'board-x',
        trigger: { type: 'completed' },
        actions: [{ type: 'applyChecklist', templateId: 'tpl-1', templateName: 'Análise' }],
      },
    ]);
    trello.boards.push({ id: 'board-1', name: CONFIG_BOARD_NAME });
    trello.lists.push({ id: 'list-config', name: 'config', boardId: 'board-1' });
    trello.cards.push({
      id: 'card-1',
      name: 'config:0',
      desc: JSON.stringify({
        v: 1,
        updatedAt: 0,
        rules: [],
        settings: {},
        templates: [{ id: 'tpl-1', name: 'Análise', items: ['Ler os autos'], updatedAt: 1 }],
      }),
      idList: 'list-config',
      boardId: 'board-1',
    });

    await syncConfig({ force: true });

    expect((await listChecklistTemplates()).some((template) => template.id === 'tpl-1')).toBe(true);
  });

  it('atualiza config:0 in-place via PUT sem deletar o cartão existente', async () => {
    await saveSettings({
      defaultBoardId: 'board-a',
      defaultBoardName: 'Quadro A',
      defaultListId: 'list-a',
      defaultListName: 'Lista A',
    });
    await pushConfigNow();

    const firstId = trello.cards[0]!.id;
    trello.ops = [];

    await saveSettings({ defaultListId: 'list-b', defaultListName: 'Lista B' });
    await pushConfigNow();

    expect(trello.cards).toHaveLength(1);
    expect(trello.cards[0]!.id).toBe(firstId);
    expect(trello.cards[0]!.desc).toContain('"defaultListId":"list-b"');
    expect(trello.ops.some((op) => op === `PUT /cards/${firstId}`)).toBe(true);
    expect(trello.ops.some((op) => op.startsWith('DELETE '))).toBe(false);
  });

  it('atualiza config:0 antes de deletar chunks excedentes quando o payload diminui', async () => {
    const items = Array.from({ length: 30 }, (_, index) => `item-${index}-${'x'.repeat(450)}`);
    await saveChecklistTemplate({ name: 'Grande', items });
    await pushConfigNow();

    expect(trello.cards.filter((card) => card.name.startsWith('config:')).length).toBeGreaterThan(1);
    trello.ops = [];

    await browser.storage.local.remove('sei-flow:checklist-templates:v1');
    await saveSettings({ defaultBoardId: 'b1', defaultListId: 'l1' });
    await pushConfigNow();

    const putIdx = trello.ops.findIndex((op) => op.startsWith('PUT /cards/'));
    const delIdx = trello.ops.findIndex((op) => op.startsWith('DELETE /cards/'));
    expect(putIdx).toBeGreaterThanOrEqual(0);
    expect(delIdx).toBeGreaterThan(putIdx);
    expect(trello.cards.filter((card) => card.name.startsWith('config:'))).toHaveLength(1);
  });

  it('preserva os cartões config:* existentes se o PUT falhar', async () => {
    await saveSettings({ defaultBoardId: 'b-ok', defaultListId: 'l-ok' });
    await pushConfigNow();
    const snapshotBefore = trello.cards.map((card) => ({ ...card }));

    await saveSettings({ defaultListId: 'l-novo' });
    trello.failOnPut = true;

    await expect(pushConfigNow()).rejects.toThrow('falha no PUT');
    expect(trello.cards).toEqual(snapshotBefore);
  });

  it('sincroniza processos vistos em seen:0 sem alterar config:0 nem config.updatedAt e mescla seen legado', async () => {
    const originalUpdatedAt = Date.now() - 5_000;
    const seenAt = Date.now();
    trello.boards.push({ id: 'board-1', name: CONFIG_BOARD_NAME });
    trello.lists.push({ id: 'list-config', name: 'config', boardId: 'board-1' });
    trello.cards.push({
      id: 'card-cfg',
      name: 'config:0',
      desc: JSON.stringify({
        v: 1,
        updatedAt: originalUpdatedAt,
        rules: [],
        settings: { defaultBoardId: 'b-1', defaultListId: 'l-1' },
        seen: { '11111.111111/2024-11': originalUpdatedAt },
      }),
      idList: 'list-config',
      boardId: 'board-1',
    });

    await syncConfig({ force: true });
    expect((await getSeenProcesses())['11111.111111/2024-11']).toBe(originalUpdatedAt);

    await mergeSeenProcesses({ '22222.222222/2025-12': seenAt });
    trello.ops = [];
    queueSeenSync();

    await vi.waitFor(
      () => {
        expect(trello.cards.some((card) => card.name === 'seen:0')).toBe(true);
      },
      { timeout: 3_000 },
    );

    const configCard = trello.cards.find((card) => card.name === 'config:0')!;
    expect(JSON.parse(configCard.desc).updatedAt).toBe(originalUpdatedAt);
    expect(trello.ops.some((op) => op === 'PUT /cards/card-cfg')).toBe(false);

    // Outro navegador sem mudança em config.updatedAt recebe os processos vistos.
    await browser.storage.local.clear();
    await upsertProcessRecords([{ number: '22222.222222/2025-12', unread: true }]);
    await syncConfig({ force: true });

    const syncedSeen = await getSeenProcesses();
    expect(syncedSeen['11111.111111/2024-11']).toBe(originalUpdatedAt);
    expect(syncedSeen['22222.222222/2025-12']).toBe(seenAt);
  });

  it('grava schema v: 2 e preserva campos desconhecidos vindos de versões futuras', async () => {
    const oldUpdatedAt = Date.now() - 5_000;
    trello.boards.push({ id: 'board-1', name: CONFIG_BOARD_NAME });
    trello.lists.push({ id: 'list-config', name: 'config', boardId: 'board-1' });
    trello.cards.push({
      id: 'card-cfg',
      name: 'config:0',
      desc: JSON.stringify({
        v: 3,
        updatedAt: oldUpdatedAt,
        rules: [],
        settings: { defaultBoardId: 'b-1', defaultListId: 'l-1' },
        futureFlag: { nested: true },
      }),
      idList: 'list-config',
      boardId: 'board-1',
    });

    await syncConfig({ force: true });
    await saveSettings({ defaultListId: 'l-2' });
    await pushConfigNow();

    const configCard = trello.cards.find((card) => card.name === 'config:0')!;
    const parsed = JSON.parse(configCard.desc) as Record<string, unknown>;
    expect(parsed.v).toBe(2);
    expect(parsed.futureFlag).toEqual({ nested: true });
    expect((parsed.settings as Record<string, unknown>).defaultListId).toBe('l-2');
  });
});
