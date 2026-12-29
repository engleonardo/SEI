import type { TrelloCard } from '../domain/types';
import type { ProcessCatalog } from '../storage/processes';

export const BULK_IMPORT_MAX_BATCH = 50;
export const BULK_IMPORT_CONFIRM_THRESHOLD = 15;

export type TitleTemplate = 'spec_or_type' | 'type_and_spec' | 'number_and_spec' | 'number_only';

export const TITLE_TEMPLATE_OPTIONS: Array<{ value: TitleTemplate; label: string }> = [
  { value: 'spec_or_type', label: 'Especificação (ou tipo)' },
  { value: 'type_and_spec', label: 'Tipo — Especificação' },
  { value: 'number_and_spec', label: 'Número — Especificação' },
  { value: 'number_only', label: 'Somente número do processo' },
];

export interface BulkImportCandidate {
  number: string;
  specification: string;
  processType: string;
  url: string;
  origin: string;
  unread: boolean;
  assignee?: string;
  markers?: string[];
  checkedInSei?: boolean;
  existingCardCount: number;
}

export interface BulkImportFilter {
  search: string;
  markers: string[];
  assignee: string;
  processType: string;
  onlyWithoutCard: boolean;
  onlyUnread: boolean;
  onlyCheckedInSei: boolean;
}

export interface ImportFacetOption {
  value: string;
  label: string;
  count: number;
}

export interface ImportFacets {
  markers: ImportFacetOption[];
  assignees: ImportFacetOption[];
  types: ImportFacetOption[];
}

export const DEFAULT_BULK_IMPORT_FILTER: BulkImportFilter = {
  search: '',
  markers: [],
  assignee: '',
  processType: '',
  onlyWithoutCard: true,
  onlyUnread: false,
  onlyCheckedInSei: false,
};

function singleLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function formatImportedCardTitle(
  record: Pick<BulkImportCandidate, 'number' | 'specification' | 'processType'>,
  template: TitleTemplate,
): string {
  const number = singleLine(record.number);
  const spec = singleLine(record.specification);
  const type = singleLine(record.processType);

  if (template === 'number_only') {
    return number || 'Novo cartão';
  }
  if (template === 'number_and_spec') {
    if (number && spec) return `${number} — ${spec}`;
    if (number && type) return `${number} — ${type}`;
    return number || spec || type || 'Novo cartão';
  }
  if (template === 'type_and_spec') {
    if (type && spec) return `${type} — ${spec}`;
    return spec || type || (number ? `SEI ${number}` : 'Novo cartão');
  }
  // spec_or_type
  return spec || type || (number ? `SEI ${number}` : 'Novo cartão');
}

export function formatImportedCardDescription(
  record: Pick<BulkImportCandidate, 'processType' | 'assignee' | 'markers'>,
  includeMetadata: boolean,
): string {
  if (!includeMetadata) return '';
  const lines: string[] = [];
  const type = singleLine(record.processType);
  const assignee = singleLine(record.assignee ?? '');
  const markers = (record.markers ?? []).map(singleLine).filter(Boolean);

  if (type) lines.push(`Tipo: ${type}`);
  if (assignee) lines.push(`Atribuído a: ${assignee}`);
  if (markers.length > 0) lines.push(`Marcadores: ${markers.join(', ')}`);

  return lines.join('\n');
}

export function buildCardCountByProcess(existingCards: readonly TrelloCard[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const card of existingCards) {
    for (const processNumber of card.links) {
      counts.set(processNumber, (counts.get(processNumber) ?? 0) + 1);
    }
  }
  return counts;
}

export function buildCandidatesFromCatalog(
  catalog: ProcessCatalog,
  existingCards: readonly TrelloCard[],
): BulkImportCandidate[] {
  const counts = buildCardCountByProcess(existingCards);
  return Object.values(catalog)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((record) => ({
      number: record.number,
      specification: record.specification,
      processType: record.processType,
      url: record.url,
      origin: record.origin,
      unread: Boolean(record.unread && !record.acknowledged),
      assignee: record.assignee,
      markers: record.markers,
      existingCardCount: counts.get(record.number) ?? 0,
    }));
}

export function filterImportCandidates(
  candidates: readonly BulkImportCandidate[],
  filter: BulkImportFilter,
): BulkImportCandidate[] {
  const needle = filter.search.trim().toLocaleLowerCase('pt-BR');
  const wantedMarkers = filter.markers
    .map((item) => item.trim().toLocaleLowerCase('pt-BR'))
    .filter(Boolean);
  const wantedAssignee = filter.assignee.trim().toLocaleLowerCase('pt-BR');
  const wantedType = filter.processType.trim();

  return candidates.filter((candidate) => {
    if (filter.onlyWithoutCard && candidate.existingCardCount > 0) return false;
    if (filter.onlyUnread && !candidate.unread) return false;
    if (filter.onlyCheckedInSei && !candidate.checkedInSei) return false;

    if (wantedMarkers.length > 0) {
      const candidateMarkers = (candidate.markers ?? []).map((item) =>
        item.trim().toLocaleLowerCase('pt-BR'),
      );
      if (!wantedMarkers.some((marker) => candidateMarkers.includes(marker))) return false;
    }

    if (wantedAssignee) {
      const assignee = (candidate.assignee ?? '').trim().toLocaleLowerCase('pt-BR');
      if (filter.assignee === '__none__') {
        if (assignee) return false;
      } else if (assignee !== wantedAssignee) {
        return false;
      }
    }

    if (wantedType) {
      const processType = candidate.processType.trim();
      if (wantedType === '__none__') {
        if (processType) return false;
      } else if (processType !== wantedType) {
        return false;
      }
    }

    if (!needle) return true;
    const haystack = [
      candidate.number,
      candidate.specification,
      candidate.processType,
      candidate.assignee ?? '',
      ...(candidate.markers ?? []),
    ]
      .join(' ')
      .toLocaleLowerCase('pt-BR');
    return haystack.includes(needle);
  });
}

function toSortedFacets(map: Map<string, { label: string; count: number }>): ImportFacetOption[] {
  return Array.from(map.entries())
    .map(([value, info]) => ({ value, label: info.label, count: info.count }))
    .sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'));
}

export function extractImportFacets(candidates: readonly BulkImportCandidate[]): ImportFacets {
  const markers = new Map<string, { label: string; count: number }>();
  const assignees = new Map<string, { label: string; count: number }>();
  const types = new Map<string, { label: string; count: number }>();

  for (const candidate of candidates) {
    const seenMarkers = new Set<string>();
    for (const marker of candidate.markers ?? []) {
      const label = marker.trim();
      if (!label) continue;
      const key = label.toLocaleLowerCase('pt-BR');
      if (seenMarkers.has(key)) continue;
      seenMarkers.add(key);
      const current = markers.get(key);
      if (current) current.count += 1;
      else markers.set(key, { label, count: 1 });
    }

    const assignee = (candidate.assignee ?? '').trim();
    if (assignee) {
      const key = assignee.toLocaleLowerCase('pt-BR');
      const current = assignees.get(key);
      if (current) current.count += 1;
      else assignees.set(key, { label: assignee, count: 1 });
    }

    const processType = candidate.processType.trim();
    if (processType) {
      const current = types.get(processType);
      if (current) current.count += 1;
      else types.set(processType, { label: processType, count: 1 });
    }
  }

  return {
    markers: toSortedFacets(markers),
    assignees: toSortedFacets(assignees),
    types: toSortedFacets(types),
  };
}
