import { browser } from 'wxt/browser';
import {
  DEFAULT_DUE_SOON_DAYS,
  DEFAULT_STALE_DAYS,
  MAX_DATE_OFFSET_DAYS,
  MAX_DUE_SOON_DAYS,
  MAX_STALE_DAYS,
  defaultRules,
  isValidRuleTime,
  newRuleId,
  type Rule,
  type RuleAction,
  type RuleActionType,
  type RuleAttachmentState,
  type RuleChecklistState,
  type RuleMemberState,
  type RuleTextMatch,
  type RuleTrigger,
  type RuleTriggerType,
} from '../domain/rules';

const RULES_KEY = 'sei-flow:rules:v1';
const MAX_COMMENT_LENGTH = 4000;
const MAX_DESCRIPTION_LENGTH = 16000;
const MAX_NAME_LENGTH = 1000;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const ACTION_TYPES: ReadonlySet<RuleActionType> = new Set([
  'moveToList',
  'moveToPreviousList',
  'moveToBoard',
  'moveToTop',
  'moveToBottom',
  'addLabel',
  'removeLabel',
  'addMember',
  'removeMember',
  'setStartDate',
  'setDueDate',
  'clearDates',
  'addComment',
  'setDescription',
  'setCardName',
  'applyChecklist',
  'createFollowUpCard',
  'markComplete',
  'reopenCard',
  'archiveCard',
  'stopChain',
]);

const DUE_STATES = new Set(['any', 'overdue', 'today', 'soon', 'none', 'complete']);
const TEXT_MODES = new Set(['append', 'prepend', 'replace']);
const CHECKLIST_STATES = new Set<RuleChecklistState>(['any', 'has', 'none', 'incomplete', 'complete']);
const ATTACHMENT_STATES = new Set<RuleAttachmentState>(['any', 'has', 'none']);
const MEMBER_STATES = new Set<RuleMemberState>(['any', 'assigned', 'unassigned', 'specific']);

const TRIGGER_TYPES: ReadonlySet<RuleTriggerType> = new Set([
  'created',
  'completed',
  'reopened',
  'enterList',
  'leaveList',
  'enterAnyList',
  'seiUpdated',
  'seiAssigned',
  'seiMarkerAdded',
  'processLinked',
  'processUnlinked',
  'labelAdded',
  'labelRemoved',
  'memberAdded',
  'memberRemoved',
  'checklistItemCompleted',
  'checklistCompleted',
  'attachmentAdded',
  'dueDateChanged',
  'dueSoon',
  'overdue',
  'staleDays',
]);

const KNOWN_RULE_KEYS = new Set(['id', 'name', 'enabled', 'boardId', 'trigger', 'actions', 'requiresSeiLink']);
const KNOWN_TRIGGER_KEYS = new Set([
  'type',
  'listId',
  'listIds',
  'triggerLabelId',
  'triggerMemberId',
  'checkItemText',
  'dueWithinDays',
  'staleDays',
  'matchMode',
  'labelIds',
  'excludeLabelIds',
  'labelMode',
  'dueState',
  'textMatch',
  'seiProcessType',
  'seiSpecification',
  'seiMarker',
  'seiAssignee',
  'checklistState',
  'attachmentState',
  'memberState',
  'memberIds',
]);
const KNOWN_ACTION_KEYS = new Set([
  'type',
  'listId',
  'labelId',
  'labelName',
  'targetBoardId',
  'targetListId',
  'cloneCard',
  'keepSeiLinks',
  'memberId',
  'memberName',
  'templateId',
  'templateName',
  'days',
  'businessDays',
  'time',
  'fromCurrent',
  'onlyIfEmpty',
  'text',
  'mode',
]);

function pickUnknown(
  source: Record<string, unknown>,
  known: ReadonlySet<string>,
): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (known.has(key) || FORBIDDEN_KEYS.has(key) || value === undefined) continue;
    extra[key] = value;
  }
  return extra;
}

function sanitizeDays(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const days = Math.trunc(value);
  return Math.max(-MAX_DATE_OFFSET_DAYS, Math.min(MAX_DATE_OFFSET_DAYS, days));
}

function sanitizeStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()));
  return list;
}

function sanitizeTextMatch(value: unknown): RuleTextMatch | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const target =
    raw.target === 'name' || raw.target === 'description' || raw.target === 'both'
      ? raw.target
      : 'both';
  const mode =
    raw.mode === 'contains' || raw.mode === 'notContains' || raw.mode === 'startsWith'
      ? raw.mode
      : 'contains';
  const text = typeof raw.value === 'string' ? raw.value.slice(0, 500) : '';
  return { target, mode, value: text };
}

function sanitizeOptionalText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().slice(0, maxLength);
  return trimmed || undefined;
}

function sanitizeAction(value: unknown): RuleAction | null {
  if (!value || typeof value !== 'object') return null;
  const action = value as Record<string, unknown>;
  const type = action.type;
  if (typeof type !== 'string' || !ACTION_TYPES.has(type as RuleActionType)) {
    return null;
  }
  const maxText =
    type === 'setDescription'
      ? MAX_DESCRIPTION_LENGTH
      : type === 'setCardName' || type === 'createFollowUpCard'
        ? MAX_NAME_LENGTH
        : MAX_COMMENT_LENGTH;
  const text = typeof action.text === 'string' ? action.text.slice(0, maxText) : undefined;
  const mode =
    typeof action.mode === 'string' && TEXT_MODES.has(action.mode)
      ? (action.mode as RuleAction['mode'])
      : undefined;
  const time =
    typeof action.time === 'string' && action.time.trim() && isValidRuleTime(action.time)
      ? action.time.trim()
      : undefined;
  const extra = pickUnknown(action, KNOWN_ACTION_KEYS);
  const result: RuleAction = {
    ...extra,
    type: type as RuleActionType,
    listId: typeof action.listId === 'string' ? action.listId : undefined,
    labelId: typeof action.labelId === 'string' ? action.labelId : undefined,
    labelName: typeof action.labelName === 'string' ? action.labelName : undefined,
    targetBoardId:
      typeof action.targetBoardId === 'string' && action.targetBoardId.trim()
        ? action.targetBoardId.trim()
        : undefined,
    targetListId:
      typeof action.targetListId === 'string' && action.targetListId.trim()
        ? action.targetListId.trim()
        : undefined,
    cloneCard: action.cloneCard === true ? true : undefined,
    keepSeiLinks: typeof action.keepSeiLinks === 'boolean' ? action.keepSeiLinks : undefined,
    memberId:
      typeof action.memberId === 'string' && action.memberId.trim()
        ? action.memberId.trim()
        : undefined,
    memberName:
      typeof action.memberName === 'string' && action.memberName.trim()
        ? action.memberName.trim().slice(0, 120)
        : undefined,
    templateId:
      typeof action.templateId === 'string' && action.templateId.trim()
        ? action.templateId.trim()
        : undefined,
    templateName:
      typeof action.templateName === 'string' && action.templateName.trim()
        ? action.templateName.trim().slice(0, 120)
        : undefined,
    days: sanitizeDays(action.days),
    businessDays: action.businessDays === true ? true : undefined,
    time,
    fromCurrent: action.fromCurrent === true,
    onlyIfEmpty: action.onlyIfEmpty === true,
    mode,
    // Preserva o texto exatamente como digitado (espaços inclusive); só
    // descarta texto vazio.
    text: text && text.trim() ? text : undefined,
  };
  return result;
}

/** Migra regras antigas (sem quadro fixo) aproveitando o quadro que estiver salvo. */
function legacyBoardId(rule: Record<string, unknown>, actions: RuleAction[]): string {
  if (typeof rule.boardId === 'string' && rule.boardId) return rule.boardId;
  const trigger = (rule.trigger ?? {}) as Record<string, unknown>;
  if (typeof trigger.boardId === 'string' && trigger.boardId) return trigger.boardId;
  for (const action of actions) {
    const raw = action as unknown as Record<string, unknown>;
    if (typeof raw.boardId === 'string' && raw.boardId) return raw.boardId;
  }
  return '';
}

function sanitizeRule(value: unknown): Rule | null {
  if (!value || typeof value !== 'object') return null;
  const rule = value as Record<string, unknown>;
  const trigger = (rule.trigger ?? {}) as Record<string, unknown>;
  const rawTriggerType = trigger.type;
  // Regras antigas usavam "updated" para edição do cartão; agora o gatilho é a novidade do SEI.
  const triggerType = rawTriggerType === 'updated' ? 'seiUpdated' : rawTriggerType;
  if (typeof triggerType !== 'string' || !TRIGGER_TYPES.has(triggerType as RuleTriggerType)) {
    return null;
  }
  const actions = Array.isArray(rule.actions)
    ? rule.actions.map(sanitizeAction).filter((action): action is RuleAction => Boolean(action))
    : [];

  const extraRule = pickUnknown(rule, KNOWN_RULE_KEYS);
  const extraTrigger = pickUnknown(trigger, KNOWN_TRIGGER_KEYS);

  const dueWithinDays =
    typeof trigger.dueWithinDays === 'number' && Number.isFinite(trigger.dueWithinDays)
      ? Math.max(0, Math.min(MAX_DUE_SOON_DAYS, Math.trunc(trigger.dueWithinDays)))
      : triggerType === 'dueSoon'
        ? DEFAULT_DUE_SOON_DAYS
        : undefined;

  const staleDays =
    typeof trigger.staleDays === 'number' && Number.isFinite(trigger.staleDays)
      ? Math.max(1, Math.min(MAX_STALE_DAYS, Math.trunc(trigger.staleDays)))
      : triggerType === 'staleDays'
        ? DEFAULT_STALE_DAYS
        : undefined;

  return {
    ...extraRule,
    id: typeof rule.id === 'string' && rule.id ? rule.id : newRuleId(),
    name: typeof rule.name === 'string' ? rule.name.trim() : '',
    enabled: Boolean(rule.enabled),
    boardId: legacyBoardId(rule, actions),
    trigger: {
      ...extraTrigger,
      type: triggerType as RuleTriggerType,
      listId: typeof trigger.listId === 'string' ? trigger.listId : undefined,
      listIds: sanitizeStringArray(trigger.listIds),
      triggerLabelId:
        typeof trigger.triggerLabelId === 'string' && trigger.triggerLabelId.trim()
          ? trigger.triggerLabelId.trim()
          : undefined,
      triggerMemberId:
        typeof trigger.triggerMemberId === 'string' && trigger.triggerMemberId.trim()
          ? trigger.triggerMemberId.trim()
          : undefined,
      checkItemText: sanitizeOptionalText(trigger.checkItemText, 400),
      dueWithinDays,
      staleDays,
      matchMode:
        trigger.matchMode === 'any' ? 'any' : trigger.matchMode === 'all' ? 'all' : undefined,
      labelIds: sanitizeStringArray(trigger.labelIds),
      excludeLabelIds: sanitizeStringArray(trigger.excludeLabelIds),
      labelMode:
        trigger.labelMode === 'all' ? 'all' : trigger.labelMode === 'any' ? 'any' : undefined,
      dueState:
        typeof trigger.dueState === 'string' && DUE_STATES.has(trigger.dueState)
          ? (trigger.dueState as RuleTrigger['dueState'])
          : undefined,
      textMatch: sanitizeTextMatch(trigger.textMatch),
      seiProcessType: sanitizeOptionalText(trigger.seiProcessType, 400),
      seiSpecification: sanitizeOptionalText(trigger.seiSpecification, 400),
      seiMarker: sanitizeOptionalText(trigger.seiMarker, 400),
      seiAssignee: sanitizeOptionalText(trigger.seiAssignee, 400),
      checklistState:
        typeof trigger.checklistState === 'string' &&
        CHECKLIST_STATES.has(trigger.checklistState as RuleChecklistState)
          ? (trigger.checklistState as RuleChecklistState)
          : undefined,
      attachmentState:
        typeof trigger.attachmentState === 'string' &&
        ATTACHMENT_STATES.has(trigger.attachmentState as RuleAttachmentState)
          ? (trigger.attachmentState as RuleAttachmentState)
          : undefined,
      memberState:
        typeof trigger.memberState === 'string' &&
        MEMBER_STATES.has(trigger.memberState as RuleMemberState)
          ? (trigger.memberState as RuleMemberState)
          : undefined,
      memberIds: sanitizeStringArray(trigger.memberIds),
    },
    actions,
    requiresSeiLink: rule.requiresSeiLink !== false,
  };
}

export async function getRules(): Promise<Rule[]> {
  const stored = await browser.storage.local.get(RULES_KEY);
  const current = stored[RULES_KEY];
  if (!Array.isArray(current)) {
    const seeded = defaultRules();
    await browser.storage.local.set({ [RULES_KEY]: seeded });
    return seeded;
  }
  const rules = current.map(sanitizeRule).filter((rule): rule is Rule => Boolean(rule));
  return rules;
}

export async function saveRules(rules: Rule[]): Promise<Rule[]> {
  const sanitized = rules.map(sanitizeRule).filter((rule): rule is Rule => Boolean(rule));
  await browser.storage.local.set({ [RULES_KEY]: sanitized });
  return sanitized;
}

export async function clearRules(): Promise<void> {
  await browser.storage.local.remove(RULES_KEY);
}
