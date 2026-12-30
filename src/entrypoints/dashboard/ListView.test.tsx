import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { TrelloCard } from '../../core/domain/types';
import { ListView } from './ListView';
import type { CardGroup } from './model';

const makeCard = (index: number): TrelloCard => ({
  id: `card-${index}`,
  name: `Cartão ${index}`,
  desc: '',
  description: '',
  shortUrl: `https://trello.com/c/card-${index}`,
  start: null,
  due: null,
  dueComplete: false,
  idBoard: 'board-1',
  idList: 'list-1',
  idChecklists: [],
  idMembers: [],
  labels: [],
  board: { id: 'board-1', name: 'Principal' },
  list: { id: 'list-1', name: 'Entrada' },
  links: [],
  hasChecklist: false,
  lastActivity: null,
});

const common = {
  catalog: {},
  pinned: new Set<string>(),
  onChanged: vi.fn(),
  onRemoved: vi.fn(),
  onToggleLabel: vi.fn(),
  onProcessesRead: vi.fn(),
  onTogglePin: vi.fn(),
};

describe('ListView', () => {
  it('pagina grupos grandes com Mostrar mais e Mostrar todos e reseta ao mudar resetKey', () => {
    const groups: CardGroup[] = [
      {
        key: 'due:none',
        title: 'Sem prazo',
        cards: Array.from({ length: 60 }, (_, index) => makeCard(index + 1)),
      },
    ];

    const { rerender } = render(<ListView groups={groups} resetKey="v1" {...common} />);

    expect(screen.getByText('Cartão 1')).toBeInTheDocument();
    expect(screen.getByText('Cartão 25')).toBeInTheDocument();
    expect(screen.queryByText('Cartão 26')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Mostrar mais (+25 · restam 35)' }));
    expect(screen.getByText('Cartão 50')).toBeInTheDocument();
    expect(screen.queryByText('Cartão 51')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Mostrar mais (+10 · restam 10)' }));
    expect(screen.getByText('Cartão 60')).toBeInTheDocument();

    rerender(<ListView groups={groups} resetKey="v2" {...common} />);
    expect(screen.queryByText('Cartão 26')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Mostrar todos (60)' }));
    expect(screen.getByText('Cartão 60')).toBeInTheDocument();
  });
});
