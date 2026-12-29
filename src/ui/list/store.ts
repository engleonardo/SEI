import type { Settings, TrelloCard } from '../../core/domain/types';
import { callRpc, errorMessage } from '../../core/messaging/client';
import { EMPTY_FILTERS, sanitizeListFilters, type ListFilters } from '../filters';
import { Store } from '../store';

export interface ListRowCounts {
  total: number;
  visible: number;
  cards: number;
}

export interface PageProcessItem {
  number: string;
  specification: string;
  processType: string;
  url: string;
  origin: string;
  unread: boolean;
  assignee?: string;
  markers?: string[];
  checked: boolean;
}

export interface ListState {
  loading: boolean;
  error: string | null;
  cards: TrelloCard[];
  cardsByProcess: ReadonlyMap<string, TrelloCard[]>;
  pageProcesses: PageProcessItem[];
  settings: Settings | null;
  filters: ListFilters;
  lastUpdated: number | null;
  rowCounts: ListRowCounts;
}

const FILTERS_STORAGE_KEY = 'sei-flow:filters:v1';
export const EMPTY_CARDS: TrelloCard[] = [];

function indexCardsByProcess(
  cards: TrelloCard[],
  previous?: ReadonlyMap<string, TrelloCard[]>,
): Map<string, TrelloCard[]> {
  const grouped = new Map<string, TrelloCard[]>();
  for (const card of cards) {
    for (const link of card.links) {
      let bucket = grouped.get(link);
      if (!bucket) {
        bucket = [];
        grouped.set(link, bucket);
      }
      bucket.push(card);
    }
  }
  if (previous) {
    for (const [process, list] of grouped) {
      const prev = previous.get(process);
      if (prev && prev.length === list.length && prev.every((card, index) => card === list[index])) {
        grouped.set(process, prev);
      }
    }
  }
  return grouped;
}

function loadFilters(): ListFilters {
  try {
    const raw = window.sessionStorage.getItem(FILTERS_STORAGE_KEY);
    if (!raw) return { ...EMPTY_FILTERS };
    return sanitizeListFilters(JSON.parse(raw));
  } catch {
    return { ...EMPTY_FILTERS };
  }
}

export const listStore = new Store<ListState>({
  loading: false,
  error: null,
  cards: [],
  cardsByProcess: new Map(),
  pageProcesses: [],
  settings: null,
  filters: loadFilters(),
  lastUpdated: null,
  rowCounts: { total: 0, visible: 0, cards: 0 },
});

let pending: Promise<void> | null = null;

export async function loadList(options?: { forceFull?: boolean }): Promise<void> {
  if (pending) return pending;
  const hasCards = listStore.get().cards.length > 0;
  listStore.set((previous) => ({ ...previous, loading: !hasCards, error: null }));

  pending = (async () => {
    try {
      const settingsPromise = callRpc('settings:get', undefined);
      const cachePromise = hasCards
        ? Promise.resolve<TrelloCard[] | null>(null)
        : callRpc('trello:all-linked-cards-cache', undefined).catch(() => null);
      const freshPromise = callRpc('trello:all-linked-cards', {
        fresh: true,
        forceFull: options?.forceFull,
      });

      const [settings, cached] = await Promise.all([settingsPromise, cachePromise]);
      if (cached && cached.length > 0) {
        listStore.set((previous) => {
          const cards = previous.cards.length > 0 ? previous.cards : cached;
          return {
            ...previous,
            loading: false,
            error: null,
            cards,
            cardsByProcess:
              previous.cards.length > 0
                ? previous.cardsByProcess
                : indexCardsByProcess(cards, previous.cardsByProcess),
            settings,
          };
        });
      }

      const cards = await freshPromise;
      listStore.set((previous) => ({
        ...previous,
        loading: false,
        error: null,
        cards,
        cardsByProcess: indexCardsByProcess(cards, previous.cardsByProcess),
        settings,
        lastUpdated: Date.now(),
      }));
    } catch (cause) {
      listStore.set((previous) => ({
        ...previous,
        loading: false,
        error: errorMessage(cause),
      }));
    } finally {
      pending = null;
    }
  })();

  return pending;
}

export function cardsForProcess(processNumber: string): TrelloCard[] {
  return listStore.get().cardsByProcess.get(processNumber) ?? EMPTY_CARDS;
}

export function setFilters(patch: Partial<ListFilters>): void {
  listStore.set((previous) => {
    const filters = { ...previous.filters, ...patch };
    try {
      window.sessionStorage.setItem(FILTERS_STORAGE_KEY, JSON.stringify(filters));
    } catch {
      // sessionStorage pode estar indisponível; o filtro continua em memória
    }
    return { ...previous, filters };
  });
}

export function updateCard(updated: TrelloCard): void {
  listStore.set((previous) => {
    const exists = previous.cards.some((card) => card.id === updated.id);
    const merged = exists
      ? previous.cards.map((card) => (card.id === updated.id ? updated : card))
      : [...previous.cards, updated];
    const cards = merged.filter((card) => card.links.length > 0);
    return {
      ...previous,
      cards,
      cardsByProcess: indexCardsByProcess(cards, previous.cardsByProcess),
    };
  });
}

export function removeCard(cardId: string): void {
  listStore.set((previous) => {
    const cards = previous.cards.filter((card) => card.id !== cardId);
    return {
      ...previous,
      cards,
      cardsByProcess: indexCardsByProcess(cards, previous.cardsByProcess),
    };
  });
}

export function addCards(newCards: TrelloCard[]): void {
  listStore.set((previous) => {
    const map = new Map(previous.cards.map((card) => [card.id, card]));
    for (const card of newCards) {
      if (card.links.length > 0) map.set(card.id, card);
    }
    const cards = Array.from(map.values());
    return {
      ...previous,
      cards,
      cardsByProcess: indexCardsByProcess(cards, previous.cardsByProcess),
    };
  });
}

export function setRowCounts(counts: ListRowCounts): void {
  const previous = listStore.get().rowCounts;
  if (
    previous.total === counts.total &&
    previous.visible === counts.visible &&
    previous.cards === counts.cards
  ) {
    return;
  }
  listStore.set((state) => ({ ...state, rowCounts: counts }));
}

export function toggleLabelFilter(labelId: string): void {
  const current = listStore.get().filters.labelIds;
  const labelIds = current.includes(labelId)
    ? current.filter((id) => id !== labelId)
    : [...current, labelId];
  setFilters({ labelIds });
}

export function setPageProcesses(items: PageProcessItem[]): void {
  const previous = listStore.get().pageProcesses;
  if (
    previous.length === items.length &&
    previous.every((item, index) => {
      const next = items[index];
      if (!next) return false;
      const prevMarkers = item.markers ?? [];
      const nextMarkers = next.markers ?? [];
      return (
        item.number === next.number &&
        item.specification === next.specification &&
        item.processType === next.processType &&
        item.url === next.url &&
        item.unread === next.unread &&
        item.assignee === next.assignee &&
        item.checked === next.checked &&
        prevMarkers.length === nextMarkers.length &&
        prevMarkers.every((marker, i) => marker === nextMarkers[i])
      );
    })
  ) {
    return;
  }
  listStore.set((state) => ({ ...state, pageProcesses: items }));
}
