import { browser } from 'wxt/browser';
import { normalizeProcessNumber } from '../domain/process';
import { normalizeOrigin } from './settings';

const PROCESSES_KEY = 'sei-flow:processes:v1';
const SEEN_KEY = 'sei-flow:seen:v1';
const MAX_PROCESSES = 4000;
const MAX_SEEN = 400;

export interface ProcessRecord {
  number: string;
  specification: string;
  processType: string;
  url: string;
  origin: string;
  unread: boolean;
  /** Usuário atribuído ao processo no SEI (quando exibido na lista). */
  assignee?: string;
  /** Marcadores do processo no SEI (quando exibidos na lista). */
  markers?: string[];
  /** Usuário já viu/dispensou a novidade sem que o SEI tenha marcado como lido. */
  acknowledged?: boolean;
  /** Regras de "processo atualizado" já avaliadas para a novidade atual. */
  seiRuleHandled?: boolean;
  /** Quando a novidade atual começou (para saber se a ciência de outro navegador vale). */
  unreadSince?: number;
  updatedAt: number;
}

export type ProcessCatalog = Record<string, ProcessRecord>;

function sanitizeMarkers(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().slice(0, 80);
    if (!clean) continue;
    const key = clean.toLocaleLowerCase('pt-BR');
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
    if (result.length >= 10) break;
  }
  return result.length > 0 ? result : undefined;
}

function sameMarkers(a?: string[], b?: string[]): boolean {
  const listA = a ?? [];
  const listB = b ?? [];
  if (listA.length !== listB.length) return false;
  return listA.every((item, index) => item === listB[index]);
}

function sanitizeRecord(value: unknown, fallbackNumber?: string): ProcessRecord | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<ProcessRecord>;
  const number = normalizeProcessNumber(raw.number ?? fallbackNumber) ?? '';
  if (!number) return null;

  let url = typeof raw.url === 'string' ? raw.url.trim() : '';
  if (url && !/^https?:\/\//i.test(url)) url = '';
  const origin =
    (typeof raw.origin === 'string' ? normalizeOrigin(raw.origin) : null) ??
    (url ? normalizeOrigin(url) : null) ??
    '';

  const assignee = typeof raw.assignee === 'string' ? raw.assignee.trim().slice(0, 80) : '';
  const markers = sanitizeMarkers(raw.markers);

  return {
    number,
    specification: typeof raw.specification === 'string' ? raw.specification.trim() : '',
    processType: typeof raw.processType === 'string' ? raw.processType.trim() : '',
    url,
    origin,
    unread: Boolean(raw.unread),
    assignee: assignee || undefined,
    markers,
    acknowledged: Boolean(raw.acknowledged),
    seiRuleHandled: Boolean(raw.seiRuleHandled),
    unreadSince:
      typeof raw.unreadSince === 'number' && Number.isFinite(raw.unreadSince)
        ? raw.unreadSince
        : undefined,
    updatedAt:
      typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
        ? raw.updatedAt
        : Date.now(),
  };
}

export async function getProcessCatalog(): Promise<ProcessCatalog> {
  try {
    const stored = await browser.storage.local.get(PROCESSES_KEY);
    const value = stored[PROCESSES_KEY];
    if (!value || typeof value !== 'object') return {};
    const catalog: ProcessCatalog = {};
    for (const [key, record] of Object.entries(value as Record<string, unknown>)) {
      const sanitized = sanitizeRecord(record, key);
      if (sanitized) catalog[sanitized.number] = sanitized;
    }
    return catalog;
  } catch {
    return {};
  }
}

export async function listProcessRecords(): Promise<ProcessRecord[]> {
  const catalog = await getProcessCatalog();
  return Object.values(catalog).sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function upsertProcessRecords(
  records: Array<Partial<ProcessRecord> & { number: string }>,
): Promise<{
  updated: number;
  total: number;
  unread: string[];
  pending: string[];
  assignedChanged: string[];
  markersAdded: string[];
}> {
  const catalog = await getProcessCatalog();
  let updated = 0;
  const now = Date.now();
  const unread: string[] = [];
  const pending: string[] = [];
  const assignedChanged: string[] = [];
  const markersAdded: string[] = [];
  const newlySeen: string[] = [];

  for (const input of records) {
    const sanitized = sanitizeRecord({ ...input, updatedAt: now }, input.number);
    if (!sanitized) continue;
    const previous = catalog[sanitized.number];
    const sourceUnread =
      input.unread === undefined ? (previous?.unread ?? false) : sanitized.unread;
    // Uma novidade nova no SEI sempre volta a aparecer, mesmo que a anterior
    // tenha sido dispensada pelo usuário.
    const sourceTransition = Boolean(previous && !previous.unread && sourceUnread);
    const acknowledged = sourceTransition
      ? false
      : input.acknowledged === true
        ? true
        : input.unread === false
          ? false
          : (previous?.acknowledged ?? false);
    const seiRuleHandled = sourceTransition
      ? false
      : input.unread === false
        ? false
        : (previous?.seiRuleHandled ?? false);

    const unreadSince = sourceTransition
      ? now
      : input.unread === false || !sourceUnread
        ? undefined
        : (previous?.unreadSince ?? previous?.updatedAt ?? now);
    const assignee =
      input.assignee !== undefined ? sanitized.assignee : previous?.assignee;
    const markers =
      input.markers !== undefined ? sanitized.markers : previous?.markers;
    if (previous) {
      const prevAssignee = (previous.assignee ?? '').trim().toLocaleLowerCase('pt-BR');
      const nextAssignee = (assignee ?? '').trim().toLocaleLowerCase('pt-BR');
      if (input.assignee !== undefined && nextAssignee && nextAssignee !== prevAssignee) {
        assignedChanged.push(sanitized.number);
      }
      if (input.markers !== undefined && markers && markers.length > 0) {
        const prevMarkers = new Set(
          (previous.markers ?? []).map((item) => item.trim().toLocaleLowerCase('pt-BR')),
        );
        if (markers.some((item) => !prevMarkers.has(item.trim().toLocaleLowerCase('pt-BR')))) {
          markersAdded.push(sanitized.number);
        }
      }
    }
    const next: ProcessRecord = {
      ...previous,
      ...sanitized,
      // `unread` é o estado da fonte (SEI); `acknowledged` é só a ciência do usuário.
      unread: sourceUnread,
      acknowledged,
      // A regra roda uma vez por novidade, mesmo que ela tenha sido detectada
      // tarde (ex.: extensão fechada no momento da atualização).
      seiRuleHandled,
      unreadSince,
      specification: sanitized.specification || previous?.specification || '',
      processType: sanitized.processType || previous?.processType || '',
      url: sanitized.url || previous?.url || '',
      origin: sanitized.origin || previous?.origin || '',
      assignee,
      markers,
    };
    if (next.unread && !next.seiRuleHandled) pending.push(next.number);
    if (
      (input.acknowledged === true && !previous?.acknowledged) ||
      (input.unread === false && previous?.acknowledged)
    ) {
      newlySeen.push(next.number);
    }
    if (
      previous &&
      previous.specification === next.specification &&
      previous.processType === next.processType &&
      previous.url === next.url &&
      previous.origin === next.origin &&
      previous.unread === next.unread &&
      (previous.assignee ?? '') === (next.assignee ?? '') &&
      sameMarkers(previous.markers, next.markers) &&
      Boolean(previous.acknowledged) === Boolean(next.acknowledged) &&
      Boolean(previous.seiRuleHandled) === Boolean(next.seiRuleHandled)
    ) {
      continue;
    }
    // Só conta como novidade quando o processo já era conhecido e passou a ter atualização.
    if (sourceTransition) {
      unread.push(next.number);
    }
    catalog[sanitized.number] = next;
    updated += 1;
  }

  if (updated > 0) {
    const entries = Object.values(catalog)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_PROCESSES);
    const trimmed: ProcessCatalog = {};
    for (const entry of entries) trimmed[entry.number] = entry;
    try {
      await browser.storage.local.set({ [PROCESSES_KEY]: trimmed });
    } catch {
      return {
        updated: 0,
        total: Object.keys(catalog).length,
        unread: [],
        pending: [],
        assignedChanged: [],
        markersAdded: [],
      };
    }
  }

  if (newlySeen.length > 0) {
    await mergeSeenProcesses(
      Object.fromEntries(newlySeen.map((number) => [number, now])),
    );
  }

  return { updated, total: Object.keys(catalog).length, unread, pending, assignedChanged, markersAdded };
}

/** Processos já vistos, por navegador conta, usados para sincronizar a ciência. */
export async function getSeenProcesses(): Promise<Record<string, number>> {
  try {
    const stored = await browser.storage.local.get(SEEN_KEY);
    const value = stored[SEEN_KEY];
    if (!value || typeof value !== 'object') return {};
    const result: Record<string, number> = {};
    for (const [number, at] of Object.entries(value as Record<string, unknown>)) {
      if (typeof at === 'number' && Number.isFinite(at)) result[number] = at;
    }
    return result;
  } catch {
    return {};
  }
}

/** Une o mapa recebido ao local, mantendo o horário mais recente de cada processo. */
export async function mergeSeenProcesses(
  incoming: Record<string, number>,
): Promise<Record<string, number>> {
  const current = await getSeenProcesses();
  let changed = false;
  for (const [number, at] of Object.entries(incoming)) {
    if (typeof at !== 'number' || !Number.isFinite(at)) continue;
    if (!current[number] || at > current[number]) {
      current[number] = at;
      changed = true;
    }
  }
  if (!changed) return current;
  const trimmed = Object.fromEntries(
    Object.entries(current)
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_SEEN),
  );
  try {
    await browser.storage.local.set({ [SEEN_KEY]: trimmed });
  } catch {
    // seen é só para sincronizar ciência; falhas não quebram o uso local
  }
  return trimmed;
}

/**
 * Aplica a ciência vinda de outro navegador. Só marca como visto o processo
 * cuja novidade atual começou antes (ou no mesmo instante) da ciência remota;
 * assim uma novidade nova depois disso continua aparecendo.
 */
export async function applySeenProcesses(seen: Record<string, number>): Promise<boolean> {
  const catalog = await getProcessCatalog();
  let changed = false;
  for (const [number, at] of Object.entries(seen)) {
    const record = catalog[number];
    if (!record || !record.unread || record.acknowledged) continue;
    const since = record.unreadSince ?? record.updatedAt ?? 0;
    if (at >= since) {
      catalog[number] = { ...record, acknowledged: true };
      changed = true;
    }
  }
  if (!changed) return false;
  try {
    await browser.storage.local.set({ [PROCESSES_KEY]: catalog });
  } catch {
    return false;
  }
  return true;
}

/**
 * Marca que as regras de "processo atualizado" já foram avaliadas nesta
 * novidade. Evita repetir comentários/datas quando a lista do SEI é relida.
 */
export async function markSeiRulesHandled(numbers: string[]): Promise<void> {
  const targets = new Set(
    numbers
      .map((number) => normalizeProcessNumber(number))
      .filter((number): number is string => Boolean(number)),
  );
  if (targets.size === 0) return;

  const catalog = await getProcessCatalog();
  let changed = false;
  for (const number of targets) {
    const record = catalog[number];
    if (!record || !record.unread || record.seiRuleHandled) continue;
    catalog[number] = { ...record, seiRuleHandled: true };
    changed = true;
  }
  if (!changed) return;

  try {
    await browser.storage.local.set({ [PROCESSES_KEY]: catalog });
  } catch {
    // Na próxima leitura da lista a regra é avaliada de novo.
  }
}

export async function clearProcesses(): Promise<void> {
  await browser.storage.local.remove([PROCESSES_KEY, SEEN_KEY]);
}

