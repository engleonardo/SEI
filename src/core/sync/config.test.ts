import { beforeEach, describe, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';
import { CONFIG_BOARD_NAME, pushConfigNow, queueConfigSync, syncConfig } from './config';
import { listChecklistTemplates, saveChecklistTemplate } from '../storage/checklist-templates';
import { getSettings, saveSettings } from '../storage/settings';
import { getRules, saveRules } from '../storage/rules';

const trello = vi.hoisted(() => ({
  boards: [] as Array<{ id: string; name: string }>,
  lists: [] as Array<{ id: string; name: string; boardId: string }>,
  cards: [] as Array<{ id: string; name: string; desc: string; idList: string; boardId: string }>,
  sequence: 0,
}));

vi.mock('../auth/credentials', () => ({
  loadTrelloCredentials: async () => ({ key: 'key', token: 'token' }),
}));

vi.mock('../trello/client', () => ({
  TrelloClient: class {
    async get<T>(path: string): Promise<T> {
      if (path === '/members/me/boards') return [...trello.boards] as T;
      const lists = path.match(/^\/boards\/([^/]+)\/lists$/);
      if (lists) {
        return trello.lists.filter((item) => item.boardId === lists[1]) as T;
      }
      const cards = path.match(/^\/boards\/([^/]+)\/cards$/);
      if (cards) {
        return trello.cards.filter((item) => item.boardId === cards[1]) as T;
      }
      throw new Error(`GET inesperado: ${path}`);
    }

    async post<T>(path: string, body: Record<string, unknown>): Promise<T> {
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

    async put<T>(): Promise<T> {
      return undefined as T;
    }

    async delete(path: string): Promise<void> {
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
  await browser.storage.local.clear();
  trello.boards = [];
  trello.lists = [];
  trello.cards = [];
  trello.sequence = 0;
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
});
