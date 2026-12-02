import { describe, expect, it } from 'vitest';
import {
  editorHtmlToMarkdown,
  markdownToEditorHtml,
  plainTextToEditorHtml,
} from './richText';

describe('lista de tarefas no editor', () => {
  it('converte o checkbox do editor para markdown', () => {
    const markdown = editorHtmlToMarkdown('<ul><li><input type="checkbox"> item</li></ul>');
    expect(markdown).toContain('[ ]');
    expect(markdown).toContain('item');
  });

  it('mantém o checkbox clicável ao abrir uma lista de tarefas existente', () => {
    const html = markdownToEditorHtml('- [ ] item');
    expect(html).toContain('<input');
    expect(html).not.toContain('disabled');
  });
});

describe('colar texto no editor', () => {
  it('preserva as quebras de linha do texto puro', () => {
    const html = plainTextToEditorHtml('DANIELA LINS\n1014607\nENFERMEIRO');
    expect(html).toBe('DANIELA LINS<br>1014607<br>ENFERMEIRO');

    const markdown = editorHtmlToMarkdown(html);
    expect(markdown).toBe('DANIELA LINS  \n1014607  \nENFERMEIRO');
  });

  it('escapa HTML no texto colado', () => {
    expect(plainTextToEditorHtml('<b>teste</b>')).toBe('&lt;b&gt;teste&lt;/b&gt;');
  });

  it('mantém separação de blocos div gerados pelo navegador', () => {
    const markdown = editorHtmlToMarkdown('<div>linha1</div><div>linha2</div>');
    expect(markdown).toContain('linha1');
    expect(markdown).toContain('linha2');
    expect(markdown).not.toContain('linha1linha2');
  });
});
