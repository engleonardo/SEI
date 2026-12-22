import { useSyncExternalStore } from 'react';
import { getSettings, watchSettings } from '../core/storage/settings';

export interface BoardColorState {
  colors: Record<string, string>;
  /** Aplicar a cor do quadro também aos cartões. */
  onCards: boolean;
}

let state: BoardColorState = { colors: {}, onCards: false };
let started = false;
const listeners = new Set<() => void>();

function update(settings: { boardColors?: Record<string, string>; boardColorCards?: boolean }): void {
  const colors = settings.boardColors ?? {};
  const onCards = settings.boardColorCards === true;
  if (JSON.stringify(colors) === JSON.stringify(state.colors) && onCards === state.onCards) return;
  state = { colors, onCards };
  for (const listener of listeners) listener();
}

function start(): void {
  if (started) return;
  started = true;
  void getSettings()
    .then(update)
    .catch(() => undefined);
  watchSettings((next) => update(next));
}

function subscribe(listener: () => void): () => void {
  start();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function snapshot(): BoardColorState {
  return state;
}

/** Cores dos quadros e preferência de aplicá-las aos cartões (reativo). */
export function useBoardColors(): BoardColorState {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
