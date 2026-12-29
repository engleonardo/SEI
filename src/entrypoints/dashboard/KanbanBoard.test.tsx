import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TrelloCard } from '../../core/domain/types';
import { KanbanBoard } from './KanbanBoard';
import type { CardGroup } from './model';

const card = (id: string, name: string, idList: string): TrelloCard => ({
  id,
  name,
  desc: '',
  description: '',
  shortUrl: `https://trello.com/c/${id}`,
  start: null,
  due: null,
  dueComplete: false,
  idBoard: 'board-1',
  idList,
  idChecklists: [],
  idMembers: [],
  labels: [],
  board: { id: 'board-1', name: 'DEMANDAS' },
  list: { id: idList, name: idList === 'list-a' ? 'Aguardando' : 'Demandas' },
  links: [],
  hasChecklist: false,
  lastActivity: null,
});

const groups: CardGroup[] = [
  {
    key: 'board-1:list-a',
    title: 'Aguardando',
    subtitle: 'DEMANDAS',
    cards: [card('card-1', 'Cartão A', 'list-a')],
  },
  {
    key: 'board-1:list-b',
    title: 'Demandas',
    subtitle: 'DEMANDAS',
    cards: [card('card-2', 'Cartão B', 'list-b')],
  },
];

const common = {
  catalog: {},
  pinned: new Set<string>(),
  onChanged: vi.fn(),
  onRemoved: vi.fn(),
  onToggleLabel: vi.fn(),
  onProcessesRead: vi.fn(),
  onTogglePin: vi.fn(),
  onMoveCard: vi.fn(),
  onMoveColumn: vi.fn(),
  canMoveColumns: true,
  onAddCard: vi.fn(),
};

describe('KanbanBoard', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('mostra uma coluna por lista e os cartões', () => {
    render(<KanbanBoard groups={groups} {...common} />);

    expect(screen.getByRole('region', { name: 'Coluna Aguardando' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Coluna Demandas' })).toBeInTheDocument();
    expect(screen.getByText('Cartão A')).toBeInTheDocument();
    expect(screen.getByText('Cartão B')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Arrastar cartão Cartão A' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Mover coluna Aguardando para a direita' }),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole('button', { name: 'Adicionar cartão' }).length,
    ).toBeGreaterThan(0);
  });

  it('oculta subtítulo do quadro quando showBoardSubtitle é false', () => {
    render(<KanbanBoard groups={groups} showBoardSubtitle={false} {...common} />);
    expect(screen.queryByText('DEMANDAS')).not.toBeInTheDocument();
  });

  it('recolhe e expande coluna mantendo o contador visível', () => {
    render(<KanbanBoard groups={groups} {...common} />);

    fireEvent.click(screen.getByRole('button', { name: 'Recolher coluna Aguardando' }));
    expect(screen.queryByText('Cartão A')).not.toBeInTheDocument();
    const expandButton = screen.getByRole('button', { name: 'Expandir coluna Aguardando' });
    expect(expandButton).toBeInTheDocument();
    expect(expandButton.textContent).toContain('1');

    fireEvent.click(expandButton);
    expect(screen.getByText('Cartão A')).toBeInTheDocument();
  });

  it('pagina colunas grandes com botão Mostrar mais', () => {
    const manyCards = Array.from({ length: 30 }, (_, index) =>
      card(`card-${index + 1}`, `Cartão ${index + 1}`, 'list-a'),
    );
    const largeGroups: CardGroup[] = [
      {
        key: 'board-1:list-a',
        title: 'Concluído',
        subtitle: 'DEMANDAS',
        cards: manyCards,
      },
    ];
    render(<KanbanBoard groups={largeGroups} {...common} />);

    expect(screen.getByText('Cartão 1')).toBeInTheDocument();
    expect(screen.getByText('Cartão 25')).toBeInTheDocument();
    expect(screen.queryByText('Cartão 26')).not.toBeInTheDocument();

    const moreButton = screen.getByRole('button', { name: /Mostrar mais \(\+5 · restam 5\)/ });
    fireEvent.click(moreButton);
    expect(screen.getByText('Cartão 26')).toBeInTheDocument();
    expect(screen.getByText('Cartão 30')).toBeInTheDocument();
  });
});
