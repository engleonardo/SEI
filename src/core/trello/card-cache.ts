import type { TrelloCard } from '../domain/types';
import { cacheDelete, cacheDeleteByPrefix, cacheDeleteByPrefixes, cacheGet, cacheSet, cacheUpdate } from './cache';

export async function patchCardInCaches(
  card: TrelloCard,
  previousBoardId?: string,
  options?: { invalidateSearch?: boolean },
): Promise<void> {
  const tasks: Promise<unknown>[] = [
    cacheSet(`card:${card.id}`, card),
    cacheUpdate<TrelloCard[]>(`boardcards:${card.idBoard}`, (cards) => {
      const index = cards.findIndex((item) => item.id === card.id);
      if (index === -1) return [...cards, card];
      const next = [...cards];
      next[index] = card;
      return next;
    }),
    cacheUpdate<TrelloCard[]>('all-linked', (cards) => {
      const index = cards.findIndex((item) => item.id === card.id);
      if (card.links.length === 0) {
        return index === -1 ? cards : cards.filter((item) => item.id !== card.id);
      }
      if (index === -1) return [...cards, card];
      const next = [...cards];
      next[index] = card;
      return next;
    }),
  ];
  if (previousBoardId && previousBoardId !== card.idBoard) {
    tasks.push(
      cacheUpdate<TrelloCard[]>(`boardcards:${previousBoardId}`, (cards) => {
        const next = cards.filter((item) => item.id !== card.id);
        return next.length === cards.length ? cards : next;
      }),
    );
  }
  if (options?.invalidateSearch !== false) {
    tasks.push(cacheDeleteByPrefix('search:'));
  }
  await Promise.all(tasks);
}

export async function removeCardFromCaches(cardId: string, boardId?: string): Promise<void> {
  const tasks: Promise<unknown>[] = [
    cacheDelete(`card:${cardId}`),
    cacheDelete(`checklists:${cardId}`),
    cacheUpdate<TrelloCard[]>('all-linked', (cards) => {
      const next = cards.filter((item) => item.id !== cardId);
      return next.length === cards.length ? cards : next;
    }),
  ];
  if (boardId) {
    tasks.push(
      cacheDelete(`boardmeta:${boardId}`),
      cacheUpdate<TrelloCard[]>(`boardcards:${boardId}`, (cards) => {
        const next = cards.filter((item) => item.id !== cardId);
        return next.length === cards.length ? cards : next;
      }),
      cacheDeleteByPrefix('search:'),
    );
  } else {
    tasks.push(cacheDeleteByPrefixes(['boardcards:', 'boardmeta:', 'search:']));
  }
  await Promise.all(tasks);
}

export async function invalidateCardBadges(cardId: string): Promise<void> {
  const cached = await cacheGet<TrelloCard>(`card:${cardId}`, Number.POSITIVE_INFINITY);
  await Promise.all([
    cacheDelete(`card:${cardId}`),
    cacheDeleteByPrefixes([
      'all-linked',
      cached?.idBoard ? `boardcards:${cached.idBoard}` : 'boardcards:',
    ]),
  ]);
}

export async function invalidateAllCardCaches(): Promise<void> {
  await cacheDeleteByPrefixes([
    'card:',
    'all-linked',
    'boardcards:',
    'boardmeta:',
    'search:',
    'checklists:',
  ]);
}
