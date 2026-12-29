import { normalizeProcessNumber } from '../domain/process';

export function parseTooltip(onmouseover: string | null): { specification: string; processType: string } {
  if (!onmouseover) return { specification: '', processType: '' };
  const match = onmouseover.match(
    /infraTooltipMostrar\(\s*(['"])([\s\S]*?)\1\s*,\s*(['"])([\s\S]*?)\3/,
  );
  if (match) {
    return {
      specification: (match[2] ?? '').replace(/\\&quot;/g, '"').replace(/\\r\\n|\\r|\\n/g, '\n').trim(),
      processType: (match[4] ?? '').trim(),
    };
  }
  const single = onmouseover.match(/infraTooltipMostrar\(\s*(['"])([\s\S]*?)\1\s*\)/);
  if (single) {
    return {
      specification: '',
      processType: (single[2] ?? '').replace(/\\&quot;/g, '"').replace(/\\r\\n|\\r|\\n/g, '\n').trim(),
    };
  }
  return { specification: '', processType: '' };
}

const MAX_MARKERS = 10;
const MAX_MARKER_LENGTH = 80;

export function parseRowMetadata(
  row: HTMLTableRowElement,
  _anchor: HTMLAnchorElement,
): { assignee: string; markers: string[] } {
  let assignee = '';
  const assignmentLink = row.querySelector<HTMLAnchorElement>('a[href*="acao=procedimento_atribuicao"]');
  if (assignmentLink?.textContent) {
    const raw = assignmentLink.textContent.trim();
    const wrapped = raw.match(/^\(([^()]{2,80})\)$/);
    assignee = (wrapped?.[1] ?? raw).trim();
  }
  if (!assignee) {
    for (const cell of Array.from(row.cells)) {
      if (cell.closest('[data-sei-flow]')) continue;
      const text = (cell.textContent ?? '').trim();
      const match = text.match(/^\(([^()]{2,80})\)$/);
      if (match?.[1]) {
        assignee = match[1].trim();
        break;
      }
    }
  }

  const markers: string[] = [];
  const seen = new Set<string>();
  const markerNodes = row.querySelectorAll(
    'img[src*="marcador"], a[href*="andamento_marcador"], [class*="marcador"]',
  );
  for (const node of Array.from(markerNodes)) {
    if (node.closest('[data-sei-flow]')) continue;
    const tooltip = parseTooltip(node.getAttribute('onmouseover'));
    const candidate =
      tooltip.processType ||
      tooltip.specification ||
      node.getAttribute('title') ||
      node.getAttribute('alt') ||
      node.getAttribute('aria-label') ||
      '';
    const clean = candidate.trim().slice(0, MAX_MARKER_LENGTH);
    if (!clean) continue;
    const key = clean.toLocaleLowerCase('pt-BR');
    if (seen.has(key)) continue;
    seen.add(key);
    markers.push(clean);
    if (markers.length >= MAX_MARKERS) break;
  }

  return { assignee, markers };
}

export function isRowChecked(row: HTMLTableRowElement): boolean {
  const boxes = row.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:checked');
  for (const box of Array.from(boxes)) {
    if (box.closest('[data-sei-flow]')) continue;
    return true;
  }
  return false;
}

export function findProcessTable(doc: Document = document): HTMLTableElement | null {
  const rows = doc.querySelectorAll('tr');
  for (const row of Array.from(rows)) {
    if (row.querySelector('a[class^="processo"], a[href*="acao=procedimento_trabalhar"]')) {
      return row.closest('table');
    }
  }
  return doc.querySelector('table.infraTable, #divInfraAreaTabela table');
}

export function findProcessRows(doc: Document = document): HTMLTableRowElement[] {
  const anchors = Array.from(
    doc.querySelectorAll<HTMLAnchorElement>(
      'a[class^="processo"], a[href*="acao=procedimento_trabalhar"]',
    ),
  );

  const rows: HTMLTableRowElement[] = [];
  const seen = new Set<HTMLTableRowElement>();

  for (const anchor of anchors) {
    if (anchor.closest('[data-sei-flow]')) continue;
    const row = anchor.closest('tr');
    if (!row || seen.has(row)) continue;
    if (!normalizeProcessNumber(anchor.textContent)) continue;
    seen.add(row);
    rows.push(row);
  }

  return rows;
}

export function findCommandBar(doc: Document = document): HTMLElement | null {
  return (
    doc.querySelector<HTMLElement>('#divComandos') ??
    doc.querySelector<HTMLElement>('#divComandosSEI') ??
    doc.querySelector<HTMLElement>('.infraBarraComandos') ??
    doc.querySelector<HTMLElement>('[id*="Comandos"]')
  );
}

export function findProcessContentAnchor(doc: Document = document): HTMLElement | null {
  // No processo aberto, montamos o painel logo abaixo da barra superior da
  // página para ele ocupar a largura disponível (em vez de ficar preso na
  // coluna estreita da árvore).
  return (
    doc.querySelector<HTMLElement>('#divComandosSEI') ??
    doc.querySelector<HTMLElement>('.infraBarraComandos') ??
    doc.querySelector<HTMLElement>('#divComandos') ??
    doc.querySelector<HTMLElement>('#divArvoreAcoes') ??
    doc.querySelector<HTMLElement>('#container') ??
    doc.body
  );
}
