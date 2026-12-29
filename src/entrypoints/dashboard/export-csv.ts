import type { TrelloCard } from '../../core/domain/types';
import type { ProcessCatalog } from '../../core/storage/processes';
import { cardsToCsv } from './model';

/** Exporta os cartões visíveis como CSV compatível com Excel (BOM UTF-8). */
export function downloadCardsCsv(cards: TrelloCard[], catalog: ProcessCatalog): void {
  const csv = `\uFEFF${cardsToCsv(cards, catalog)}`;
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `sei-flow-cartoes-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
