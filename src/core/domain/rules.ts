export type RuleTriggerType = 'created' | 'completed' | 'enterList' | 'enterAnyList' | 'seiUpdated';

/** Condição de prazo avaliada junto com o gatilho. */
export type RuleDueState = 'any' | 'overdue' | 'today' | 'none' | 'complete';

/** Como o texto é aplicado na descrição ou no nome. */
export type RuleTextMode = 'append' | 'prepend' | 'replace';

export interface RuleTrigger {
  type: RuleTriggerType;
  /** Lista do quadro da regra que dispara `enterList` ou filtra os demais gatilhos. */
  listId?: string;
  /** Etiquetas exigidas no cartão para o gatilho. Vazio/ausente = sem condição. */
  labelIds?: string[];
  /** Etiquetas que o cartão NÃO pode ter. Vazio/ausente = sem exclusão. */
  excludeLabelIds?: string[];
  /** Como combinar várias etiquetas: qualquer uma (`any`, padrão) ou todas (`all`). */
  labelMode?: 'any' | 'all';
  /** Condição de prazo combinada com o gatilho. `any`/ausente = sem condição. */
  dueState?: RuleDueState;
}

export type RuleActionType =
  | 'moveToList'
  | 'moveToTop'
  | 'moveToBottom'
  | 'addLabel'
  | 'removeLabel'
  | 'setStartDate'
  | 'setDueDate'
  | 'clearDates'
  | 'addComment'
  | 'setDescription'
  | 'setCardName'
  | 'applyChecklist'
  | 'markComplete'
  | 'reopenCard';

export interface RuleAction {
  type: RuleActionType;
  listId?: string;
  labelId?: string;
  labelName?: string;
  /** Modelo de checklist (`applyChecklist`) salvo no storage local. */
  templateId?: string;
  /** Nome do modelo, usado para exibir e recuperar por nome se o ID mudar. */
  templateName?: string;
  /**
   * Dias somados à data do disparo (ou à data atual, com `fromCurrent`) nas
   * ações `setStartDate` e `setDueDate`. `0` significa hoje.
   */
  days?: number;
  /** Soma os dias à data atual do cartão em vez da data do disparo. */
  fromCurrent?: boolean;
  /** Só aplica a data se o campo estiver vazio. */
  onlyIfEmpty?: boolean;
  /**
   * Texto do comentário, da descrição (`setDescription`) ou do nome
   * (`setCardName`). Aceita `{processo}`, `{cartao}`, `{data}`, `{hora}`,
   * `{lista}`, `{quadro}` e `{regra}`.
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
  enterList: 'Ao entrar na lista',
  enterAnyList: 'Ao entrar em qualquer lista',
  seiUpdated: 'Quando o processo SEI for atualizado',
};

export const RULE_ACTION_LABELS: Record<RuleActionType, string> = {
  moveToList: 'Mover para a lista',
  moveToTop: 'Mover para o topo',
  moveToBottom: 'Mover para o fim',
  addLabel: 'Adicionar etiqueta',
  removeLabel: 'Remover etiqueta',
  setStartDate: 'Definir data de início',
  setDueDate: 'Definir data de término',
  clearDates: 'Limpar início e término',
  addComment: 'Adicionar comentário',
  setDescription: 'Alterar descrição do cartão',
  setCardName: 'Alterar nome do cartão',
  applyChecklist: 'Aplicar modelo de checklist',
  markComplete: 'Marcar como concluído',
  reopenCard: 'Reabrir cartão',
};

/** Ações que não precisam de configuração extra na interface. */
export const RULE_ACTION_WITHOUT_OPTIONS: ReadonlySet<RuleActionType> = new Set([
  'moveToTop',
  'moveToBottom',
  'clearDates',
  'markComplete',
  'reopenCard',
]);

/** Limite de deslocamento aceito nas ações de data, em dias. */
export const MAX_DATE_OFFSET_DAYS = 3650;

export const RULE_COMMENT_PLACEHOLDERS = [
  '{processo}',
  '{cartao}',
  '{data}',
  '{hora}',
  '{lista}',
  '{quadro}',
  '{regra}',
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

  const excludedIds = new Set(rule.trigger.excludeLabelIds ?? []);
  if ((rule.trigger.labelIds ?? []).some((id) => excludedIds.has(id))) {
    return 'Uma etiqueta não pode estar ao mesmo tempo em “Com” e “Sem”.';
  }

  if (rule.trigger.type === 'enterList' && !rule.trigger.listId) {
    return 'Escolha a lista que dispara a regra.';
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
  if (start && due && normalizeDays(start.days) > normalizeDays(due.days)) {
    return 'A data de início não pode ser posterior à data de término.';
  }
  if (findAction(rule, 'clearDates') && (start || due)) {
    return 'Use “Limpar início e término” sozinho, sem definir datas na mesma regra.';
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

/**
 * As condições de etiqueta e prazo das duas regras permitem que um mesmo
 * cartão atenda às duas? Regras com filtros de etiqueta diferentes e sem
 * etiqueta em comum miram grupos distintos de cartões e não geram aviso.
 */
function conditionsCanOverlap(first: Rule, second: Rule): boolean {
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
    // Prazos mutuamente exclusivos (atrasado, hoje, sem prazo ou concluído).
    // "concluído" e "sem prazo" podem coexistir, pois a conclusão não exige data.
    const pair = new Set([firstDue, secondDue]);
    const completeAndNone = pair.size === 2 && pair.has('complete') && pair.has('none');
    if (!completeAndNone) return false;
  }

  return true;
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
      const firstList = first.trigger.listId ?? '';
      const secondList = second.trigger.listId ?? '';
      if (firstList && secondList && firstList !== secondList) continue;
      if (!conditionsCanOverlap(first, second)) continue;

      const firstName = first.name || 'Nova regra';
      const secondName = second.name || 'Nova regra';

      const firstMove = first.actions.find(
        (action) => action.type === 'moveToList' && action.listId,
      )?.listId;
      const secondMove = second.actions.find(
        (action) => action.type === 'moveToList' && action.listId,
      )?.listId;
      if (firstMove && secondMove && firstMove !== secondMove) {
        push(first.id, `Também move cartões para outra lista em “${secondName}”.`);
        push(second.id, `Também move cartões para outra lista em “${firstName}”.`);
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
      if (firstDescription && secondDescription && (firstDescription.mode === 'replace' || secondDescription.mode === 'replace')) {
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
  kind: 'created' | 'completed' | 'moved' | 'seiUpdated';
  fromListId?: string | null;
  toListId?: string | null;
}

export interface RuleRunMove {
  cardId: string;
  cardName: string;
  fromListId: string;
  toListId: string;
}

export interface RuleRunLabel {
  cardId: string;
  cardName: string;
  labelId: string;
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

export interface RuleRun {
  id: string;
  at: number;
  ruleId: string;
  ruleName: string;
  moves: RuleRunMove[];
  labels: RuleRunLabel[];
  dates: RuleRunDate[];
  comments: RuleRunComment[];
  completes: RuleRunComplete[];
  descriptions: RuleRunText[];
  names: RuleRunText[];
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
    (run.names?.length ?? 0)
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
  if (state === 'overdue') return startOfLocalDay(due) < startOfLocalDay(now);
  if (state === 'today') return startOfLocalDay(due) === startOfLocalDay(now);
  return true;
}

export function ruleMatches(
  rule: Rule,
  event: RuleEvent,
  card: {
    idBoard: string;
    idList: string;
    links: string[];
    labels?: Array<{ id: string }>;
    due?: string | null;
    dueComplete?: boolean;
  },
): boolean {
  if (!rule.enabled) return false;
  if (rule.requiresSeiLink !== false && card.links.length === 0) return false;
  if (!rule.boardId || card.idBoard !== rule.boardId) return false;
  if (ruleIssue(rule)) return false;
  if (!ruleLabelMatches(rule, card)) return false;
  if (!ruleDueMatches(rule, card)) return false;

  switch (rule.trigger.type) {
    case 'created':
      return event.kind === 'created' && (!rule.trigger.listId || card.idList === rule.trigger.listId);
    case 'completed':
      return event.kind === 'completed' && (!rule.trigger.listId || card.idList === rule.trigger.listId);
    case 'enterList':
      return (event.kind === 'moved' || event.kind === 'created') && event.toListId === rule.trigger.listId;
    case 'enterAnyList':
      return (
        (event.kind === 'moved' || event.kind === 'created') &&
        Boolean(event.toListId) &&
        (!rule.trigger.listId || event.toListId === rule.trigger.listId)
      );
    case 'seiUpdated':
      if (event.kind !== 'seiUpdated') return false;
      return rule.trigger.listId ? card.idList === rule.trigger.listId : true;
    default:
      return false;
  }
}

/** Data (ISO) usada pelas ações de início/término, ao meio-dia local. */
export function ruleDate(days = 0, base = new Date()): string {
  const date = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 12, 0, 0, 0);
  date.setDate(date.getDate() + normalizeDays(days));
  return date.toISOString();
}

export function ruleDateLabel(days = 0): string {
  const value = normalizeDays(days);
  if (value === 0) return 'hoje';
  if (value === 1) return 'amanhã';
  if (value === -1) return 'ontem';
  return value > 0 ? `em ${value} dias` : `há ${Math.abs(value)} dias`;
}

/** Mesmo dia do calendário local? Usado para não repetir a ação de data. */
export function ruleDateMatches(value: string | null | undefined, days = 0, base = new Date()): boolean {
  if (!value) return false;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return false;
  const target = new Date(base.getFullYear(), base.getMonth(), base.getDate() + normalizeDays(days));
  return (
    date.getFullYear() === target.getFullYear() &&
    date.getMonth() === target.getMonth() &&
    date.getDate() === target.getDate()
  );
}

export interface RuleCommentContext {
  processNumber?: string | null;
  cardName?: string;
  boardName?: string;
  listName?: string;
  ruleName?: string;
  now?: Date;
}

/** Troca os marcadores do comentário pelos dados do cartão. */
export function renderRuleComment(text: string, context: RuleCommentContext = {}): string {
  const now = context.now ?? new Date();
  const values: Record<string, string> = {
    processo: context.processNumber ?? '',
    cartao: context.cardName ?? '',
    quadro: context.boardName ?? '',
    lista: context.listName ?? '',
    regra: context.ruleName ?? '',
    data: now.toLocaleDateString('pt-BR'),
    hora: now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
  };
  return text
    .replace(
      /\{(processo|cartao|quadro|lista|regra|data|hora)\}/gi,
      (_match, key: string) => values[key.toLowerCase()] ?? '',
    )
    .trim();
}

export interface RuleCardState {
  idList: string;
  labels: Array<{ id: string }>;
  name?: string;
  description?: string;
  start?: string | null;
  due?: string | null;
  dueComplete?: boolean;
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
  if (Number.isNaN(base.getTime())) return false;
  return ruleDateMatches(value, action.days, base);
}

/** Verifica se a regra ainda mudaria algo no cartão. Usado no "Aplicar agora". */
export function ruleWouldChange(rule: Rule, card: RuleCardState, now = new Date()): boolean {
  for (const action of rule.actions) {
    if (action.type === 'moveToList' && action.listId) {
      if (card.idList !== action.listId) return true;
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
      // Comentários são cumulativos: sempre há o que registrar.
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
      // A execução ignora modelos já aplicados (mesmo nome de checklist).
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
    if (action.type === 'moveToTop' || action.type === 'moveToBottom') {
      // A posição não vem no cartão; mover sempre conta como ação.
      return true;
    }
  }
  return false;
}

/**
 * Usado pelo "Aplicar agora": a regra só age nos cartões que já estão na
 * condição do gatilho neste momento. Nunca aplica a ação em massa sem isso.
 * Regras de criação não têm condição retroativa, então nunca entram aqui.
 */
export function ruleAppliesNow(
  rule: Rule,
  card: {
    idBoard: string;
    idList: string;
    due?: string | null;
    dueComplete: boolean;
    links: string[];
    labels?: Array<{ id: string }>;
  },
  options: { seiUnread?: boolean } = {},
): boolean {
  if (rule.requiresSeiLink !== false && card.links.length === 0) return false;
  if (!rule.boardId || card.idBoard !== rule.boardId) return false;
  if (ruleIssue(rule)) return false;
  if (!ruleLabelMatches(rule, card)) return false;
  if (!ruleDueMatches(rule, card)) return false;

  switch (rule.trigger.type) {
    case 'created':
      return false;
    case 'completed':
      return card.dueComplete && (!rule.trigger.listId || card.idList === rule.trigger.listId);
    case 'enterList':
      return card.idList === rule.trigger.listId;
    case 'enterAnyList':
      return !rule.trigger.listId || card.idList === rule.trigger.listId;
    case 'seiUpdated':
      if (!options.seiUnread) return false;
      return rule.trigger.listId ? card.idList === rule.trigger.listId : true;
    default:
      return false;
  }
}
