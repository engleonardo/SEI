import type {
  BulkLinkResult,
  CardPatch,
  ConnectionInfo,
  Settings,
  TrelloAttachment,
  TrelloBoard,
  TrelloCard,
  TrelloChecklist,
  TrelloChecklistItem,
  TrelloComment,
  TrelloLabel,
  TrelloList,
  TrelloMember,
} from '../domain/types';
import type { LastActionTab } from '../storage/last-tab';
import type { ProcessRecord } from '../storage/processes';
import type { Rule, RuleRun } from '../domain/rules';
import type { RuleStats } from '../storage/rule-stats';
import type { RuleLogEntry } from '../storage/rule-log';
import type { LinkCandidate } from '../link/scan';
import type { ImportResult, SettingsBackup } from '../storage/backup';
import type { MirrorGroup } from '../storage/mirrors';
import type { ChecklistTemplate } from '../storage/checklist-templates';
import type { AuthStatus } from '../auth/session';
import type { SyncResult } from '../sync/config';
import type { UpdateStatus } from '../updates/checker';

export interface RpcMap {
  'settings:get': { payload: undefined; result: Settings };
  'settings:save': { payload: Partial<Settings>; result: Settings };
  'settings:test-connection': { payload: undefined; result: ConnectionInfo };
  'auth:status': { payload: undefined; result: AuthStatus };
  'auth:start': { payload: undefined; result: undefined };
  'auth:finish': { payload: undefined; result: undefined };
  'auth:logout': { payload: { clearManual?: boolean } | undefined; result: AuthStatus };
  'sync:config': { payload: { force?: boolean } | undefined; result: SyncResult };
  'settings:clear-cache': { payload: undefined; result: { cleared: true } };
  'settings:export': {
    payload: { includeCredentials: boolean; includeRules?: boolean; includeTemplates?: boolean };
    result: SettingsBackup;
  };
  'settings:import': {
    payload: {
      data: unknown;
      importRules?: boolean;
      importTemplates?: boolean;
      strategy?: 'create' | 'existing';
    };
    result: ImportResult;
  };
  'options:open': { payload: { tab?: string } | undefined; result: undefined };
  'dashboard:open': { payload: undefined; result: undefined };
  'trello:boards': { payload: { fresh?: boolean } | undefined; result: TrelloBoard[] };
  'trello:lists': { payload: { boardId: string; fresh?: boolean }; result: TrelloList[] };
  'trello:update-list': { payload: { listId: string; pos: number }; result: TrelloList };
  'trello:board-cards': {
    payload: { boardId: string; fresh?: boolean; forceFull?: boolean };
    result: TrelloCard[];
  };
  'trello:board-cards-cache': { payload: { boardId: string }; result: TrelloCard[] | null };
  'trello:card': { payload: { cardId: string; fresh?: boolean }; result: TrelloCard };
  'trello:cards-for-process': {
    payload: { processNumber: string; fresh?: boolean };
    result: TrelloCard[];
  };
  'trello:cards-for-process-cache': {
    payload: { processNumber: string };
    result: TrelloCard[] | null;
  };
  'trello:all-linked-cards': {
    payload: { fresh?: boolean; forceFull?: boolean } | undefined;
    result: TrelloCard[];
  };
  'trello:all-linked-cards-cache': { payload: undefined; result: TrelloCard[] | null };
  'trello:search-cards': { payload: { query: string }; result: TrelloCard[] };
  'trello:unlinked-candidates': {
    payload: { boardId: string };
    result: LinkCandidate[];
  };
  'trello:create-card': {
    payload: {
      name: string;
      description?: string;
      processNumber?: string;
      boardId?: string;
      listId?: string;
      start?: string | null;
      due?: string | null;
      labelIds?: string[];
    };
    result: TrelloCard;
  };
  'trello:update-card': { payload: { cardId: string; patch: CardPatch }; result: TrelloCard };
  'trello:delete-card': { payload: { cardId: string; deleteMirrors?: boolean }; result: undefined };
  'trello:link-cards': {
    payload: { cardIds: string[]; processNumber: string };
    result: BulkLinkResult[];
  };
  'trello:link-cards-bulk': {
    payload: { cardIds: string[]; processNumbers: string[] };
    result: BulkLinkResult[];
  };
  'trello:unlink-card': {
    payload: { cardId: string; processNumber: string };
    result: TrelloCard;
  };
  'trello:board-labels': { payload: { boardId: string; fresh?: boolean }; result: TrelloLabel[] };
  'trello:board-members': { payload: { boardId: string; fresh?: boolean }; result: TrelloMember[] };
  'trello:attachments': { payload: { cardId: string }; result: TrelloAttachment[] };
  'trello:add-attachment-url': {
    payload: { cardId: string; url: string; name?: string };
    result: TrelloAttachment;
  };
  'trello:delete-attachment': {
    payload: { cardId: string; attachmentId: string };
    result: undefined;
  };
  'trello:copy-card': { payload: { cardId: string; listId: string }; result: TrelloCard };
  'trello:copy-board': { payload: { boardId: string; name: string }; result: TrelloBoard };
  'trello:create-board': { payload: { name: string }; result: TrelloBoard };
  'trello:rename-board': { payload: { boardId: string; name: string }; result: TrelloBoard };
  'trello:create-list': { payload: { boardId: string; name: string }; result: TrelloList };
  'trello:rename-list': {
    payload: { boardId: string; listId: string; name: string };
    result: TrelloList;
  };
  'trello:mirror-card': {
    payload: { cardId: string; listId: string };
    result: { card: TrelloCard; group: MirrorGroup };
  };
  'mirrors:status': { payload: { cardId: string }; result: MirrorGroup | null };
  'mirrors:remove': { payload: { cardId: string }; result: undefined };
  'mirrors:sync': { payload: undefined; result: { updated: number } };
  'trello:create-label': {
    payload: { boardId: string; name: string; color: string };
    result: TrelloLabel;
  };
  'trello:update-label': {
    payload: { boardId: string; labelId: string; name?: string; color?: string };
    result: TrelloLabel;
  };
  'trello:delete-label': {
    payload: { boardId: string; labelId: string };
    result: undefined;
  };
  'trello:add-label': { payload: { cardId: string; labelId: string }; result: TrelloCard };
  'trello:remove-label': { payload: { cardId: string; labelId: string }; result: TrelloCard };
  'trello:checklists': { payload: { cardId: string; fresh?: boolean }; result: TrelloChecklist[] };
  'trello:create-checklist': {
    payload: { cardId: string; name: string };
    result: TrelloChecklist[];
  };
  'trello:add-check-item': {
    payload: { checklistId: string; name: string };
    result: TrelloChecklistItem;
  };
  'trello:update-check-item': {
    payload: {
      cardId: string;
      checkItemId: string;
      state?: 'complete' | 'incomplete';
      name?: string;
      pos?: number;
      itemName?: string;
    };
    result: undefined;
  };
  'trello:delete-check-item': {
    payload: { checklistId: string; checkItemId: string };
    result: undefined;
  };
  'trello:delete-checklist': { payload: { checklistId: string }; result: undefined };
  'trello:apply-checklist-template': {
    payload: { cardId: string; name: string; items: string[] };
    result: TrelloChecklist[];
  };
  'checklists:templates': { payload: undefined; result: ChecklistTemplate[] };
  'checklists:template-save': {
    payload: { id?: string; name: string; items: string[] };
    result: ChecklistTemplate[];
  };
  'checklists:template-delete': { payload: { id: string }; result: ChecklistTemplate[] };
  'trello:card-comments': { payload: { cardId: string }; result: TrelloComment[] };
  'trello:add-comment': {
    payload: { cardId: string; text: string };
    result: TrelloComment;
  };
  'activation:add-origin': { payload: { origin: string }; result: Settings };
  'activation:remove-origin': { payload: { origin: string }; result: Settings };
  'activation:set-all-sites': { payload: { enabled: boolean }; result: Settings };
  'activation:inject-tab': { payload: { tabId: number }; result: undefined };
  'activation:status': {
    payload: { url: string };
    result: { activated: boolean; allSites: boolean; origin: string | null };
  };
  'activation:last-tab': { payload: undefined; result: LastActionTab | null };
  'rules:list': { payload: undefined; result: Rule[] };
  'rules:save': { payload: { rules: Rule[] }; result: Rule[] };
  'rules:apply-now': {
    payload: { ruleId: string; dryRun?: boolean };
    result: { applied: number; total: number; failed?: number };
  };
  'rules:preview-apply': {
    payload: { ruleId: string };
    result: {
      applied: number;
      total: number;
      items: Array<{ cardId: string; cardName: string; listName: string; changes: string[] }>;
    };
  };
  'rules:test-card': {
    payload: { rule: Rule; cardId: string };
    result: {
      matched: boolean;
      wouldChange: boolean;
      triggerMatches: boolean;
      reasons: Array<{ id: string; label: string; passed: boolean; detail: string }>;
      changes: string[];
    };
  };
  'rules:runs': { payload: undefined; result: RuleRun[] };
  'rules:last-run': { payload: undefined; result: RuleRun | null };
  'rules:stats': { payload: undefined; result: RuleStats };
  'rules:clear-stats': { payload: undefined; result: RuleStats };
  'rules:log': { payload: undefined; result: RuleLogEntry[] };
  'rules:clear-log': { payload: undefined; result: RuleLogEntry[] };
  'rules:undo': {
    payload: { runId?: string } | undefined;
    result: { reverted: number; total: number; cards: number };
  };
  'processes:list': { payload: undefined; result: ProcessRecord[] };
  'processes:upsert': {
    payload: { processes: Array<Partial<ProcessRecord> & { number: string }> };
    result: { updated: number; total: number; rulesApplied: number; rulesFailed?: number };
  };
  'updates:status': { payload: undefined; result: UpdateStatus };
  'updates:check': {
    payload: { force?: boolean } | undefined;
    result: UpdateStatus & { browserCheck?: string };
  };
  'updates:mark-seen': { payload: { version: string }; result: UpdateStatus };
  'updates:dismiss': { payload: { version: string }; result: UpdateStatus };
}

export type RpcType = keyof RpcMap;

export interface RpcRequest<T extends RpcType = RpcType> {
  rpc: T;
  payload: RpcMap[T]['payload'];
}

export type RpcSuccess<T> = { ok: true; data: T };
export type RpcFailure = { ok: false; error: { code: string; message: string } };
export type RpcResponse<T> = RpcSuccess<T> | RpcFailure;

export function isRpcRequest(value: unknown): value is RpcRequest {
  return Boolean(
    value &&
    typeof value === 'object' &&
    'rpc' in value &&
    typeof (value as { rpc?: unknown }).rpc === 'string',
  );
}
