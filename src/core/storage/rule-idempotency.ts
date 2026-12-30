import { browser } from 'wxt/browser';

const IDEMPOTENCY_KEY = 'sei-flow:rule-idempotency:v1';
const MAX_ENTRIES = 1500;

type Ledger = Record<string, number>;

let writeQueue: Promise<unknown> = Promise.resolve();

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(task, task);
  writeQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export function seiRuleKey(
  processNumber: string,
  unreadSince: number,
  cardId: string,
  ruleId: string,
): string {
  return `sei:${processNumber}|${unreadSince}|${cardId}|${ruleId}`;
}

export function dueRuleKey(
  triggerType: 'dueSoon' | 'overdue',
  cardId: string,
  due: string,
  ruleId: string,
): string {
  return `due:${triggerType}|${cardId}|${due}|${ruleId}`;
}

export function staleRuleKey(cardId: string, lastActivity: string, ruleId: string): string {
  return `stale:${cardId}|${lastActivity}|${ruleId}`;
}

export function seiAssignedRuleKey(
  processNumber: string,
  assignee: string,
  cardId: string,
  ruleId: string,
): string {
  return `sei-assigned:${processNumber}|${assignee.trim().toLocaleLowerCase('pt-BR')}|${cardId}|${ruleId}`;
}

export function seiMarkerRuleKey(
  processNumber: string,
  markerSignature: string,
  cardId: string,
  ruleId: string,
): string {
  return `sei-marker:${processNumber}|${markerSignature}|${cardId}|${ruleId}`;
}

export function checkItemRuleKey(cardId: string, checkItemId: string): string {
  return `checkitem:${cardId}|${checkItemId}`;
}

function sanitizeLedger(value: unknown): Ledger {
  if (!value || typeof value !== 'object') return {};
  const result: Ledger = {};
  for (const [key, at] of Object.entries(value as Record<string, unknown>)) {
    if (key && typeof at === 'number' && Number.isFinite(at)) {
      result[key] = at;
    }
  }
  return result;
}

async function readLedger(): Promise<Ledger> {
  try {
    const stored = await browser.storage.local.get(IDEMPOTENCY_KEY);
    return sanitizeLedger(stored[IDEMPOTENCY_KEY]);
  } catch {
    return {};
  }
}

export async function getFiredRuleKeys(): Promise<Set<string>> {
  const ledger = await readLedger();
  return new Set(Object.keys(ledger));
}

export function markRulesFired(keys: string[], now = Date.now()): Promise<void> {
  const unique = Array.from(new Set(keys.filter(Boolean)));
  if (unique.length === 0) return Promise.resolve();
  return enqueue(async () => {
    const ledger = await readLedger();
    for (const key of unique) ledger[key] = now;
    const entries = Object.entries(ledger);
    let next: Ledger = ledger;
    if (entries.length > MAX_ENTRIES) {
      entries.sort((a, b) => b[1] - a[1]);
      next = Object.fromEntries(entries.slice(0, MAX_ENTRIES));
    }
    try {
      await browser.storage.local.set({ [IDEMPOTENCY_KEY]: next });
    } catch {
      // falha de persistência não bloqueia a execução atual
    }
  });
}

export function clearRuleIdempotency(): Promise<void> {
  return enqueue(async () => {
    try {
      await browser.storage.local.remove(IDEMPOTENCY_KEY);
    } catch {
      // ignora
    }
  });
}
