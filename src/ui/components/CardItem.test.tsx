import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { TrelloCard } from '../../core/domain/types';
import { callRpc } from '../../core/messaging/client';
import { getDialogContainer } from '../shadow';
import { CardItem } from './CardItem';

vi.mock('../../core/messaging/client', () => ({
  callRpc: vi.fn(),
  errorCode: () => 'unknown',
  errorMessage: (error: unknown) => String(error),
}));

const card: TrelloCard = {
  id: 'card-1',
  name: 'Revisar contrato',
  desc: '',
  description: 'Conferir cláusulas e anexos.',
  shortUrl: 'https://trello.com/c/1',
  start: null,
  due: null,
  dueComplete: false,
  idBoard: 'board-1',
  idList: 'list-1',
  idChecklists: [],
  idMembers: [],
  labels: [
    { id: 'label-1', name: 'Urgente', color: 'red' },
    { id: 'label-2', name: 'Jurídico', color: 'blue' },
  ],
  board: { id: 'board-1', name: 'Contratos' },
  list: { id: 'list-1', name: 'Em análise' },
  links: ['11111.111111/2024-11'],
  hasChecklist: false,
  lastActivity: null,
};

describe('CardItem', () => {
  it('mostra nome, descrição, etiquetas e localização', () => {
    render(
      <CardItem
        card={card}
        processNumber="11111.111111/2024-11"
        onChanged={vi.fn()}
        onRemoved={vi.fn()}
      />,
    );

    expect(screen.getByText('Revisar contrato')).toBeInTheDocument();
    expect(screen.getByText('Conferir cláusulas e anexos.')).toBeInTheDocument();
    expect(screen.getByText('Urgente')).toBeInTheDocument();
    expect(screen.getByText('Jurídico')).toBeInTheDocument();
    expect(screen.getByText('Contratos » Em análise')).toBeInTheDocument();
  });

  it('expõe as ações principais por acessibilidade', () => {
    render(
      <CardItem
        card={card}
        processNumber="11111.111111/2024-11"
        onChanged={vi.fn()}
        onRemoved={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: 'Atualizar cartão' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Desvincular deste processo' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Excluir cartão' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Abrir no Trello' })).toHaveAttribute(
      'href',
      'https://trello.com/c/1',
    );
  });

  it('inicia a edição do nome ao clicar no título', async () => {
    const user = userEvent.setup();
    render(
      <CardItem
        card={card}
        processNumber="11111.111111/2024-11"
        onChanged={vi.fn()}
        onRemoved={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Editar nome' }));
    expect(screen.getByLabelText('Nome do cartão')).toHaveValue('Revisar contrato');
  });

  it('mostra o atalho de descrição quando está vazia', () => {
    render(
      <CardItem
        card={{ ...card, description: '' }}
        processNumber="11111.111111/2024-11"
        onChanged={vi.fn()}
        onRemoved={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: /Adicionar descrição/i })).toBeInTheDocument();
  });

  it('aplica contorno vermelho quando o processo tem informação nova', () => {
    const { container } = render(
      <CardItem
        card={card}
        processNumber="11111.111111/2024-11"
        highlight
        onChanged={vi.fn()}
        onRemoved={vi.fn()}
      />,
    );

    expect(container.querySelector('.sf-card--highlight')).toBeInTheDocument();
  });

  it('mantém o cartão na lista quando ainda há outro processo vinculado', async () => {
    const user = userEvent.setup();
    const updated = { ...card, links: ['11111.111111/2024-11'] };
    vi.mocked(callRpc).mockResolvedValue(updated as never);
    const onChanged = vi.fn();
    const onRemoved = vi.fn();

    render(
      <CardItem
        card={{ ...card, links: ['11111.111111/2024-11', '22222.222222/2025-12'] }}
        processNumber="22222.222222/2025-12"
        onChanged={onChanged}
        onRemoved={onRemoved}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Desvincular deste processo' }));
    await user.click(within(getDialogContainer()).getByRole('button', { name: 'Desvincular' }));

    expect(onChanged).toHaveBeenCalledWith(updated);
    expect(onRemoved).not.toHaveBeenCalled();
  });

  it('conclui o cartão sem apagar o prazo', async () => {
    const user = userEvent.setup();
    const due = '2026-12-20T12:00:00.000Z';
    vi.mocked(callRpc).mockResolvedValue({ ...card, due, dueComplete: true } as never);

    render(
      <CardItem
        card={{ ...card, due }}
        processNumber="11111.111111/2024-11"
        onChanged={vi.fn()}
        onRemoved={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Concluir cartão' }));

    const call = vi
      .mocked(callRpc)
      .mock.calls.find(([type]) => type === 'trello:update-card');
    const patch = (call?.[1] as { patch: { dueComplete?: boolean; due?: string } }).patch;
    expect(patch).toEqual({ dueComplete: true });
    expect(patch.due).toBeUndefined();
  });
});
