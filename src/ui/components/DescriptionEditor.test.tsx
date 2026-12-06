import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { DescriptionEditor } from './DescriptionEditor';

function ControlledEditor() {
  const [value, setValue] = useState('');
  return <DescriptionEditor value={value} onChange={setValue} />;
}

describe('DescriptionEditor', () => {
  it('permite voltar ao editor e continuar digitando', async () => {
    const user = userEvent.setup();
    render(<ControlledEditor />);
    const editor = screen.getByRole('textbox', { name: 'Descrição do cartão' });

    await user.click(editor);
    await user.keyboard('abc');
    expect(editor.textContent).toContain('abc');

    await user.click(editor);
    await user.keyboard('def');
    expect(editor.textContent).toContain('abcdef');
  }, 15_000);
  it('abre com o conteúdo Markdown convertido para texto formatado', () => {
    render(<DescriptionEditor value={'**Negrito** e [link](https://trello.com)'} onChange={vi.fn()} />);

    const editor = screen.getByRole('textbox', { name: 'Descrição do cartão' });
    expect(editor.querySelector('strong')?.textContent).toBe('Negrito');
    expect(editor.querySelector('a')?.getAttribute('href')).toBe('https://trello.com');
  });

  it('oferece barra de formatação', () => {
    render(<DescriptionEditor value="" onChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Negrito' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Itálico' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Inserir link' })).toBeInTheDocument();
  });

  it('atualiza o conteúdo quando o valor externo muda', () => {
    const { rerender } = render(<DescriptionEditor value="**Um**" onChange={vi.fn()} />);
    rerender(<DescriptionEditor value="**Dois**" onChange={vi.fn()} />);
    const editor = screen.getByRole('textbox', { name: 'Descrição do cartão' });
    expect(editor.querySelector('strong')?.textContent).toBe('Dois');
  });

  it('não reescreve o conteúdo enquanto o editor está em edição', () => {
    const onChange = vi.fn();
    const { rerender } = render(<DescriptionEditor value="abc" onChange={onChange} />);
    const editor = screen.getByRole('textbox', { name: 'Descrição do cartão' });

    fireEvent.focus(editor);
    editor.innerHTML = 'abc';
    fireEvent.input(editor);
    rerender(<DescriptionEditor value="xyz" onChange={onChange} />);

    expect(editor.textContent).toBe('abc');
  });

  it('marca uma tarefa e emite o Markdown com [x]', () => {
    const onChange = vi.fn();
    render(<DescriptionEditor value={'- [ ] item'} onChange={onChange} />);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(onChange).toHaveBeenCalled();
    expect(onChange.mock.calls.at(-1)?.[0]).toContain('[x]');
  });
});
