import { describe, expect, it } from 'vitest';
import type { TrelloCard } from '../../core/domain/types';
import type { ProcessCatalog } from '../../core/storage/processes';
import {
  DEFAULT_FILTERS,
  activeFilterCount,
  cardsToCsv,
  dueBucket,
  groupCards,
  loadFilters,
  matchesFilters,
  processTypesFor,
  type DashboardFilters,
} from './model';

const PROCESS = '11111.111111/2024-11';
const OTHER = '22222.222222/2025-12';
const now = Date.now();

function card(overrides: Partial<TrelloCard> = {}): TrelloCard {
  return {
    id: 'card-1',
    name: 'Revisar contrato',
    desc: `SEI ${PROCESS}`,
    description: 'Descrição',
    shortUrl: 'https://trello.com/c/1',
    start: null,
    due: new Date(now + 86_400_000).toISOString(),
    dueComplete: false,
    idBoard: 'board-1',
    idList: 'list-1',
    idChecklists: [],
    idMembers: [],
    labels: [{ id: 'label-1', name: 'Urgente', color: 'red' }],
    board: { id: 'board-1', name: 'Contratos' },
    list: { id: 'list-1', name: 'Em análise' },
    links: [PROCESS],
    hasChecklist: false,
    lastActivity: new Date(now - 60_000).toISOString(),
    ...overrides,
  };
}

const catalog: ProcessCatalog = {
  [PROCESS]: {
    number: PROCESS,
    specification: 'Aquisição de material',
    processType: 'Processo Administrativo',
    url: 'http://sei.test/1',
    origin: 'http://sei.test',
    unread: true,
    updatedAt: now,
  },
  [OTHER]: {
    number: OTHER,
    specification: 'Contratação de limpeza',
    processType: 'Processo de Contratação',
    url: 'http://sei.test/2',
    origin: 'http://sei.test',
    unread: false,
    updatedAt: now,
  },
};

function filters(overrides: Partial<DashboardFilters> = {}): DashboardFilters {
  return { ...DEFAULT_FILTERS, ...overrides };
}

describe('modelo do dashboard', () => {
  it('calcula buckets de prazo', () => {
    expect(dueBucket(card())).toBe('soon');
    expect(dueBucket(card({ due: new Date(now - 86_400_000).toISOString() }))).toBe('overdue');
    expect(dueBucket(card({ due: null }))).toBe('none');
    expect(dueBucket(card({ due: new Date(now - 86_400_000).toISOString(), dueComplete: true }))).toBe(
      'done',
    );
  });

  it('filtra por etiqueta, tipo de processo e novidade no SEI', () => {
    const other = card({
      id: 'card-2',
      name: 'Publicar edital',
      links: [OTHER],
      labels: [],
      due: new Date(now - 4 * 86_400_000).toISOString(),
      lastActivity: new Date(now - 10 * 86_400_000).toISOString(),
    });

    expect(matchesFilters(card(), filters({ labelIds: ['label-1'] }), catalog, 0)).toBe(true);
    expect(matchesFilters(other, filters({ labelIds: ['label-1'] }), catalog, 0)).toBe(false);
    expect(
      matchesFilters(other, filters({ processType: 'Processo de Contratação' }), catalog, 0),
    ).toBe(true);
    expect(matchesFilters(card(), filters({ processUpdate: 'unread' }), catalog, 0)).toBe(true);
    expect(matchesFilters(other, filters({ processUpdate: 'unread' }), catalog, 0)).toBe(false);
    expect(matchesFilters(other, filters({ activity: '7d' }), catalog, 0)).toBe(false);
    expect(matchesFilters(card(), filters({ activity: 'sinceVisit' }), catalog, now - 120_000)).toBe(
      true,
    );
  });

  it('filtra concluídos pelo estado do cartão', () => {
    const done = card({ due: new Date(now - 86_400_000).toISOString(), dueComplete: true });
    expect(matchesFilters(done, filters({ due: 'complete' }), catalog, 0)).toBe(true);
    expect(matchesFilters(card({ dueComplete: false }), filters({ due: 'complete' }), catalog, 0)).toBe(
      false,
    );
  });

  it('agrupa por tipo de processo e etiqueta', () => {
    const other = card({ id: 'card-2', links: [OTHER], labels: [], name: 'Publicar edital' });
    const byType = groupCards([card(), other], 'type', 'name', catalog);
    expect(byType.map((group) => group.title)).toEqual([
      'Processo Administrativo',
      'Processo de Contratação',
    ]);
    expect(byType[0]?.cards[0]?.name).toBe('Revisar contrato');

    const byLabel = groupCards([card(), other], 'label', 'name', catalog);
    expect(byLabel.map((group) => group.title)).toEqual(['Sem etiqueta', 'Urgente']);
  });

  it('ordena por nome, lista, etiqueta e tipo', () => {
    const beta = card({
      id: 'c-beta',
      name: 'Beta',
      labels: [{ id: 'label-ur', name: 'Urgente', color: 'red' }],
      links: [PROCESS],
      list: { id: 'list-z', name: 'Zeta' },
    });
    const alfa = card({
      id: 'c-alfa',
      name: 'Alfa',
      labels: [],
      links: [OTHER],
      list: { id: 'list-a', name: 'Alfa' },
    });
    const gama = card({
      id: 'c-gama',
      name: 'Gama',
      labels: [{ id: 'label-ad', name: 'Ado', color: 'blue' }],
      links: [],
      list: { id: 'list-m', name: 'Meio' },
    });
    const cards = [beta, alfa, gama];
    const names = (sort: 'name' | 'list' | 'label' | 'type') =>
      groupCards(cards, 'none', sort, catalog)[0]?.cards.map((item) => item.name);

    expect(names('name')).toEqual(['Alfa', 'Beta', 'Gama']);
    expect(names('list')).toEqual(['Alfa', 'Gama', 'Beta']);
    expect(names('label')).toEqual(['Gama', 'Beta', 'Alfa']);
    expect(names('type')).toEqual(['Beta', 'Alfa', 'Gama']);
  });

  it('ordena por lista seguindo a posição do Trello', () => {
    const zeta = card({
      id: 'card-zeta',
      name: 'Zeta',
      idList: 'list-z',
      list: { id: 'list-z', name: 'Zeta' },
    });
    const alfa = card({
      id: 'card-alfa',
      name: 'Alfa',
      idList: 'list-a',
      list: { id: 'list-a', name: 'Alfa' },
    });
    const order = new Map([
      ['board-1:list-z', 1024],
      ['board-1:list-a', 2048],
    ]);

    const sorted = groupCards([alfa, zeta], 'none', 'list', catalog, order)[0]?.cards;
    expect(sorted?.map((item) => item.name)).toEqual(['Zeta', 'Alfa']);

    const groups = groupCards([alfa, zeta], 'list', 'list', catalog, order);
    expect(groups.map((group) => group.title)).toEqual(['Zeta', 'Alfa']);
  });

  it('usa Lista como ordenação padrão e migra filtros antigos', () => {
    window.localStorage.clear();
    expect(loadFilters().sort).toBe('list');

    window.localStorage.setItem(
      'sei-flow:dashboard:filters:v1',
      JSON.stringify({ ...DEFAULT_FILTERS, sort: 'due', group: 'due', boardId: 'board-1' }),
    );
    const migrated = loadFilters();
    expect(migrated.sort).toBe('list');
    expect(migrated.group).toBe('list');
    expect(migrated.boardId).toBe('board-1');
    expect(window.localStorage.getItem('sei-flow:dashboard:filters:v2')).toBeTruthy();
  });

  it('filtra por vínculo com o SEI', () => {
    const linked = card();
    const unlinked = card({ links: [], desc: 'Sem vínculo', description: 'Sem vínculo' });
    expect(matchesFilters(linked, filters(), catalog, 0)).toBe(true);
    expect(matchesFilters(unlinked, filters(), catalog, 0)).toBe(true);
    expect(matchesFilters(linked, filters({ link: 'linked' }), catalog, 0)).toBe(true);
    expect(matchesFilters(unlinked, filters({ link: 'linked' }), catalog, 0)).toBe(false);
    expect(matchesFilters(unlinked, filters({ link: 'unlinked' }), catalog, 0)).toBe(true);
    expect(matchesFilters(linked, filters({ link: 'unlinked' }), catalog, 0)).toBe(false);
  });

  it('migra o filtro de vínculo para “todos” uma única vez', () => {
    window.localStorage.clear();
    window.localStorage.setItem(
      'sei-flow:dashboard:filters:v2',
      JSON.stringify({ ...DEFAULT_FILTERS, link: 'linked' }),
    );
    expect(loadFilters().link).toBe('all');

    window.localStorage.setItem(
      'sei-flow:dashboard:filters:v2',
      JSON.stringify({ ...DEFAULT_FILTERS, link: 'linked' }),
    );
    expect(loadFilters().link).toBe('linked');
  });

  it('conta filtros ativos e exporta CSV', () => {
    expect(activeFilterCount(filters())).toBe(0);
    expect(activeFilterCount(filters({ link: 'unlinked' }))).toBe(1);
    expect(activeFilterCount(filters({ link: 'linked' }))).toBe(1);
    expect(activeFilterCount(filters({ boardId: 'board-1' }))).toBe(0);
    expect(
      activeFilterCount(
        filters({ labelIds: ['label-1'], due: 'overdue', activity: '7d', processType: 'X' }),
      ),
    ).toBe(4);

    const csv = cardsToCsv([card()], catalog);
    expect(csv).toContain('"Cartão";"Descrição"');
    expect(csv).toContain('"Revisar contrato"');
    expect(csv).toContain(`"${PROCESS}"`);
    expect(csv).toContain('"Processo Administrativo"');
  });

  it('extrai tipos de processo do catálogo', () => {
    expect(processTypesFor(card(), catalog)).toEqual(['Processo Administrativo']);
    expect(processTypesFor(card({ links: [] }), catalog)).toEqual([]);
  });

  it('filtra e busca por atribuição e marcador do SEI', () => {
    const richCatalog: ProcessCatalog = {
      [PROCESS]: {
        ...catalog[PROCESS]!,
        assignee: 'leonardo.oliveira',
        markers: ['Engenheiros', 'PAE'],
      },
      [OTHER]: {
        ...catalog[OTHER]!,
        assignee: undefined,
        markers: undefined,
      },
    };
    const c1 = card({ links: [PROCESS] });
    const c2 = card({ id: 'card-2', links: [OTHER] });

    expect(matchesFilters(c1, filters({ seiAssignee: 'LEONARDO.OLIVEIRA' }), richCatalog, 0)).toBe(true);
    expect(matchesFilters(c2, filters({ seiAssignee: 'leonardo.oliveira' }), richCatalog, 0)).toBe(false);
    expect(matchesFilters(c2, filters({ seiAssignee: '__none__' }), richCatalog, 0)).toBe(true);
    expect(matchesFilters(c1, filters({ seiAssignee: '__none__' }), richCatalog, 0)).toBe(false);

    expect(matchesFilters(c1, filters({ seiMarker: 'pae' }), richCatalog, 0)).toBe(true);
    expect(matchesFilters(c2, filters({ seiMarker: 'pae' }), richCatalog, 0)).toBe(false);
    expect(matchesFilters(c2, filters({ seiMarker: '__none__' }), richCatalog, 0)).toBe(true);
    expect(matchesFilters(c1, filters({ seiMarker: '__none__' }), richCatalog, 0)).toBe(false);

    expect(matchesFilters(c1, filters({ search: 'engenheiros' }), richCatalog, 0)).toBe(true);
    expect(matchesFilters(c1, filters({ search: 'leonardo.oliveira' }), richCatalog, 0)).toBe(true);
    expect(activeFilterCount(filters({ seiAssignee: 'x', seiMarker: 'y' }))).toBe(2);
  });
});
