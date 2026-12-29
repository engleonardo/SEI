import DOMPurify from 'dompurify';
import { Marked, marked } from 'marked';
import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';

const ALLOWED_TAGS = [
  'p',
  'div',
  'br',
  'strong',
  'b',
  'em',
  'i',
  'del',
  's',
  'strike',
  'code',
  'pre',
  'blockquote',
  'ul',
  'ol',
  'li',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'a',
  'hr',
  'img',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'input',
];

const ALLOWED_ATTRIBUTES = [
  'href',
  'title',
  'target',
  'rel',
  'src',
  'alt',
  'colspan',
  'rowspan',
  'type',
  'checked',
  'disabled',
];

const turndown = new TurndownService({
  headingStyle: 'atx',
  bulletListMarker: '-',
  codeBlockStyle: 'fenced',
  emDelimiter: '*',
  strongDelimiter: '**',
  hr: '---',
});

turndown.use(gfm);

turndown.addRule('strikethrough', {
  filter: (node) =>
    node.nodeName === 'DEL' || node.nodeName === 'S' || node.nodeName === 'STRIKE',
  replacement: (content) => `~~${content}~~`,
});

function sanitizeHtml(html: string): string {
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR: ALLOWED_ATTRIBUTES,
    ALLOW_DATA_ATTR: false,
  });
}

function escapeText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const viewMarked = new Marked({
  gfm: true,
  breaks: true,
  async: false,
});

viewMarked.use({
  renderer: {
    html: () => '',
    link({ href, title, tokens }) {
      const text = this.parser.parseInline(tokens);
      const safeTitle = title ? ` title="${escapeText(title)}"` : '';
      const safeHref = href ? escapeText(href) : '';
      return `<a href="${safeHref}"${safeTitle} target="_blank" rel="noreferrer noopener">${text}</a>`;
    },
  },
});

const MAX_MARKDOWN_CACHE = 500;
const safeMarkdownCache = new Map<string, string>();

/**
 * Markdown do Trello -> HTML seguro para visualização em cartões.
 * HTML bruto fica desativado e links abrem em nova aba com `noreferrer noopener`.
 */
export function markdownToSafeHtml(markdown: string): string {
  const input = markdown ?? '';
  const cached = safeMarkdownCache.get(input);
  if (cached !== undefined) {
    safeMarkdownCache.delete(input);
    safeMarkdownCache.set(input, cached);
    return cached;
  }

  const parsed = viewMarked.parse(input, { async: false }) as string;
  const sanitized = DOMPurify.sanitize(parsed, {
    ALLOWED_TAGS,
    ALLOWED_ATTR: ALLOWED_ATTRIBUTES,
    ADD_ATTR: ['target', 'rel'],
    ALLOW_DATA_ATTR: false,
  });

  if (safeMarkdownCache.size >= MAX_MARKDOWN_CACHE) {
    const oldestKey = safeMarkdownCache.keys().next().value;
    if (oldestKey !== undefined) safeMarkdownCache.delete(oldestKey);
  }
  safeMarkdownCache.set(input, sanitized);
  return sanitized;
}

/**
 * Texto puro colado -> HTML do editor. `insertText` junta as linhas no
 * contentEditable; `<br>` preserva as quebras que o usuário colou.
 */
export function plainTextToEditorHtml(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => escapeText(line))
    .join('<br>');
}

/** Markdown do Trello -> HTML seguro para o editor WYSIWYG. */
export function markdownToEditorHtml(markdown: string): string {
  const html = marked.parse(markdown ?? '', {
    gfm: true,
    breaks: true,
    async: false,
  }) as string;
  // No editor, os checkboxes de lista de tarefas precisam ser clicáveis.
  return sanitizeHtml(html).replace(/<input([^>]*?) disabled(?:="[^"]*")?([^>]*?)>/gi, '<input$1$2>');
}

/** HTML do editor -> Markdown aceito pelo Trello. */
export function editorHtmlToMarkdown(html: string): string {
  const safe = sanitizeHtml(html);
  const markdown = turndown.turndown(safe);
  return markdown
    .replace(/\u00a0/g, ' ')
    .replace(/^(\s*[-*+])\s{2,}/gm, '$1 ')
    .replace(/^(\s*\d+\.)\s{2,}/gm, '$1 ')
    .replace(/^(\s*[-*+] \[[ xX]\])\s{2,}/gm, '$1 ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
