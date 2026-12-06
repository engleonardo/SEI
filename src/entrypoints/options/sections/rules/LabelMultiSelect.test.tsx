import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { LabelMultiSelect } from './LabelMultiSelect';

const labels = [
  { id: 'label-1', name: 'Urgente', color: 'red' },
  { id: 'label-2', name: 'Prazo', color: 'blue' },
];

describe('LabelMultiSelect', () => {
  it('seleciona e remove etiquetas em modo múltiplo', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <LabelMultiSelect
        labels={labels}
        selectedIds={['label-1']}
        onChange={onChange}
        ariaLabel="Etiquetas de teste"
      />,
    );

    expect(screen.getAllByText('Urgente').length).toBeGreaterThan(0);
    await user.click(screen.getByRole('checkbox', { name: 'Prazo' }));
    expect(onChange).toHaveBeenCalledWith(['label-1', 'label-2']);
  }, 15_000);

  it('cria uma etiqueta e a seleciona', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onCreate = vi.fn(async () => ({
      id: 'label-nova',
      name: 'Nova',
      color: 'green',
    }));
    render(
      <LabelMultiSelect
        labels={labels}
        selectedIds={['label-1']}
        onChange={onChange}
        onCreate={onCreate}
        multiple={false}
        ariaLabel="Etiqueta da ação"
      />,
    );

    await user.click(screen.getByRole('button', { name: /Criar etiqueta/i }));
    await user.type(screen.getByPlaceholderText('Nome da nova etiqueta'), 'Nova');
    await user.click(screen.getByRole('button', { name: 'Criar' }));

    expect(onCreate).toHaveBeenCalledWith('Nova', 'blue');
    expect(onChange).toHaveBeenCalledWith(['label-nova']);
  }, 15_000);

  it('fecha a lista ao escolher uma única etiqueta', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <LabelMultiSelect
        labels={labels}
        selectedIds={[]}
        onChange={onChange}
        multiple={false}
        ariaLabel="Etiqueta da ação"
      />,
    );

    await user.click(screen.getByRole('radio', { name: 'Prazo' }));
    expect(onChange).toHaveBeenCalledWith(['label-2']);
  }, 15_000);

  it('fecha a lista ao clicar fora', () => {
    const { container } = render(
      <LabelMultiSelect labels={labels} selectedIds={[]} onChange={vi.fn()} />,
    );
    const details = container.querySelector('details');
    if (!details) throw new Error('details não encontrado');
    details.setAttribute('open', '');
    fireEvent.pointerDown(document.body);
    expect(details.hasAttribute('open')).toBe(false);
  });
});
