import { browser } from 'wxt/browser';
import type { TrelloCard } from '../domain/types';

const SYNC_KEY = 'sei-flow:sync:v1';

export interface CardSnapshot {
  idBoard: string;
  idList: string;
  previousListId?: string;
  dueComplete: boolean;
  name: string;
  description: string;
  due: string | null;
  labelIds: string[];
  idMembers?: string[];
  checklistItems?: number;
  checklistChecked?: number;
  attachmentCount?: number;
  links?: string[];
}

export type SyncSnapshot = Record<string, CardSnapshot>;

let memory: SyncSnapshot | null = null;

export function snapshotOf(card: TrelloCard, previous?: CardSnapshot): CardSnapshot {
  let previousListId = previous?.previousListId;
  if (previous && previous.idBoard === card.idBoard && previous.idList && previous.idList !== card.idList) {
    previousListId = previous.idList;
  } else if (previous && previous.idBoard !== card.idBoard) {
    previousListId = undefined;
  }
  return {
    idBoard: card.idBoard,
    idList: card.idList,
    previousListId,
    dueComplete: card.dueComplete,
    name: card.name,
    description: card.description,
    due: card.due,
    labelIds: card.labels.map((label) => label.id).sort(),
    idMembers: [...(card.idMembers ?? [])].sort(),
    checklistItems: card.checklistItems ?? 0,
    checklistChecked: card.checklistChecked ?? 0,
    attachmentCount: card.attachmentCount ?? 0,
    links: [...(card.links ?? [])].sort(),
  };
}

function sanitize(value: unknown): SyncSnapshot {
  if (!value || typeof value !== 'object') return {};
  const result: SyncSnapshot = {};
  for (const [id, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    if (typeof item.idList !== 'string') continue;
    result[id] = {
      idBoard: typeof item.idBoard === 'string' ? item.idBoard : '',
      idList: item.idList,
      previousListId:
        typeof item.previousListId === 'string' && item.previousListId.trim()
          ? item.previousListId.trim()
          : undefined,
      dueComplete: Boolean(item.dueComplete),
      name: typeof item.name === 'string' ? item.name : '',
      description: typeof item.description === 'string' ? item.description : '',
      due: typeof item.due === 'string' ? item.due : null,
      labelIds: Array.isArray(item.labelIds)
        ? item.labelIds.filter((label): label is string => typeof label === 'string').sort()
        : [],
      idMembers: Array.isArray(item.idMembers)
        ? item.idMembers.filter((member): member is string => typeof member === 'string').sort()
        : undefined,
      checklistItems:
        typeof item.checklistItems === 'number' && Number.isFinite(item.checklistItems)
          ? item.checklistItems
          : undefined,
      checklistChecked:
        typeof item.checklistChecked === 'number' && Number.isFinite(item.checklistChecked)
          ? item.checklistChecked
          : undefined,
      attachmentCount:
        typeof item.attachmentCount === 'number' && Number.isFinite(item.attachmentCount)
          ? item.attachmentCount
          : undefined,
      links: Array.isArray(item.links)
        ? item.links.filter((link): link is string => typeof link === 'string').sort()
        : undefined,
    };
  }
  return result;
}

export async function getSyncSnapshot(): Promise<SyncSnapshot> {
  if (memory) return { ...memory };
  try {
    const stored = await browser.storage.local.get(SYNC_KEY);
    memory = sanitize(stored[SYNC_KEY]);
  } catch {
    memory = {};
  }
  return { ...memory };
}

export async function getPreviousListId(cardId: string): Promise<string | undefined> {
  const snapshot = await getSyncSnapshot();
  return snapshot[cardId]?.previousListId;
}

async function persist(next: SyncSnapshot): Promise<void> {
  memory = next;
  try {
    await browser.storage.local.set({ [SYNC_KEY]: next });
  } catch {
    // snapshot é otimização; falhas não devem quebrar a sincronização
  }
}

/** Serializa alterações do snapshot para não perder merges concorrentes. */
let writeQueue: Promise<unknown> = Promise.resolve();

function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(task, task);
  writeQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** Guarda o estado atual dos cartões para comparar na próxima atualização. */
export function mergeSyncSnapshot(cards: TrelloCard[]): Promise<void> {
  return enqueueWrite(async () => {
    const current = await getSyncSnapshot();
    for (const card of cards) current[card.id] = snapshotOf(card, current[card.id]);
    await persist(current);
  });
}

/** Substitui o snapshot inteiro, removendo cartões que saíram do escopo. */
export function replaceSyncSnapshot(cards: TrelloCard[]): Promise<void> {
  return enqueueWrite(async () => {
    const current = await getSyncSnapshot();
    const next: SyncSnapshot = {};
    for (const card of cards) next[card.id] = snapshotOf(card, current[card.id]);
    await persist(next);
  });
}

export function forgetCards(cardIds: string[]): Promise<void> {
  return enqueueWrite(async () => {
    const current = await getSyncSnapshot();
    let changed = false;
    for (const id of cardIds) {
      if (id in current) {
        delete current[id];
        changed = true;
      }
    }
    if (changed) await persist(current);
  });
}

export function clearSyncSnapshot(): Promise<void> {
  return enqueueWrite(async () => {
    memory = {};
    try {
      await browser.storage.local.remove(SYNC_KEY);
    } catch {
      // ignora
    }
  });
}
