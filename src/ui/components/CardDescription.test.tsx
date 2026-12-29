import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CardDescription } from './CardDescription';

describe('CardDescription', () => {
  it('renderiza negrito e link seguro', () => {
    render(<CardDescription text={'**Negrito** e [Trello](https://trello.com)'} />);

    expect(screen.getByText('Negrito').tagName).toBe('STRONG');
    const link = screen.getByRole('link', { name: 'Trello' });
    expect(link).toHaveAttribute('href', 'https://trello.com');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.getAttribute('rel')).toContain('noreferrer');
  });

  it('não executa HTML bruto', () => {
    render(<CardDescription text={'<script>alert(1)</script>'} />);
    expect(document.querySelector('script')).toBeNull();
  });

  it('transforma URL solta em link', () => {
    render(<CardDescription text={'Veja https://trello.com/b/abc'} />);
    expect(screen.getByRole('link')).toHaveAttribute('href', 'https://trello.com/b/abc');
  });

  it('bloqueia links javascript: e descarta HTML bruto', () => {
    const { container } = render(
      <CardDescription
        text={'[Clique](javascript:alert(1)) <span>injetado</span> <img src="x" onerror="alert(1)">\n\n<div>bloco</div>'}
      />,
    );
    const link = container.querySelector('a');
    expect(link?.getAttribute('href') ?? '').not.toContain('javascript:');
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('span')).toBeNull();
    expect(container.firstElementChild?.querySelector('div')).toBeNull();
    expect(container.textContent).not.toContain('bloco');
  });
});
