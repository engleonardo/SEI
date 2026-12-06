import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { callRpc } from '../../../core/messaging/client';
import { ChecklistTemplatesManager } from './ChecklistTemplatesManager';

vi.mock('../../../core/messaging/client', () => ({
  callRpc: vi.fn(),
  errorMessage: (cause: unknown) =>
    cause instanceof Error ? cause.message : 'Erro inesperado',
}));

describe('ChecklistTemplatesManager', () => {
  it('cria um modelo pela tela de regras', async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    const notify = vi.fn();
    const saved = [{ id: 'tpl-1', name: 'Análise', items: ['Ler'], updatedAt: 1 }];
    vi.mocked(callRpc).mockResolvedValue(saved as never);

    render(
      <ChecklistTemplatesManager templates={[]} onChanged={onChanged} notify={notify} />,
    );

    await user.click(screen.getByRole('button', { name: /Novo modelo/i }));
    await user.type(screen.getByLabelText('Nome do modelo'), 'Análise');
    await user.type(screen.getByLabelText('Itens (um por linha)'), 'Ler');
    await user.click(screen.getByRole('button', { name: /Salvar modelo/i }));

    expect(callRpc).toHaveBeenCalledWith('checklists:template-save', {
      id: undefined,
      name: 'Análise',
      items: ['Ler'],
    });
    expect(onChanged).toHaveBeenCalledWith(saved);
  }, 15_000);
});
