import { afterEach, describe, expect, it, vi } from 'vitest';
import { createShadowHost } from './shadow';

const hosts: HTMLElement[] = [];

afterEach(() => {
  for (const host of hosts) host.remove();
  hosts.length = 0;
});

describe('host do Shadow DOM', () => {
  it('não deixa as setas de um campo editável chegarem ao documento', () => {
    const { host, container } = createShadowHost();
    hosts.push(host);
    document.body.appendChild(host);

    const editor = document.createElement('div');
    editor.setAttribute('contenteditable', 'true');
    editor.textContent = 'texto';
    container.appendChild(editor);

    const onDocumentKeyDown = vi.fn();
    document.addEventListener('keydown', onDocumentKeyDown);

    const event = new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    editor.dispatchEvent(event);

    expect(onDocumentKeyDown).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    document.removeEventListener('keydown', onDocumentKeyDown);
  });

  it('deixa as setas seguirem quando o alvo não é editável', () => {
    const { host, container } = createShadowHost();
    hosts.push(host);
    document.body.appendChild(host);

    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Ação';
    container.appendChild(button);

    const onDocumentKeyDown = vi.fn();
    document.addEventListener('keydown', onDocumentKeyDown);

    button.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowDown',
        bubbles: true,
        composed: true,
        cancelable: true,
      }),
    );

    expect(onDocumentKeyDown).toHaveBeenCalledTimes(1);
    document.removeEventListener('keydown', onDocumentKeyDown);
  });
});
