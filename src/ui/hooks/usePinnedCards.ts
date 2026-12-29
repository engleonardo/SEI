import { useCallback, useSyncExternalStore } from 'react';
import { getPinnedCards, toggleCardPinned, watchPinnedCards } from '../../core/storage/pins';

let state: Set<string> = new Set();
let started = false;
const listeners = new Set<() => void>();

function setsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) {
    if (!b.has(id)) return false;
  }
  return true;
}

function update(ids: string[]): void {
  const next = new Set(ids);
  if (setsEqual(state, next)) return;
  state = next;
  for (const listener of listeners) listener();
}

function start(): void {
  if (started) return;
  started = true;
  void getPinnedCards()
    .then(update)
    .catch(() => undefined);
  watchPinnedCards(update);
}

function subscribe(listener: () => void): () => void {
  start();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function snapshot(): Set<string> {
  return state;
}

export function usePinnedCards() {
  const pinned = useSyncExternalStore(subscribe, snapshot, snapshot);

  const togglePin = useCallback(async (cardId: string) => {
    const ids = await toggleCardPinned(cardId);
    update(ids);
  }, []);

  return { pinned, togglePin };
}
