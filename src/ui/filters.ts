import type { TrelloCard } from '../core/domain/types';
import { isOverdue } from './utils';

export type DueFilter = 'any' | 'overdue' | 'open' | 'complete' | 'none';

export interface ListFilters {
  search: string;
  noCard: boolean;
  withCard: boolean;
  due: DueFilter;
  labelIds: string[];
  boardId: string;
  listIds: string[];
}

export const EMPTY_FILTERS: ListFilters = {
  search: '',
  noCard: false,
  withCard: false,
  due: 'any',
  labelIds: [],
  boardId: '',
  listIds: [],
};

const DUE_FILTERS: DueFilter[] = ['any', 'overdue', 'open', 'complete', 'none'];

/** Valida o que veio do sessionStorage antes de usar na lista. */
export function sanitizeListFilters(value: unknown): ListFilters {
  if (!value || typeof value !== 'object') return { ...EMPTY_FILTERS };
  const raw = value as Partial<ListFilters>;
  const noCard = raw.noCard === true;
  return {
    search: typeof raw.search === 'string' ? raw.search : '',
    noCard,
    withCard: !noCard && raw.withCard === true,
    due: DUE_FILTERS.includes(raw.due as DueFilter) ? (raw.due as DueFilter) : 'any',
    labelIds: Array.isArray(raw.labelIds)
      ? raw.labelIds.filter((id): id is string => typeof id === 'string' && Boolean(id))
      : [],
    boardId: typeof raw.boardId === 'string' ? raw.boardId : '',
    listIds: Array.isArray(raw.listIds)
      ? raw.listIds.filter((id): id is string => typeof id === 'string' && Boolean(id))
      : [],
  };
}

export function activeFilterCount(filters: ListFilters): number {
  return (
    (filters.search.trim() ? 1 : 0) +
    (filters.noCard || filters.withCard ? 1 : 0) +
    (filters.due !== 'any' ? 1 : 0) +
    filters.labelIds.length +
    (filters.boardId ? 1 : 0) +
    filters.listIds.length
  );
}

export function matchesProcess(
  input: { processNumber: string; specification: string; cards: TrelloCard[] },
  filters: ListFilters,
): boolean {
  const { processNumber, specification, cards } = input;

  if (filters.noCard && cards.length > 0) return false;
  if (filters.withCard && cards.length === 0) return false;

  if (filters.search.trim()) {
    const needle = filters.search.trim().toLowerCase();
    const haystack = [
      processNumber,
      specification,
      ...cards.flatMap((card) => [
        card.name,
        card.description,
        ...card.links,
        ...card.labels.map((label) => label.name),
      ]),
    ]
      .join(' ')
      .toLowerCase();
    if (!haystack.includes(needle)) return false;
  }

  if (filters.due === 'overdue' && !cards.some((card) => isOverdue(card))) return false;
  if (filters.due === 'open' && !cards.some((card) => Boolean(card.due) && !card.dueComplete)) {
    return false;
  }
  if (filters.due === 'complete' && !cards.some((card) => Boolean(card.due) && card.dueComplete)) {
    return false;
  }
  if (filters.due === 'none' && !(cards.length > 0 && cards.every((card) => !card.due))) {
    return false;
  }

  if (filters.labelIds.length > 0) {
    const hasLabel = cards.some((card) =>
      card.labels.some((label) => filters.labelIds.includes(label.id)),
    );
    if (!hasLabel) return false;
  }

  if (filters.boardId || filters.listIds.length > 0) {
    const hasLocation = cards.some(
      (card) =>
        (!filters.boardId || card.idBoard === filters.boardId) &&
        (filters.listIds.length === 0 || filters.listIds.includes(card.idList)),
    );
    if (!hasLocation) return false;
  }

  return true;
}
