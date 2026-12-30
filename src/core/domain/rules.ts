export type RuleTriggerType =
  | 'created'
  | 'completed'
  | 'reopened'
  | 'enterList'
  | 'leaveList'
  | 'enterAnyList'
  | 'seiUpdated'
  | 'seiAssigned'
  | 'seiMarkerAdded'
  | 'processLinked'
  | 'processUnlinked'
  | 'labelAdded'
  | 'labelRemoved'
  | 'memberAdded'
  | 'memberRemoved'
  | 'checklistItemCompleted'
  | 'checklistCompleted'
  | 'attachmentAdded'
  | 'dueDateChanged'
  | 'dueSoon'
  | 'overdue'
  | 'staleDays';

/** Condição de prazo avaliada junto com o gatilho. */
export type RuleDueState = 'any' | 'overdue' | 'today' | 'soon' | 'none' | 'complete';

/** Como o texto é aplicado na descrição ou no nome. */
export type RuleTextMode = 'append' | 'prepend' | 'replace';

export type RuleConditionMatchMode = 'all' | 'any';

export interface RuleTextMatch {
  target: 'name' | 'description' | 'both';
  mode: 'contains' | 'notContains' | 'startsWith';
  value: string;
}

export type RuleChecklistState = 'any' | 'has' | 'none' | 'incomplete' | 'complete';
export type RuleAttachmentState = 'any' | 'has' | 'none';
export type RuleMemberState = 'any' | 'assigned' | 'unassigned' | 'specific';

export interface RuleTrigger {
  type: RuleTriggerType;
  /** Lista do quadro da regra que dispara `enterList`/`leaveList` ou filtra os demais gatilhos. */
  listId?: string;
  /** Múltiplas listas aceitas pelo gatilho (ex.: `enterList`, `leaveList` ou filtro de escopo). */
  listIds?: string[];
  /** Etiqueta específica para `labelAdded`/`labelRemoved` (vazio = qualquer etiqueta). */
  triggerLabelId?: string;
  /** Membro específico para `memberAdded`/`memberRemoved` (vazio = qualquer membro). */
  triggerMemberId?: string;
  /** Substrings separadas por vírgula para `checklistItemCompleted` (vazio = qualquer item). */
  checkItemText?: string;
  /** Dias de antecedência para o gatilho `dueSoon` (padrão 2). */
  dueWithinDays?: number;
  /** Dias sem atividade para o gatilho `staleDays` (padrão 7). */
  staleDays?: number;
  /** Como combinar múltiplas condições extras: todas (`all`/E, padrão) ou qualquer uma (`any`/OU). */
  matchMode?: RuleConditionMatchMode;
  /** Etiquetas exigidas no cartão para o gatilho. Vazio/ausente = sem condição. */
  labelIds?: string[];
  /** Etiquetas que o cartão NÃO pode ter. Vazio/ausente = sem exclusão. */
  excludeLabelIds?: string[];
  /** Como combinar várias etiquetas: qualquer uma (`any`, padrão) ou todas (`all`). */
  labelMode?: 'any' | 'all';
  /** Condição de prazo combinada com o gatilho. `any`/ausente = sem condição. */
  dueState?: RuleDueState;
  /** Condição de texto no título e/ou descrição do cartão. */
  textMatch?: RuleTextMatch;
  /** Substrings separadas por vírgula para tipo de processo SEI. */
  seiProcessType?: string;
  /** Substring para especificação do processo SEI. */
  seiSpecification?: string;
  /** Substrings separadas por vírgula para marcadores do SEI. */
  seiMarker?: string;
  /** Substrings separadas por vírgula para usuário atribuído no SEI. */
  seiAssignee?: string;
  /** Condição sobre checklists do cartão. */
  checklistState?: RuleChecklistState;
  /** Condição sobre anexos do cartão. */
  attachmentState?: RuleAttachmentState;
  /** Condição sobre responsáveis (membros) do cartão. */
  memberState?: RuleMemberState;
  /** IDs de membros exigidos quando `memberState === 'specific'`. */
  memberIds?: string[];
}

export type RuleActionType =
  | 'moveToList'
  | 'moveToPreviousList'
  | 'moveToBoard'
  | 'moveToTop'
  | 'moveToBottom'
  | 'addLabel'
  | 'removeLabel'
  | 'addMember'
  | 'removeMember'
  | 'setStartDate'
  | 'setDueDate'
  | 'clearDates'
  | 'addComment'
  | 'setDescription'
  | 'setCardName'
  | 'applyChecklist'
  | 'createFollowUpCard'
  | 'markComplete'
  | 'reopenCard'
  | 'archiveCard'
  | 'stopChain';

export interface RuleAction {
  type: RuleActionType;
  listId?: string;
  labelId?: string;
  labelName?: string;
  /** Quadro de destino para `moveToBoard` ou `createFollowUpCard`. */
  targetBoardId?: string;
  /** Lista de destino para `moveToBoard` ou `createFollowUpCard`. */
  targetListId?: string;
  /** Quando `true` em `createFollowUpCard`, clona o cartão atual. */
  cloneCard?: boolean;
  /** Quando `false` em `createFollowUpCard`, não copia os vínculos `SEI <processo>`. */
  keepSeiLinks?: boolean;
  /** Membro alvo para `addMember` / `removeMember`. */
  memberId?: string;
  memberName?: string;
  /** Modelo de checklist (`applyChecklist`) salvo no storage local. */
  templateId?: string;
  /** Nome do modelo, usado para exibir e recuperar por nome se o ID mudar. */
  templateName?: string;
  /**
   * Dias somados à data do disparo (ou à data atual, com `fromCurrent`) nas
   * ações `setStartDate`, `setDueDate` e `createFollowUpCard`. `0` significa hoje.
   */
  days?: number;
  /** Conta apenas dias úteis (pula sábado e domingo). */
  businessDays?: boolean;
  /** Horário local opcional (`HH:MM`, 24h) para ações de data. */
  time?: string;
  /** Soma os dias à data atual do cartão em vez da data do disparo. */
  fromCurrent?: boolean;
  /** Só aplica a data se o campo estiver vazio. */
  onlyIfEmpty?: boolean;
  /**
   * Texto do comentário, da descrição (`setDescription`), do nome
   * (`setCardName`) ou do título do cartão de acompanhamento (`createFollowUpCard`).
   */
  text?: string;
  /** Como aplicar o texto em `setDescription`/`setCardName`. */
  mode?: RuleTextMode;
}

export interface Rule {
  id: string;
  name: string;
  enabled: boolean;
  /** Quadro da regra: listas e etiquetas são sempre deste quadro. */
  boardId: string;
  trigger: RuleTrigger;
  actions: RuleAction[];
  /**
   * Quando `false`, a regra também vale para cartões sem vínculo com o SEI.
   * O padrão (`true`/ausente) mantém o comportamento original: só cartões
   * com o marcador `SEI <processo>` são alterados.
   */
  requiresSeiLink?: boolean;
}

export const RULE_TRIGGER_LABELS: Record<RuleTriggerType, string> = {
  created: 'Ao criar o cartão',
  completed: 'Ao concluir o cartão',
  reopened: 'Ao reabrir o cartão',
  enterList: 'Ao entrar na lista',
  leaveList: 'Ao sair da lista',
  enterAnyList: 'Ao entrar em qualquer lista',
  seiUpdated: 'Quando o processo SEI for atualizado',
  seiAssigned: 'Quando a atribuição mudar no SEI',
  seiMarkerAdded: 'Quando um marcador for adicionado no SEI',
  processLinked: 'Ao vincular processo SEI',
  processUnlinked: 'Ao desvincular processo SEI',
  labelAdded: 'Ao adicionar etiqueta',
  labelRemoved: 'Ao remover etiqueta',
  memberAdded: 'Ao adicionar responsável',
  memberRemoved: 'Ao remover responsável',
  checklistItemCompleted: 'Ao concluir item de checklist',
  checklistCompleted: 'Ao concluir checklist inteira',
  attachmentAdded: 'Ao adicionar anexo',
  dueDateChanged: 'Quando o prazo for definido ou alterado',
  dueSoon: 'Quando o prazo estiver próximo',
  overdue: 'Quando o cartão vencer',
  staleDays: 'Quando ficar parado sem atividade',
};

export const RULE_ACTION_LABELS: Record<RuleActionType, string> = {
  moveToList: 'Mover para a lista',
  moveToPreviousList: 'Voltar para a lista de origem',
  moveToBoard: 'Mover para outro quadro',
  moveToTop: 'Mover para o topo',
  moveToBottom: 'Mover para o fim',
  addLabel: 'Adicionar etiqueta',
  removeLabel: 'Remover etiqueta',
  addMember: 'Adicionar responsável',
  removeMember: 'Remover responsável',
  setStartDate: 'Definir data de início',
  setDueDate: 'Definir data de término',
  clearDates: 'Limpar início e término',
  addComment: 'Adicionar comentário',
  setDescription: 'Alterar descrição do cartão',
  setCardName: 'Alterar nome do cartão',
  applyChecklist: 'Aplicar modelo de checklist',
  createFollowUpCard: 'Criar cartão de acompanhamento',
  markComplete: 'Marcar como concluído',
  reopenCard: 'Reabrir cartão',
  archiveCard: 'Arquivar cartão',
  stopChain: 'Encerrar cadeia de regras',
};

/** Ações que não precisam de configuração extra na interface. */
export const RULE_ACTION_WITHOUT_OPTIONS: ReadonlySet<RuleActionType> = new Set([
  'moveToTop',
  'moveToBottom',
  'clearDates',
  'markComplete',
  'reopenCard',
  'archiveCard',
  'stopChain',
]);

/** Limite de deslocamento aceito nas ações de data, em dias. */
export const MAX_DATE_OFFSET_DAYS = 3650;

export const MAX_DUE_SOON_DAYS = 365;
export const DEFAULT_DUE_SOON_DAYS = 2;

export const MAX_STALE_DAYS = 365;
export const DEFAULT_STALE_DAYS = 7;

export const RULE_COMMENT_PLACEHOLDERS = [
  '{processo}',
  '{cartao}',
  '{titulo}',
  '{data}',
  '{hora}',
  '{lista}',
  '{quadro}',
  '{regra}',
  '{tipo}',
  '{especificacao}',
  '{marcador}',
  '{atribuido}',
  '{prazo}',
  '{etiquetas}',
] as const;

export function newRuleId(): string {
  const random = Math.random().toString(36).slice(2, 8);
  return `rule_${Date.now().toString(36)}_${random}`;
}

export function createRule(partial: Partial<Rule> = {}): Rule {
  return {
    id: newRuleId(),
    name: 'Nova regra',
    enabled: false,
    boardId: '',
    trigger: { type: 'completed' },
    actions: [{ type: 'moveToTop' }],
    requiresSeiLink: true,
    ...partial,
  };
}

/**
 * Regras iniciais: ficam desativadas até o usuário escolher o quadro, as listas
 * e as etiquetas. São só modelos - nada roda até serem configuradas e ativadas.
 */
export function defaultRules(): Rule[] {
  return [
    createRule({
      id: 'rule_default_created_dates',
      name: 'Ao criar, define início hoje e término em 7 dias',
      trigger: { type: 'created' },
      actions: [
        { type: 'setStartDate', days: 0 },
        { type: 'setDueDate', days: 7 },
      ],
    }),
    createRule({
      id: 'rule_default_completed',
      name: 'Concluído vai para a lista de concluídos',
      trigger: { type: 'completed' },
      actions: [{ type: 'moveToList' }],
    }),
    createRule({
      id: 'rule_default_enter_list_label',
      name: 'Entrou na lista, recebe etiqueta',
      trigger: { type: 'enterList' },
      actions: [{ type: 'addLabel' }],
    }),
    createRule({
      id: 'rule_default_top',
      name: 'Ao mudar de lista, vai para o topo',
      trigger: { type: 'enterAnyList' },
      actions: [{ type: 'moveToTop' }],
    }),
    createRule({
      id: 'rule_default_updated',
      name: 'Processo SEI atualizado, segue para outra lista',
      trigger: { type: 'seiUpdated' },
      actions: [{ type: 'moveToList' }],
    }),
    createRule({
      id: 'rule_default_comment',
      name: 'Ao concluir, registra um comentário',
      trigger: { type: 'completed' },
      actions: [{ type: 'addComment', text: 'Cartão concluído em {data} às {hora}.' }],
    }),
  ];
}

function normalizeDays(value: number | undefined): number {
  if (!Number.isFinite(value)) return 0;
  return Math.trunc(value as number);
}

function daysAreValid(value: number | undefined): boolean {
  return (
    value === undefined || (Number.isFinite(value) && Math.abs(Math.trunc(value)) <= MAX_DATE_OFFSET_DAYS)
  );
}

export function isValidRuleTime(value: string | undefined): boolean {
  if (!value) return true;
  return /^([01]\d|2[0-3]):([0-5]\d)$/.test(value.trim());
}

export function addBusinessDays(base: Date, days: number): Date {
  const result = new Date(base.getTime());
  const total = normalizeDays(days);
  if (total === 0) return result;
  const step = total > 0 ? 1 : -1;
  let remaining = Math.abs(total);
  while (remaining > 0) {
    result.setDate(result.getDate() + step);
    const weekday = result.getDay();
    if (weekday !== 0 && weekday !== 6) {
      remaining -= 1;
    }
  }
  return result;
}

export function triggerListIds(rule: Pick<Rule, 'trigger'>): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  const push = (id: string | undefined) => {
    if (typeof id !== 'string') return;
    const clean = id.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    result.push(clean);
  };
  if (Array.isArray(rule.trigger.listIds)) {
    for (const id of rule.trigger.listIds) push(id);
  }
  push(rule.trigger.listId);
  return result;
}

function matchesListFilter(rule: Pick<Rule, 'trigger'>, listId: string | null | undefined): boolean {
  const lists = triggerListIds(rule);
  if (lists.length === 0) return true;
  if (!listId) return false;
  return lists.includes(listId);
}

function findAction(rule: Rule, type: RuleActionType): RuleAction | undefined {
  return rule.actions.find((action) => action.type === type);
}

/** Motivo pelo qual a regra não pode rodar, ou null quando está pronta. */
export function ruleIssue(rule: Rule): string | null {
  if (!rule.name.trim()) return 'Dê um nome para a regra.';
  if (!rule.boardId) return 'Escolha o quadro da regra.';
  if (rule.actions.length === 0) return 'Adicione pelo menos uma ação.';

  const moves = rule.actions.filter((action) => action.type === 'moveToList');
  if (moves.some((action) => !action.listId)) return 'Escolha a lista de destino.';
  const uniqueLists = new Set(moves.map((action) => action.listId));
  if (uniqueLists.size > 1) {
    return 'Uma regra não pode mover para duas listas diferentes.';
  }

  const boardMoves = rule.actions.filter((action) => action.type === 'moveToBoard');
  if (boardMoves.length > 1) {
    return 'Use apenas uma ação de mover para outro quadro por regra.';
  }
  if (boardMoves.some((action) => !action.targetBoardId || !action.targetListId)) {
    return 'Escolha o quadro e a lista de destino.';
  }
  if (boardMoves.length > 0 && moves.length > 0) {
    return 'Escolha mover para uma lista ou para outro quadro, não os dois.';
  }

  const previousListMoves = rule.actions.filter((action) => action.type === 'moveToPreviousList');
  if (previousListMoves.length > 1) {
    return 'Use apenas uma ação de voltar para a lista de origem por regra.';
  }
  if (previousListMoves.length > 0 && (moves.length > 0 || boardMoves.length > 0)) {
    return 'Escolha voltar para a lista de origem ou mover para uma lista/quadro fixo, não os dois.';
  }

  if (
    rule.actions.some((action) => action.type === 'moveToTop') &&
    rule.actions.some((action) => action.type === 'moveToBottom')
  ) {
    return 'Escolha apenas uma posição: topo ou fim da lista.';
  }

  const labels = rule.actions.filter((action) => action.type === 'addLabel' || action.type === 'removeLabel');
  if (labels.some((action) => !action.labelId)) return 'Escolha a etiqueta da ação.';

  const addLabelIds = new Set(
    rule.actions
      .filter((action) => action.type === 'addLabel' && action.labelId)
      .map((action) => action.labelId as string),
  );
  if (
    rule.actions.some(
      (action) =>
        action.type === 'removeLabel' && action.labelId && addLabelIds.has(action.labelId),
    )
  ) {
    return 'Uma regra não pode adicionar e remover a mesma etiqueta.';
  }

  const memberActions = rule.actions.filter(
    (action) => action.type === 'addMember' || action.type === 'removeMember',
  );
  if (memberActions.some((action) => !action.memberId)) {
    return 'Escolha o responsável da ação.';
  }
  const addMemberIds = new Set(
    rule.actions
      .filter((action) => action.type === 'addMember' && action.memberId)
      .map((action) => action.memberId as string),
  );
  if (
    rule.actions.some(
      (action) =>
        action.type === 'removeMember' && action.memberId && addMemberIds.has(action.memberId),
    )
  ) {
    return 'Uma regra não pode adicionar e remover o mesmo responsável.';
  }

  const excludedIds = new Set(rule.trigger.excludeLabelIds ?? []);
  if ((rule.trigger.labelIds ?? []).some((id) => excludedIds.has(id))) {
    return 'Uma etiqueta não pode estar ao mesmo tempo em “Com” e “Sem”.';
  }

  if (rule.trigger.type === 'enterList' && triggerListIds(rule).length === 0) {
    return 'Escolha a lista que dispara a regra.';
  }
  if (rule.trigger.type === 'leaveList' && triggerListIds(rule).length === 0) {
    return 'Escolha a lista de saída que dispara a regra.';
  }

  if (rule.trigger.type === 'dueSoon') {
    const within = rule.trigger.dueWithinDays ?? DEFAULT_DUE_SOON_DAYS;
    if (!Number.isFinite(within) || within < 0 || within > MAX_DUE_SOON_DAYS) {
      return `Use entre 0 e ${MAX_DUE_SOON_DAYS} dias para o aviso de prazo próximo.`;
    }
  }

  if (rule.trigger.type === 'staleDays') {
    const days = rule.trigger.staleDays ?? DEFAULT_STALE_DAYS;
    if (!Number.isFinite(days) || days < 1 || days > MAX_STALE_DAYS) {
      return `Use entre 1 e ${MAX_STALE_DAYS} dias sem atividade.`;
    }
  }

  if (rule.trigger.memberState === 'specific' && (!rule.trigger.memberIds || rule.trigger.memberIds.length === 0)) {
    return 'Escolha ao menos um responsável na condição de membros.';
  }

  for (const type of ['setDescription', 'setCardName'] as const) {
    const textActions = rule.actions.filter((action) => action.type === type);
    if (textActions.length > 1) {
      return type === 'setDescription'
        ? 'Use apenas uma alteração de descrição por regra.'
        : 'Use apenas uma alteração de nome por regra.';
    }
    for (const action of textActions) {
      if (!action.text?.trim()) {
        return type === 'setDescription'
          ? 'Escreva o texto que será aplicado na descrição.'
          : 'Escreva o texto que será aplicado no nome do cartão.';
      }
      if (action.mode && !['append', 'prepend', 'replace'].includes(action.mode)) {
        return 'Escolha como o texto deve ser aplicado.';
      }
    }
  }

  const start = findAction(rule, 'setStartDate');
  const due = findAction(rule, 'setDueDate');
  if (!daysAreValid(start?.days) || !daysAreValid(due?.days)) {
    return `Use um número de dias entre -${MAX_DATE_OFFSET_DAYS} e ${MAX_DATE_OFFSET_DAYS}.`;
  }
  if (!isValidRuleTime(start?.time) || !isValidRuleTime(due?.time)) {
    return 'Use um horário válido no formato HH:MM.';
  }
  if (
    start &&
    due &&
    Boolean(start.businessDays) === Boolean(due.businessDays) &&
    normalizeDays(start.days) > normalizeDays(due.days)
  ) {
    return 'A data de início não pode ser posterior à data de término.';
  }
  if (findAction(rule, 'clearDates') && (start || due)) {
    return 'Use “Limpar início e término” sozinho, sem definir datas na mesma regra.';
  }

  const followUps = rule.actions.filter((action) => action.type === 'createFollowUpCard');
  if (followUps.some((action) => !action.targetListId)) {
    return 'Escolha a lista de destino para o cartão de acompanhamento.';
  }
  if (followUps.some((action) => !daysAreValid(action.days))) {
    return `Use um número de dias entre -${MAX_DATE_OFFSET_DAYS} e ${MAX_DATE_OFFSET_DAYS}.`;
  }
  if (followUps.some((action) => !isValidRuleTime(action.time))) {
    return 'Use um horário válido no formato HH:MM.';
  }

  const comments = rule.actions.filter((action) => action.type === 'addComment');
  if (comments.length > 1) return 'Use apenas um comentário por regra.';
  if (comments.some((action) => !action.text?.trim())) return 'Escreva o texto do comentário.';

  const checklists = rule.actions.filter((action) => action.type === 'applyChecklist');
  if (checklists.some((action) => !action.templateId && !action.templateName)) {
    return 'Escolha o modelo de checklist da ação.';
  }

  const completes = rule.actions.filter(
    (action) => action.type === 'markComplete' || action.type === 'reopenCard',
  );
  if (completes.length > 1) {
    return 'Escolha apenas uma ação de conclusão por regra.';
  }

  if (rule.actions.filter((action) => action.type === 'archiveCard').length > 1) {
    return 'Use apenas uma ação de arquivar por regra.';
  }
  if (rule.actions.filter((action) => action.type === 'stopChain').length > 1) {
    return 'Use apenas uma ação de encerrar cadeia por regra.';
  }

  return null;
}

export function ruleIsConfigured(rule: Rule): boolean {
  return ruleIssue(rule) === null;
}

/** A regra exige uma etiqueta que a outra proíbe? */
function labelConditionBlocked(
  include: Set<string>,
  mode: 'any' | 'all',
  excludedByOther: Set<string>,
): boolean {
  if (include.size === 0) return false;
  if (mode === 'all') return Array.from(include).some((id) => excludedByOther.has(id));
  return Array.from(include).every((id) => excludedByOther.has(id));
}

function conditionsCanOverlap(first: Rule, second: Rule): boolean {
  if (first.trigger.matchMode === 'any' || second.trigger.matchMode === 'any') return true;

  const firstInclude = new Set(first.trigger.labelIds ?? []);
  const secondInclude = new Set(second.trigger.labelIds ?? []);
  const firstExclude = new Set(first.trigger.excludeLabelIds ?? []);
  const secondExclude = new Set(second.trigger.excludeLabelIds ?? []);
  const firstMode = first.trigger.labelMode ?? 'any';
  const secondMode = second.trigger.labelMode ?? 'any';

  if (labelConditionBlocked(firstInclude, firstMode, secondExclude)) return false;
  if (labelConditionBlocked(secondInclude, secondMode, firstExclude)) return false;

  if (firstInclude.size > 0 && secondInclude.size > 0) {
    const shared = Array.from(firstInclude).some((id) => secondInclude.has(id));
    if (!shared) return false;
  }

  const firstDue = first.trigger.dueState ?? 'any';
  const secondDue = second.trigger.dueState ?? 'any';
  if (firstDue !== 'any' && secondDue !== 'any' && firstDue !== secondDue) {
    const pair = new Set([firstDue, secondDue]);
    const completeAndNone = pair.size === 2 && pair.has('complete') && pair.has('none');
    const todayAndSoon = pair.size === 2 && pair.has('today') && pair.has('soon');
    if (!completeAndNone && !todayAndSoon) return false;
  }

  return true;
}

function listsCanOverlap(first: Rule, second: Rule): boolean {
  const firstLists = triggerListIds(first);
  const secondLists = triggerListIds(second);
  if (firstLists.length === 0 || secondLists.length === 0) return true;
  return firstLists.some((id) => secondLists.includes(id));
}

function destinationKey(rule: Rule): string | null {
  const boardMove = rule.actions.find(
    (action) => action.type === 'moveToBoard' && action.targetBoardId && action.targetListId,
  );
  if (boardMove) return `board:${boardMove.targetBoardId}:${boardMove.targetListId}`;
  const move = rule.actions.find((action) => action.type === 'moveToList' && action.listId);
  if (move) return `list:${move.listId}`;
  return null;
}

/**
 * Avisos de conflito entre regras que podem disputar o mesmo cartão. Não
 * bloqueia a execução: apenas orienta o usuário a revisar a ordem/condições.
 */
export function ruleConflicts(rules: Rule[]): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  const push = (id: string, message: string) => {
    result[id] = [...(result[id] ?? []), message];
  };
  const enabled = rules.filter((rule) => rule.enabled && rule.boardId);

  for (let index = 0; index < enabled.length; index += 1) {
    const first = enabled[index];
    if (!first) continue;
    for (let otherIndex = index + 1; otherIndex < enabled.length; otherIndex += 1) {
      const second = enabled[otherIndex];
      if (!second || first.boardId !== second.boardId) continue;
      if (first.trigger.type !== second.trigger.type) continue;
      if (!listsCanOverlap(first, second)) continue;
      if (!conditionsCanOverlap(first, second)) continue;

      const firstName = first.name || 'Nova regra';
      const secondName = second.name || 'Nova regra';

      const firstDest = destinationKey(first);
      const secondDest = destinationKey(second);
      if (firstDest && secondDest && firstDest !== secondDest) {
        const label =
          firstDest.startsWith('board:') || secondDest.startsWith('board:')
            ? 'outra lista ou quadro'
            : 'outra lista';
        push(first.id, `Também move cartões para ${label} em “${secondName}”.`);
        push(second.id, `Também move cartões para ${label} em “${firstName}”.`);
      }

      const firstAdds = new Set(
        first.actions
          .filter((action) => action.type === 'addLabel' && action.labelId)
          .map((action) => action.labelId as string),
      );
      const secondRemoves = new Set(
        second.actions
          .filter((action) => action.type === 'removeLabel' && action.labelId)
          .map((action) => action.labelId as string),
      );
      if (Array.from(firstAdds).some((id) => secondRemoves.has(id))) {
        push(first.id, `Adiciona uma etiqueta que “${secondName}” remove.`);
        push(second.id, `Remove uma etiqueta que “${firstName}” adiciona.`);
      }
      const secondAdds = new Set(
        second.actions
          .filter((action) => action.type === 'addLabel' && action.labelId)
          .map((action) => action.labelId as string),
      );
      const firstRemoves = new Set(
        first.actions
          .filter((action) => action.type === 'removeLabel' && action.labelId)
          .map((action) => action.labelId as string),
      );
      if (Array.from(secondAdds).some((id) => firstRemoves.has(id))) {
        push(second.id, `Adiciona uma etiqueta que “${firstName}” remove.`);
        push(first.id, `Remove uma etiqueta que “${secondName}” adiciona.`);
      }

      const firstAddMembers = new Set(
        first.actions
          .filter((action) => action.type === 'addMember' && action.memberId)
          .map((action) => action.memberId as string),
      );
      const secondRemoveMembers = new Set(
        second.actions
          .filter((action) => action.type === 'removeMember' && action.memberId)
          .map((action) => action.memberId as string),
      );
      if (Array.from(firstAddMembers).some((id) => secondRemoveMembers.has(id))) {
        push(first.id, `Adiciona um responsável que “${secondName}” remove.`);
        push(second.id, `Remove um responsável que “${firstName}” adiciona.`);
      }
      const secondAddMembers = new Set(
        second.actions
          .filter((action) => action.type === 'addMember' && action.memberId)
          .map((action) => action.memberId as string),
      );
      const firstRemoveMembers = new Set(
        first.actions
          .filter((action) => action.type === 'removeMember' && action.memberId)
          .map((action) => action.memberId as string),
      );
      if (Array.from(secondAddMembers).some((id) => firstRemoveMembers.has(id))) {
        push(second.id, `Adiciona um responsável que “${firstName}” remove.`);
        push(first.id, `Remove um responsável que “${secondName}” adiciona.`);
      }

      const firstCompletes = first.actions.some((action) => action.type === 'markComplete');
      const secondReopens = second.actions.some((action) => action.type === 'reopenCard');
      if (firstCompletes && secondReopens) {
        push(first.id, `Conclui o cartão enquanto “${secondName}” o reabre.`);
        push(second.id, `Reabre o cartão enquanto “${firstName}” o conclui.`);
      }
      if (
        second.actions.some((action) => action.type === 'markComplete') &&
        first.actions.some((action) => action.type === 'reopenCard')
      ) {
        push(second.id, `Conclui o cartão enquanto “${firstName}” o reabre.`);
        push(first.id, `Reabre o cartão enquanto “${secondName}” o conclui.`);
      }

      const firstArchives = first.actions.some((action) => action.type === 'archiveCard');
      const secondArchives = second.actions.some((action) => action.type === 'archiveCard');
      if (firstArchives && !secondArchives && secondDest) {
        push(first.id, `Arquiva o cartão enquanto “${secondName}” o move.`);
        push(second.id, `Move o cartão enquanto “${firstName}” o arquiva.`);
      }
      if (secondArchives && !firstArchives && firstDest) {
        push(second.id, `Arquiva o cartão enquanto “${firstName}” o move.`);
        push(first.id, `Move o cartão enquanto “${secondName}” o arquiva.`);
      }

      const firstClears = first.actions.some((action) => action.type === 'clearDates');
      const secondDates = second.actions.some(
        (action) => action.type === 'setStartDate' || action.type === 'setDueDate',
      );
      if (firstClears && secondDates) {
        push(first.id, `Limpa datas enquanto “${secondName}” define uma data.`);
        push(second.id, `Define uma data enquanto “${firstName}” limpa as datas.`);
      }
      if (
        second.actions.some((action) => action.type === 'clearDates') &&
        first.actions.some(
          (action) => action.type === 'setStartDate' || action.type === 'setDueDate',
        )
      ) {
        push(second.id, `Limpa datas enquanto “${firstName}” define uma data.`);
        push(first.id, `Define uma data enquanto “${secondName}” limpa as datas.`);
      }

      const firstDescription = first.actions.find((action) => action.type === 'setDescription');
      const secondDescription = second.actions.find((action) => action.type === 'setDescription');
      if (
        firstDescription &&
        secondDescription &&
        (firstDescription.mode === 'replace' || secondDescription.mode === 'replace')
      ) {
        push(first.id, `Altera a descrição junto com “${secondName}”.`);
        push(second.id, `Altera a descrição junto com “${firstName}”.`);
      }
      const firstNameAction = first.actions.find((action) => action.type === 'setCardName');
      const secondNameAction = second.actions.find((action) => action.type === 'setCardName');
      if (
        firstNameAction &&
        secondNameAction &&
        (firstNameAction.mode === 'replace' || secondNameAction.mode === 'replace')
      ) {
        push(first.id, `Altera o nome junto com “${secondName}”.`);
        push(second.id, `Altera o nome junto com “${firstName}”.`);
      }
    }
  }

  return result;
}

export interface RuleEvent {
  kind:
    | 'created'
    | 'completed'
    | 'reopened'
    | 'moved'
    | 'seiUpdated'
    | 'seiAssigned'
    | 'seiMarkerAdded'
    | 'processLinked'
    | 'processUnlinked'
    | 'labelAdded'
    | 'labelRemoved'
    | 'memberAdded'
    | 'memberRemoved'
    | 'checklistItemCompleted'
    | 'checklistCompleted'
    | 'attachmentAdded'
    | 'dueDateChanged'
    | 'dueSoon'
    | 'overdue'
    | 'staleDays';
  fromListId?: string | null;
  toListId?: string | null;
  labelId?: string | null;
  memberId?: string | null;
  checkItemName?: string;
}

export interface RuleProcessMeta {
  processType?: string;
  specification?: string;
  markers?: string[];
  assignee?: string;
  unread?: boolean;
}

export interface RuleEvalContext {
  now?: Date;
  seiUnread?: boolean;
  processRecords?: RuleProcessMeta[];
}

export interface RuleConditionCheck {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface RuleRunMove {
  cardId: string;
  cardName: string;
  fromListId: string;
  toListId: string;
  fromBoardId?: string;
  toBoardId?: string;
}

export interface RuleRunLabel {
  cardId: string;
  cardName: string;
  labelId: string;
  added: boolean;
}

export interface RuleRunMember {
  cardId: string;
  cardName: string;
  memberId: string;
  added: boolean;
}

export interface RuleRunDate {
  cardId: string;
  cardName: string;
  previousStart: string | null;
  previousDue: string | null;
  start: string | null;
  due: string | null;
}

export interface RuleRunComment {
  cardId: string;
  cardName: string;
  /** Id da ação de comentário no Trello, quando a API devolve. */
  actionId?: string;
  text: string;
}

export interface RuleRunComplete {
  cardId: string;
  cardName: string;
  previous: boolean;
  value: boolean;
}

export interface RuleRunText {
  cardId: string;
  cardName: string;
  previous: string;
  next: string;
}

export interface RuleRunArchive {
  cardId: string;
  cardName: string;
}

export interface RuleRunCreatedCard {
  cardId: string;
  cardName: string;
}

export interface RuleRun {
  id: string;
  at: number;
  ruleId: string;
  ruleName: string;
  source?: 'manual' | 'auto';
  moves: RuleRunMove[];
  labels: RuleRunLabel[];
  dates: RuleRunDate[];
  comments: RuleRunComment[];
  completes: RuleRunComplete[];
  descriptions: RuleRunText[];
  names: RuleRunText[];
  members?: RuleRunMember[];
  archived?: RuleRunArchive[];
  createdCards?: RuleRunCreatedCard[];
}

export function ruleRunCardCount(run: RuleRun): number {
  const ids = new Set<string>();
  for (const move of run.moves ?? []) ids.add(move.cardId);
  for (const label of run.labels ?? []) ids.add(label.cardId);
  for (const date of run.dates ?? []) ids.add(date.cardId);
  for (const comment of run.comments ?? []) ids.add(comment.cardId);
  for (const complete of run.completes ?? []) ids.add(complete.cardId);
  for (const description of run.descriptions ?? []) ids.add(description.cardId);
  for (const name of run.names ?? []) ids.add(name.cardId);
  for (const member of run.members ?? []) ids.add(member.cardId);
  for (const archived of run.archived ?? []) ids.add(archived.cardId);
  for (const created of run.createdCards ?? []) ids.add(created.cardId);
  return ids.size;
}

/** Quantidade de alterações registradas na execução, usada no desfazer. */
export function ruleRunChangeCount(run: RuleRun): number {
  return (
    (run.moves?.length ?? 0) +
    (run.labels?.length ?? 0) +
    (run.dates?.length ?? 0) +
    (run.comments?.length ?? 0) +
    (run.completes?.length ?? 0) +
    (run.descriptions?.length ?? 0) +
    (run.names?.length ?? 0) +
    (run.members?.length ?? 0) +
    (run.archived?.length ?? 0) +
    (run.createdCards?.length ?? 0)
  );
}

function triggerLabelIds(rule: Rule): string[] {
  return Array.isArray(rule.trigger.labelIds)
    ? rule.trigger.labelIds.filter((id): id is string => typeof id === 'string' && Boolean(id))
    : [];
}

function triggerExcludeLabelIds(rule: Rule): string[] {
  return Array.isArray(rule.trigger.excludeLabelIds)
    ? rule.trigger.excludeLabelIds.filter(
        (id): id is string => typeof id === 'string' && Boolean(id),
      )
    : [];
}

/** Condição de etiqueta do gatilho: inclusão (qualquer/todas) + exclusão. */
export function ruleLabelMatches(
  rule: Rule,
  card: { labels?: Array<{ id: string }> },
): boolean {
  const cardLabels = new Set((card.labels ?? []).map((label) => label.id));
  const excluded = triggerExcludeLabelIds(rule);
  if (excluded.some((id) => cardLabels.has(id))) return false;

  const ids = triggerLabelIds(rule);
  if (ids.length === 0) return true;
  if (rule.trigger.labelMode === 'all') {
    return ids.every((id) => cardLabels.has(id));
  }
  return ids.some((id) => cardLabels.has(id));
}

function startOfLocalDay(value: Date): number {
  return new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
}

/** Condição de prazo do gatilho (`any`/ausente = passa). */
export function ruleDueMatches(
  rule: Rule,
  card: { due?: string | null; dueComplete?: boolean },
  now = new Date(),
): boolean {
  const state = rule.trigger.dueState ?? 'any';
  if (state === 'any') return true;
  if (state === 'complete') return Boolean(card.dueComplete);
  if (state === 'none') return !card.due;
  if (!card.due) return false;
  if (card.dueComplete) return false;
  const due = new Date(card.due);
  if (Number.isNaN(due.getTime())) return false;
  const dueDay = startOfLocalDay(due);
  const today = startOfLocalDay(now);
  if (state === 'overdue') return dueDay < today;
  if (state === 'today') return dueDay === today;
  if (state === 'soon') {
    const limit = today + 7 * 86_400_000;
    return dueDay >= today && dueDay <= limit;
  }
  return true;
}

function isDueSoon(
  card: { due?: string | null; dueComplete?: boolean },
  withinDays: number,
  now: Date,
): boolean {
  if (!card.due || card.dueComplete) return false;
  const due = new Date(card.due);
  if (Number.isNaN(due.getTime())) return false;
  const days = Math.max(0, Math.min(MAX_DUE_SOON_DAYS, Math.trunc(withinDays)));
  const dueDay = startOfLocalDay(due);
  const today = startOfLocalDay(now);
  return dueDay >= today && dueDay <= today + days * 86_400_000;
}

function isOverdue(
  card: { due?: string | null; dueComplete?: boolean },
  now: Date,
): boolean {
  if (!card.due || card.dueComplete) return false;
  const due = new Date(card.due);
  if (Number.isNaN(due.getTime())) return false;
  return startOfLocalDay(due) < startOfLocalDay(now);
}

export function isCardStale(
  card: { lastActivity?: string | null; dueComplete?: boolean; closed?: boolean },
  days: number,
  now: Date,
): boolean {
  if (card.dueComplete || card.closed || !card.lastActivity) return false;
  const last = new Date(card.lastActivity);
  if (Number.isNaN(last.getTime())) return false;
  const safeDays = Math.max(1, Math.min(MAX_STALE_DAYS, Math.trunc(days)));
  return now.getTime() - last.getTime() >= safeDays * 86_400_000;
}

function normalizeText(value: string | undefined | null): string {
  return (value ?? '')
    .trim()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
}

function splitTerms(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((term) => normalizeText(term))
    .filter(Boolean);
}

export interface EvaluatableRuleCard {
  idBoard: string;
  idList: string;
  links: string[];
  name?: string;
  description?: string;
  labels?: Array<{ id: string; name?: string }>;
  idMembers?: string[];
  due?: string | null;
  dueComplete?: boolean;
  closed?: boolean;
  lastActivity?: string | null;
  hasChecklist?: boolean;
  checklistItems?: number;
  checklistChecked?: number;
  attachmentCount?: number;
}

function checkTextMatch(match: RuleTextMatch, card: EvaluatableRuleCard): boolean {
  const needle = normalizeText(match.value);
  if (!needle) return true;
  const targets: string[] = [];
  if (match.target === 'name' || match.target === 'both') targets.push(normalizeText(card.name));
  if (match.target === 'description' || match.target === 'both') {
    targets.push(normalizeText(card.description));
  }
  if (match.mode === 'notContains') {
    return targets.every((text) => !text.includes(needle));
  }
  if (match.mode === 'startsWith') {
    return targets.some((text) => text.startsWith(needle));
  }
  return targets.some((text) => text.includes(needle));
}

function checkChecklistState(state: RuleChecklistState, card: EvaluatableRuleCard): boolean {
  const total = card.checklistItems ?? 0;
  const checked = card.checklistChecked ?? 0;
  const has = Boolean(card.hasChecklist) || total > 0;
  switch (state) {
    case 'any':
      return true;
    case 'has':
      return has;
    case 'none':
      return !has;
    case 'incomplete':
      return total > 0 && checked < total;
    case 'complete':
      return total > 0 && checked >= total;
  }
}

function checkAttachmentState(state: RuleAttachmentState, card: EvaluatableRuleCard): boolean {
  const count = card.attachmentCount ?? 0;
  if (state === 'has') return count > 0;
  if (state === 'none') return count === 0;
  return true;
}

function checkMemberState(
  state: RuleMemberState,
  memberIds: string[] | undefined,
  card: EvaluatableRuleCard,
): boolean {
  const assigned = card.idMembers ?? [];
  if (state === 'assigned') return assigned.length > 0;
  if (state === 'unassigned') return assigned.length === 0;
  if (state === 'specific') {
    const wanted = (memberIds ?? []).filter(Boolean);
    return wanted.length > 0 && wanted.some((id) => assigned.includes(id));
  }
  return true;
}

export function evaluateRuleConditions(
  rule: Rule,
  card: EvaluatableRuleCard,
  context: RuleEvalContext = {},
): { passed: boolean; checks: RuleConditionCheck[] } {
  const checks: RuleConditionCheck[] = [];
  const now = context.now ?? new Date();
  const cardLabels = new Set((card.labels ?? []).map((label) => label.id));

  const includeIds = triggerLabelIds(rule);
  if (includeIds.length > 0) {
    const passed =
      rule.trigger.labelMode === 'all'
        ? includeIds.every((id) => cardLabels.has(id))
        : includeIds.some((id) => cardLabels.has(id));
    checks.push({
      id: 'labelIds',
      label: 'Com etiquetas',
      passed,
      detail: passed ? 'Etiquetas exigidas presentes' : 'Falta etiqueta exigida',
    });
  }

  const excludeIds = triggerExcludeLabelIds(rule);
  if (excludeIds.length > 0) {
    const passed = !excludeIds.some((id) => cardLabels.has(id));
    checks.push({
      id: 'excludeLabelIds',
      label: 'Sem etiquetas',
      passed,
      detail: passed ? 'Nenhuma etiqueta proibida presente' : 'Cartão possui etiqueta proibida',
    });
  }

  const dueState = rule.trigger.dueState ?? 'any';
  if (dueState !== 'any') {
    const passed = ruleDueMatches(rule, card, now);
    checks.push({
      id: 'dueState',
      label: 'Prazo',
      passed,
      detail: passed ? 'Prazo atende à condição' : 'Prazo não atende à condição',
    });
  }

  const textMatch = rule.trigger.textMatch;
  if (textMatch && textMatch.value.trim()) {
    const passed = checkTextMatch(textMatch, card);
    checks.push({
      id: 'textMatch',
      label: 'Texto no cartão',
      passed,
      detail: passed ? `Texto corresponde a "${textMatch.value}"` : `Texto não corresponde a "${textMatch.value}"`,
    });
  }

  const processRecords = context.processRecords ?? [];

  const typeTerms = splitTerms(rule.trigger.seiProcessType);
  if (typeTerms.length > 0) {
    const passed = processRecords.some((record) => {
      const value = normalizeText(record.processType);
      return value && typeTerms.some((term) => value.includes(term));
    });
    checks.push({
      id: 'seiProcessType',
      label: 'Tipo SEI',
      passed,
      detail: passed ? 'Tipo do processo SEI corresponde' : 'Tipo do processo SEI não corresponde',
    });
  }

  const specTerm = normalizeText(rule.trigger.seiSpecification);
  if (specTerm) {
    const passed = processRecords.some((record) =>
      normalizeText(record.specification).includes(specTerm),
    );
    checks.push({
      id: 'seiSpecification',
      label: 'Especificação SEI',
      passed,
      detail: passed ? 'Especificação do processo corresponde' : 'Especificação do processo não corresponde',
    });
  }

  const markerTerms = splitTerms(rule.trigger.seiMarker);
  if (markerTerms.length > 0) {
    const passed = processRecords.some((record) =>
      (record.markers ?? []).some((marker) => {
        const value = normalizeText(marker);
        return markerTerms.some((term) => value.includes(term));
      }),
    );
    checks.push({
      id: 'seiMarker',
      label: 'Marcador SEI',
      passed,
      detail: passed ? 'Marcador do processo corresponde' : 'Marcador do processo não corresponde',
    });
  }

  const assigneeTerms = splitTerms(rule.trigger.seiAssignee);
  if (assigneeTerms.length > 0) {
    const passed = processRecords.some((record) => {
      const value = normalizeText(record.assignee);
      return value && assigneeTerms.some((term) => value.includes(term));
    });
    checks.push({
      id: 'seiAssignee',
      label: 'Atribuído no SEI',
      passed,
      detail: passed ? 'Usuário atribuído no SEI corresponde' : 'Usuário atribuído no SEI não corresponde',
    });
  }

  const checklistState = rule.trigger.checklistState ?? 'any';
  if (checklistState !== 'any') {
    const passed = checkChecklistState(checklistState, card);
    checks.push({
      id: 'checklistState',
      label: 'Checklist',
      passed,
      detail: passed ? 'Checklist atende à condição' : 'Checklist não atende à condição',
    });
  }

  const attachmentState = rule.trigger.attachmentState ?? 'any';
  if (attachmentState !== 'any') {
    const passed = checkAttachmentState(attachmentState, card);
    checks.push({
      id: 'attachmentState',
      label: 'Anexos',
      passed,
      detail: passed ? 'Anexos atendem à condição' : 'Anexos não atendem à condição',
    });
  }

  const memberState = rule.trigger.memberState ?? 'any';
  if (memberState !== 'any') {
    const passed = checkMemberState(memberState, rule.trigger.memberIds, card);
    checks.push({
      id: 'memberState',
      label: 'Membros',
      passed,
      detail: passed ? 'Responsáveis atendem à condição' : 'Responsáveis não atendem à condição',
    });
  }

  if (checks.length === 0) return { passed: true, checks };
  const mode = rule.trigger.matchMode ?? 'all';
  const passed =
    mode === 'any' ? checks.some((check) => check.passed) : checks.every((check) => check.passed);
  return { passed, checks };
}

export function ruleMatches(
  rule: Rule,
  event: RuleEvent,
  card: EvaluatableRuleCard,
  context: RuleEvalContext = {},
): boolean {
  if (!rule.enabled) return false;
  if (
    rule.requiresSeiLink !== false &&
    card.links.length === 0 &&
    rule.trigger.type !== 'processUnlinked'
  ) {
    return false;
  }
  if (!rule.boardId || card.idBoard !== rule.boardId) return false;
  if (ruleIssue(rule)) return false;
  if (!evaluateRuleConditions(rule, card, context).passed) return false;

  switch (rule.trigger.type) {
    case 'created':
      return event.kind === 'created' && matchesListFilter(rule, card.idList);
    case 'completed':
      return event.kind === 'completed' && matchesListFilter(rule, card.idList);
    case 'reopened':
      return event.kind === 'reopened' && matchesListFilter(rule, card.idList);
    case 'enterList':
      return (
        (event.kind === 'moved' || event.kind === 'created') &&
        matchesListFilter(rule, event.toListId)
      );
    case 'leaveList':
      return (
        event.kind === 'moved' &&
        Boolean(event.fromListId) &&
        event.fromListId !== event.toListId &&
        matchesListFilter(rule, event.fromListId)
      );
    case 'enterAnyList':
      return (
        (event.kind === 'moved' || event.kind === 'created') &&
        Boolean(event.toListId) &&
        matchesListFilter(rule, event.toListId)
      );
    case 'seiUpdated':
      return event.kind === 'seiUpdated' && matchesListFilter(rule, card.idList);
    case 'seiAssigned':
      return event.kind === 'seiAssigned' && matchesListFilter(rule, card.idList);
    case 'seiMarkerAdded':
      return event.kind === 'seiMarkerAdded' && matchesListFilter(rule, card.idList);
    case 'processLinked':
      return event.kind === 'processLinked' && matchesListFilter(rule, card.idList);
    case 'processUnlinked':
      return event.kind === 'processUnlinked' && matchesListFilter(rule, card.idList);
    case 'labelAdded':
      return (
        event.kind === 'labelAdded' &&
        matchesListFilter(rule, card.idList) &&
        (!rule.trigger.triggerLabelId || event.labelId === rule.trigger.triggerLabelId)
      );
    case 'labelRemoved':
      return (
        event.kind === 'labelRemoved' &&
        matchesListFilter(rule, card.idList) &&
        (!rule.trigger.triggerLabelId || event.labelId === rule.trigger.triggerLabelId)
      );
    case 'memberAdded':
      return (
        event.kind === 'memberAdded' &&
        matchesListFilter(rule, card.idList) &&
        (!rule.trigger.triggerMemberId || event.memberId === rule.trigger.triggerMemberId)
      );
    case 'memberRemoved':
      return (
        event.kind === 'memberRemoved' &&
        matchesListFilter(rule, card.idList) &&
        (!rule.trigger.triggerMemberId || event.memberId === rule.trigger.triggerMemberId)
      );
    case 'checklistItemCompleted': {
      if (event.kind !== 'checklistItemCompleted' || !matchesListFilter(rule, card.idList)) {
        return false;
      }
      const terms = splitTerms(rule.trigger.checkItemText);
      if (terms.length === 0) return true;
      const name = normalizeText(event.checkItemName);
      return Boolean(name) && terms.some((term) => name.includes(term));
    }
    case 'checklistCompleted':
      return event.kind === 'checklistCompleted' && matchesListFilter(rule, card.idList);
    case 'attachmentAdded':
      return event.kind === 'attachmentAdded' && matchesListFilter(rule, card.idList);
    case 'dueDateChanged':
      return event.kind === 'dueDateChanged' && matchesListFilter(rule, card.idList);
    case 'dueSoon':
      return (
        event.kind === 'dueSoon' &&
        matchesListFilter(rule, card.idList) &&
        isDueSoon(card, rule.trigger.dueWithinDays ?? DEFAULT_DUE_SOON_DAYS, context.now ?? new Date())
      );
    case 'overdue':
      return (
        event.kind === 'overdue' &&
        matchesListFilter(rule, card.idList) &&
        isOverdue(card, context.now ?? new Date())
      );
    case 'staleDays':
      return (
        event.kind === 'staleDays' &&
        matchesListFilter(rule, card.idList) &&
        isCardStale(card, rule.trigger.staleDays ?? DEFAULT_STALE_DAYS, context.now ?? new Date())
      );
    default:
      return false;
  }
}

export interface RuleDateOptions {
  businessDays?: boolean;
  time?: string;
}

/** Data (ISO) usada pelas ações de início/término, ao meio-dia local por padrão. */
export function ruleDate(days = 0, base = new Date(), options: RuleDateOptions = {}): string {
  const shifted = options.businessDays
    ? addBusinessDays(base, days)
    : (() => {
        const next = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 12, 0, 0, 0);
        next.setDate(next.getDate() + normalizeDays(days));
        return next;
      })();

  const time = options.time?.trim();
  if (time && isValidRuleTime(time)) {
    const [hours, minutes] = time.split(':').map(Number);
    shifted.setHours(hours ?? 12, minutes ?? 0, 0, 0);
  } else if (options.businessDays) {
    shifted.setHours(12, 0, 0, 0);
  }
  return shifted.toISOString();
}

export function ruleDateLabel(days = 0, options: RuleDateOptions = {}): string {
  const value = normalizeDays(days);
  const unit = options.businessDays
    ? Math.abs(value) === 1
      ? 'dia útil'
      : 'dias úteis'
    : Math.abs(value) === 1
      ? 'dia'
      : 'dias';
  const timeSuffix = options.time && isValidRuleTime(options.time) ? ` às ${options.time.trim()}` : '';
  if (value === 0) return `hoje${timeSuffix}`;
  if (value === 1 && !options.businessDays) return `amanhã${timeSuffix}`;
  if (value === -1 && !options.businessDays) return `ontem${timeSuffix}`;
  return value > 0
    ? `em ${value} ${unit}${timeSuffix}`
    : `há ${Math.abs(value)} ${unit}${timeSuffix}`;
}

/** Mesmo dia do calendário local (e horário, quando configurado)? */
export function ruleDateMatches(
  value: string | null | undefined,
  days = 0,
  base = new Date(),
  options: RuleDateOptions = {},
): boolean {
  if (!value) return false;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return false;
  const target = new Date(ruleDate(days, base, options));
  const sameDay =
    date.getFullYear() === target.getFullYear() &&
    date.getMonth() === target.getMonth() &&
    date.getDate() === target.getDate();
  if (!sameDay) return false;
  if (options.time && isValidRuleTime(options.time)) {
    return date.getHours() === target.getHours() && date.getMinutes() === target.getMinutes();
  }
  return true;
}

export interface RuleCommentContext {
  processNumber?: string | null;
  cardName?: string;
  boardName?: string;
  listName?: string;
  ruleName?: string;
  processType?: string;
  specification?: string;
  markers?: string[];
  assignee?: string;
  due?: string | null;
  labelNames?: string[];
  now?: Date;
}

function formatBrDate(date: Date): string {
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = date.getFullYear();
  return `${day}/${month}/${year}`;
}

/** Troca os marcadores do comentário/texto pelos dados do cartão e processo SEI. */
export function renderRuleComment(text: string, context: RuleCommentContext = {}): string {
  const now = context.now ?? new Date();
  let formattedDue = '';
  if (context.due) {
    const dueDate = new Date(context.due);
    if (!Number.isNaN(dueDate.getTime())) {
      formattedDue = formatBrDate(dueDate);
    }
  }
  const values: Record<string, string> = {
    processo: context.processNumber ?? '',
    cartao: context.cardName ?? '',
    titulo: context.cardName ?? '',
    quadro: context.boardName ?? '',
    lista: context.listName ?? '',
    regra: context.ruleName ?? '',
    tipo: context.processType ?? '',
    especificacao: context.specification ?? '',
    marcador: (context.markers ?? []).join(', '),
    atribuido: context.assignee ?? '',
    prazo: formattedDue,
    etiquetas: (context.labelNames ?? []).join(', '),
    data: formatBrDate(now),
    hora: now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
  };
  return text
    .replace(
      /\{(processo|cartao|titulo|quadro|lista|regra|tipo|especificacao|marcador|atribuido|prazo|etiquetas|data|hora)\}/gi,
      (_match, key: string) => values[key.toLowerCase()] ?? '',
    )
    .trim();
}

export interface RuleCardState {
  idBoard?: string;
  idList: string;
  labels: Array<{ id: string }>;
  idMembers?: string[];
  name?: string;
  description?: string;
  start?: string | null;
  due?: string | null;
  dueComplete?: boolean;
  closed?: boolean;
}

/**
 * Aplica um texto na descrição ou no nome, preservando o conteúdo atual.
 * Usado na execução e na prévia do "Aplicar agora".
 */
export function applyRuleText(
  current: string,
  text: string,
  mode: RuleTextMode = 'append',
  kind: 'description' | 'name' = 'description',
): string {
  const value = text.trim();
  if (!value) return current;
  if (mode === 'replace') return value;

  if (kind === 'name') {
    if (mode === 'prepend') {
      if (current.startsWith(value)) return current;
      return current.trim() ? `${value} ${current}` : value;
    }
    if (current.endsWith(value)) return current;
    return current.trim() ? `${current} ${value}` : value;
  }

  if (mode === 'append') {
    if (current.trimEnd().endsWith(value)) return current;
    return current.trim() ? `${current.trimEnd()}\n\n${value}` : value;
  }
  if (current.trimStart().startsWith(value)) return current;
  return current.trim() ? `${value}\n\n${current.trimStart()}` : value;
}

function dateTargetMatches(
  value: string | null | undefined,
  action: RuleAction,
  now: Date,
): boolean {
  if (action.onlyIfEmpty && value) return true;
  const base = action.fromCurrent && value ? new Date(value) : now;
  const safeBase = Number.isNaN(base.getTime()) ? now : base;
  return ruleDateMatches(value, action.days, safeBase, {
    businessDays: action.businessDays,
    time: action.time,
  });
}

/** Verifica se a regra ainda mudaria algo no cartão. Usado no "Aplicar agora". */
export function ruleWouldChange(rule: Rule, card: RuleCardState, now = new Date()): boolean {
  for (const action of rule.actions) {
    if (action.type === 'moveToList' && action.listId) {
      if (card.idList !== action.listId) return true;
      continue;
    }
    if (action.type === 'moveToPreviousList') {
      return true;
    }
    if (action.type === 'moveToBoard' && action.targetBoardId && action.targetListId) {
      if (card.idBoard !== action.targetBoardId || card.idList !== action.targetListId) return true;
      continue;
    }
    if (action.type === 'addLabel' && action.labelId) {
      if (!card.labels.some((label) => label.id === action.labelId)) return true;
      continue;
    }
    if (action.type === 'removeLabel' && action.labelId) {
      if (card.labels.some((label) => label.id === action.labelId)) return true;
      continue;
    }
    if (action.type === 'addMember' && action.memberId) {
      if (!(card.idMembers ?? []).includes(action.memberId)) return true;
      continue;
    }
    if (action.type === 'removeMember' && action.memberId) {
      if ((card.idMembers ?? []).includes(action.memberId)) return true;
      continue;
    }
    if (action.type === 'setStartDate') {
      if (!dateTargetMatches(card.start, action, now)) return true;
      continue;
    }
    if (action.type === 'setDueDate') {
      if (!dateTargetMatches(card.due, action, now)) return true;
      continue;
    }
    if (action.type === 'clearDates') {
      if (card.start || card.due) return true;
      continue;
    }
    if (action.type === 'addComment') {
      return true;
    }
    if (action.type === 'setDescription') {
      const text = action.text ?? '';
      if (applyRuleText(card.description ?? '', text, action.mode, 'description') !== (card.description ?? '')) {
        return true;
      }
      continue;
    }
    if (action.type === 'setCardName') {
      const text = action.text ?? '';
      if (applyRuleText(card.name ?? '', text, action.mode, 'name') !== (card.name ?? '')) {
        return true;
      }
      continue;
    }
    if (action.type === 'applyChecklist') {
      return true;
    }
    if (action.type === 'createFollowUpCard') {
      return true;
    }
    if (action.type === 'markComplete') {
      if (!card.dueComplete) return true;
      continue;
    }
    if (action.type === 'reopenCard') {
      if (card.dueComplete) return true;
      continue;
    }
    if (action.type === 'archiveCard') {
      if (!card.closed) return true;
      continue;
    }
    if (action.type === 'stopChain') {
      return true;
    }
    if (action.type === 'moveToTop' || action.type === 'moveToBottom') {
      return true;
    }
  }
  return false;
}

export interface RuleDescribeContext {
  now?: Date;
  listNames?: Record<string, string>;
  boardNames?: Record<string, string>;
  labelNames?: Record<string, string>;
  memberNames?: Record<string, string>;
}

/** Descreve em pt-BR as alterações concretas que uma regra aplicaria em um cartão. */
export function describeRuleActionsForCard(
  rule: Rule,
  card: RuleCardState,
  context: RuleDescribeContext = {},
): string[] {
  const now = context.now ?? new Date();
  const changes: string[] = [];
  for (const action of rule.actions) {
    if (action.type === 'moveToList' && action.listId && card.idList !== action.listId) {
      const list = context.listNames?.[action.listId] ?? 'outra lista';
      changes.push(`Mover para "${list}"`);
    } else if (action.type === 'moveToPreviousList') {
      const fallback = action.listId ? context.listNames?.[action.listId] : undefined;
      changes.push(
        fallback
          ? `Voltar para a lista de origem (ou "${fallback}")`
          : 'Voltar para a lista de origem',
      );
    } else if (
      action.type === 'moveToBoard' &&
      action.targetBoardId &&
      action.targetListId &&
      (card.idBoard !== action.targetBoardId || card.idList !== action.targetListId)
    ) {
      const board = context.boardNames?.[action.targetBoardId] ?? 'outro quadro';
      const list = context.listNames?.[action.targetListId] ?? 'lista';
      changes.push(`Mover para "${board}" » "${list}"`);
    } else if (action.type === 'moveToTop') {
      changes.push('Mover para o topo');
    } else if (action.type === 'moveToBottom') {
      changes.push('Mover para o fim');
    } else if (action.type === 'addLabel' && action.labelId && !card.labels.some((l) => l.id === action.labelId)) {
      const name = action.labelName || context.labelNames?.[action.labelId] || 'etiqueta';
      changes.push(`Adicionar etiqueta "${name}"`);
    } else if (action.type === 'removeLabel' && action.labelId && card.labels.some((l) => l.id === action.labelId)) {
      const name = action.labelName || context.labelNames?.[action.labelId] || 'etiqueta';
      changes.push(`Remover etiqueta "${name}"`);
    } else if (action.type === 'addMember' && action.memberId && !(card.idMembers ?? []).includes(action.memberId)) {
      const name = action.memberName || context.memberNames?.[action.memberId] || 'membro';
      changes.push(`Adicionar responsável "${name}"`);
    } else if (action.type === 'removeMember' && action.memberId && (card.idMembers ?? []).includes(action.memberId)) {
      const name = action.memberName || context.memberNames?.[action.memberId] || 'membro';
      changes.push(`Remover responsável "${name}"`);
    } else if (action.type === 'setStartDate' && !dateTargetMatches(card.start, action, now)) {
      changes.push(
        `Definir início (${ruleDateLabel(action.days ?? 0, {
          businessDays: action.businessDays,
          time: action.time,
        })})`,
      );
    } else if (action.type === 'setDueDate' && !dateTargetMatches(card.due, action, now)) {
      changes.push(
        `Definir término (${ruleDateLabel(action.days ?? 0, {
          businessDays: action.businessDays,
          time: action.time,
        })})`,
      );
    } else if (action.type === 'clearDates' && (card.start || card.due)) {
      changes.push('Limpar início e término');
    } else if (action.type === 'addComment' && action.text?.trim()) {
      changes.push('Adicionar comentário');
    } else if (action.type === 'setDescription' && action.text?.trim()) {
      const next = applyRuleText(card.description ?? '', action.text, action.mode, 'description');
      if (next !== (card.description ?? '')) {
        changes.push(action.mode === 'replace' ? 'Substituir descrição' : 'Alterar descrição');
      }
    } else if (action.type === 'setCardName' && action.text?.trim()) {
      const next = applyRuleText(card.name ?? '', action.text, action.mode, 'name');
      if (next !== (card.name ?? '')) {
        changes.push(action.mode === 'replace' ? 'Substituir nome' : 'Alterar nome');
      }
    } else if (action.type === 'applyChecklist') {
      changes.push(`Aplicar checklist "${action.templateName || 'modelo'}"`);
    } else if (action.type === 'createFollowUpCard') {
      const list = action.targetListId ? (context.listNames?.[action.targetListId] ?? 'lista') : 'lista';
      changes.push(
        `${action.cloneCard ? 'Clonar cartão' : 'Criar acompanhamento'} em "${list}"`,
      );
    } else if (action.type === 'markComplete' && !card.dueComplete) {
      changes.push('Marcar como concluído');
    } else if (action.type === 'reopenCard' && card.dueComplete) {
      changes.push('Reabrir cartão');
    } else if (action.type === 'archiveCard' && !card.closed) {
      changes.push('Arquivar cartão');
    } else if (action.type === 'stopChain') {
      changes.push('Encerrar cadeia de regras');
    }
  }
  return changes;
}

/**
 * Usado pelo "Aplicar agora": a regra só age nos cartões que já estão na
 * condição do gatilho neste momento. Nunca aplica a ação em massa sem isso.
 * Regras de criação e saída de lista são transitórias, então nunca entram aqui.
 */
export function ruleAppliesNow(
  rule: Rule,
  card: EvaluatableRuleCard & { dueComplete: boolean },
  options: RuleEvalContext = {},
): boolean {
  if (rule.requiresSeiLink !== false && card.links.length === 0) return false;
  if (!rule.boardId || card.idBoard !== rule.boardId) return false;
  if (ruleIssue(rule)) return false;
  if (!evaluateRuleConditions(rule, card, options).passed) return false;

  const now = options.now ?? new Date();
  switch (rule.trigger.type) {
    case 'created':
    case 'leaveList':
    case 'processUnlinked':
    case 'checklistItemCompleted':
      return false;
    case 'completed':
      return card.dueComplete && matchesListFilter(rule, card.idList);
    case 'reopened':
      return !card.dueComplete && matchesListFilter(rule, card.idList);
    case 'enterList':
      return matchesListFilter(rule, card.idList);
    case 'enterAnyList':
      return matchesListFilter(rule, card.idList);
    case 'seiUpdated':
      return Boolean(options.seiUnread) && matchesListFilter(rule, card.idList);
    case 'seiAssigned':
      return (
        (options.processRecords ?? []).some((record) => Boolean(record.assignee?.trim())) &&
        matchesListFilter(rule, card.idList)
      );
    case 'seiMarkerAdded':
      return (
        (options.processRecords ?? []).some((record) => (record.markers?.length ?? 0) > 0) &&
        matchesListFilter(rule, card.idList)
      );
    case 'processLinked':
      return card.links.length > 0 && matchesListFilter(rule, card.idList);
    case 'labelAdded':
      return (
        matchesListFilter(rule, card.idList) &&
        (rule.trigger.triggerLabelId
          ? (card.labels ?? []).some((label) => label.id === rule.trigger.triggerLabelId)
          : (card.labels ?? []).length > 0)
      );
    case 'labelRemoved':
      return (
        matchesListFilter(rule, card.idList) &&
        (rule.trigger.triggerLabelId
          ? !(card.labels ?? []).some((label) => label.id === rule.trigger.triggerLabelId)
          : true)
      );
    case 'memberAdded':
      return (
        matchesListFilter(rule, card.idList) &&
        (rule.trigger.triggerMemberId
          ? (card.idMembers ?? []).includes(rule.trigger.triggerMemberId)
          : (card.idMembers ?? []).length > 0)
      );
    case 'memberRemoved':
      return (
        matchesListFilter(rule, card.idList) &&
        (rule.trigger.triggerMemberId
          ? !(card.idMembers ?? []).includes(rule.trigger.triggerMemberId)
          : true)
      );
    case 'checklistCompleted':
      return (
        matchesListFilter(rule, card.idList) &&
        (card.checklistItems ?? 0) > 0 &&
        (card.checklistChecked ?? 0) >= (card.checklistItems ?? 0)
      );
    case 'attachmentAdded':
      return matchesListFilter(rule, card.idList) && (card.attachmentCount ?? 0) > 0;
    case 'dueDateChanged':
      return Boolean(card.due) && matchesListFilter(rule, card.idList);
    case 'dueSoon':
      return (
        matchesListFilter(rule, card.idList) &&
        isDueSoon(card, rule.trigger.dueWithinDays ?? DEFAULT_DUE_SOON_DAYS, now)
      );
    case 'overdue':
      return matchesListFilter(rule, card.idList) && isOverdue(card, now);
    case 'staleDays':
      return (
        matchesListFilter(rule, card.idList) &&
        isCardStale(card, rule.trigger.staleDays ?? DEFAULT_STALE_DAYS, now)
      );
    default:
      return false;
  }
}
