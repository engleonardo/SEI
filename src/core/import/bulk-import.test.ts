import { describe, expect, it } from 'vitest';
import type { TrelloCard } from '../domain/types';
import type { ProcessCatalog } from '../storage/processes';
import {
  DEFAULT_BULK_IMPORT_FILTER,
  buildCandidatesFromCatalog,
  extractImportFacets,
  filterImportCandidates,
  formatImportedCardDescription,
  formatImportedCardTitle,
} from './bulk-import';

const makeCard = (id: string, links: string[]): TrelloCard => ({
  id,
  name: id,
  desc: '',
  description: '',
  shortUrl: `https://trello.com/c/${id}`,
  start: null,
  due: null,
  dueComplete: false,
  idBoard: 'board-1',
  idList: 'list-1',
  idChecklists: [],
  idMembers: [],
  labels: [],
  board: null,
  list: null,
  links,
  hasChecklist: false,
  lastActivity: null,
});

const catalog: ProcessCatalog = {
  '11111.111111/2026-01': {
    number: '11111.111111/2026-01',
    specification: 'Vistoria predial',
    processType: 'Segurança do Trabalho',
    url: 'https://sei.exemplo.gov.br/p/1',
    origin: 'https://sei.exemplo.gov.br',
    unread: true,
    assignee: 'leonardo.oliveira',
    markers: ['Engenheiros', 'PAE'],
    updatedAt: 200,
  },
  '22222.222222/2026-02': {
    number: '22222.222222/2026-02',
    specification: 'Relatório mensal',
    processType: 'Proteção Radiológica',
    url: 'https://sei.exemplo.gov.br/p/2',
    origin: 'https://sei.exemplo.gov.br',
    unread: false,
    assignee: 'maria.silva',
    markers: ['Dosimetria'],
    updatedAt: 100,
  },
  '33333.333333/2026-03': {
    number: '33333.333333/2026-03',
    specification: '',
    processType: '',
    url: '',
    origin: '',
    unread: false,
    updatedAt: 50,
  },
};

describe('bulk-import', () => {
  it('formata títulos segundo o modelo escolhido e usa fallbacks seguros', () => {
    const full = {
      number: '11111.111111/2026-01',
      specification: 'Vistoria predial',
      processType: 'Segurança do Trabalho',
    };
    expect(formatImportedCardTitle(full, 'spec_or_type')).toBe('Vistoria predial');
    expect(formatImportedCardTitle(full, 'type_and_spec')).toBe(
      'Segurança do Trabalho — Vistoria predial',
    );
    expect(formatImportedCardTitle(full, 'number_and_spec')).toBe(
      '11111.111111/2026-01 — Vistoria predial',
    );
    expect(formatImportedCardTitle(full, 'number_only')).toBe('11111.111111/2026-01');
    expect(
      formatImportedCardTitle(
        { number: '33333.333333/2026-03', specification: '', processType: '' },
        'spec_or_type',
      ),
    ).toBe('SEI 33333.333333/2026-03');
  });

  it('formata descrição com metadados opcionais do SEI', () => {
    expect(
      formatImportedCardDescription(
        {
          processType: 'Segurança do Trabalho',
          assignee: 'leonardo.oliveira',
          markers: ['Engenheiros', 'PAE'],
        },
        false,
      ),
    ).toBe('');
    expect(
      formatImportedCardDescription(
        {
          processType: 'Segurança do Trabalho',
          assignee: 'leonardo.oliveira',
          markers: ['Engenheiros', 'PAE'],
        },
        true,
      ),
    ).toBe('Tipo: Segurança do Trabalho\nAtribuído a: leonardo.oliveira\nMarcadores: Engenheiros, PAE');
  });

  it('ordena candidatos por atualização, conta cartões existentes e extrai facetas', () => {
    const candidates = buildCandidatesFromCatalog(catalog, [
      makeCard('c1', ['22222.222222/2026-02']),
      makeCard('c2', ['22222.222222/2026-02']),
    ]);

    expect(candidates.map((item) => item.number)).toEqual([
      '11111.111111/2026-01',
      '22222.222222/2026-02',
      '33333.333333/2026-03',
    ]);
    expect(candidates[0]?.existingCardCount).toBe(0);
    expect(candidates[1]?.existingCardCount).toBe(2);

    const facets = extractImportFacets(candidates);
    expect(facets.markers.map((item) => item.label)).toEqual(['Dosimetria', 'Engenheiros', 'PAE']);
    expect(facets.assignees.map((item) => item.label)).toEqual(['leonardo.oliveira', 'maria.silva']);
    expect(facets.types.map((item) => item.label)).toEqual([
      'Proteção Radiológica',
      'Segurança do Trabalho',
    ]);
  });

  it('filtra por vínculo, não lido, marcado no SEI, marcadores, atribuição, tipo e busca', () => {
    const candidates = buildCandidatesFromCatalog(catalog, [
      makeCard('c1', ['22222.222222/2026-02']),
    ]).map((item) => ({
      ...item,
      checkedInSei: item.number === '11111.111111/2026-01',
    }));

    expect(
      filterImportCandidates(candidates, { ...DEFAULT_BULK_IMPORT_FILTER }).map((c) => c.number),
    ).toEqual(['11111.111111/2026-01', '33333.333333/2026-03']);

    expect(
      filterImportCandidates(candidates, {
        ...DEFAULT_BULK_IMPORT_FILTER,
        onlyWithoutCard: false,
        markers: ['pae'],
      }).map((c) => c.number),
    ).toEqual(['11111.111111/2026-01']);

    expect(
      filterImportCandidates(candidates, {
        ...DEFAULT_BULK_IMPORT_FILTER,
        onlyWithoutCard: false,
        assignee: 'MARIA.SILVA',
      }).map((c) => c.number),
    ).toEqual(['22222.222222/2026-02']);

    expect(
      filterImportCandidates(candidates, {
        ...DEFAULT_BULK_IMPORT_FILTER,
        assignee: '__none__',
        processType: '__none__',
      }).map((c) => c.number),
    ).toEqual(['33333.333333/2026-03']);

    expect(
      filterImportCandidates(candidates, {
        ...DEFAULT_BULK_IMPORT_FILTER,
        onlyUnread: true,
        onlyCheckedInSei: true,
      }).map((c) => c.number),
    ).toEqual(['11111.111111/2026-01']);

    expect(
      filterImportCandidates(candidates, {
        ...DEFAULT_BULK_IMPORT_FILTER,
        onlyWithoutCard: false,
        search: 'dosimetria',
      }).map((c) => c.number),
    ).toEqual(['22222.222222/2026-02']);
  });
});
