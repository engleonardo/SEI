import { createRule, type Rule } from './rules';
import type { TrelloLabel, TrelloList } from './types';

export interface RuleRecipe {
  id: string;
  title: string;
  description: string;
  category: 'prazos' | 'sei' | 'fluxo' | 'qualidade';
  build: (boardId: string, lists: TrelloList[], labels: TrelloLabel[]) => Rule;
}

function findListId(lists: TrelloList[], hints: string[]): string | undefined {
  for (const hint of hints) {
    const found = lists.find((list) =>
      list.name.toLocaleLowerCase('pt-BR').includes(hint.toLocaleLowerCase('pt-BR')),
    );
    if (found) return found.id;
  }
  return lists[0]?.id;
}

function findLabel(labels: TrelloLabel[], hints: string[]): TrelloLabel | undefined {
  for (const hint of hints) {
    const found = labels.find((label) =>
      (label.name || '').toLocaleLowerCase('pt-BR').includes(hint.toLocaleLowerCase('pt-BR')),
    );
    if (found) return found;
  }
  return labels[0];
}

export const RULE_RECIPES: RuleRecipe[] = [
  {
    id: 'business-days-deadline',
    title: 'Prazo automático em dias úteis',
    description: 'Ao criar um cartão, define início hoje e término em 5 dias úteis às 18:00.',
    category: 'prazos',
    build: (boardId) =>
      createRule({
        name: 'Prazo em 5 dias úteis',
        enabled: false,
        boardId,
        trigger: { type: 'created' },
        actions: [
          { type: 'setStartDate', days: 0, businessDays: true, time: '09:00', onlyIfEmpty: true },
          { type: 'setDueDate', days: 5, businessDays: true, time: '18:00', onlyIfEmpty: true },
        ],
      }),
  },
  {
    id: 'sei-update-triage',
    title: 'Triagem de novidade do SEI',
    description: 'Quando o processo SEI atualizar, move para a lista de análise, sobe ao topo e comenta.',
    category: 'sei',
    build: (boardId, lists) =>
      createRule({
        name: 'Novidade do SEI vai para análise',
        enabled: false,
        boardId,
        trigger: { type: 'seiUpdated' },
        actions: [
          { type: 'moveToList', listId: findListId(lists, ['análise', 'analise', 'entrada', 'demanda']) },
          { type: 'moveToTop' },
          {
            type: 'addComment',
            text: 'Processo {processo} ({tipo}) atualizado no SEI em {data} às {hora}.',
          },
        ],
      }),
  },
  {
    id: 'due-soon-warning',
    title: 'Alerta de prazo próximo',
    description: 'Quando faltar até 2 dias para o vencimento, adiciona etiqueta e registra lembrete.',
    category: 'prazos',
    build: (boardId, _lists, labels) => {
      const label = findLabel(labels, ['urgente', 'atenção', 'atencao', 'prazo']);
      return createRule({
        name: 'Aviso de vencimento próximo',
        enabled: false,
        boardId,
        trigger: { type: 'dueSoon', dueWithinDays: 2 },
        actions: [
          ...(label ? [{ type: 'addLabel' as const, labelId: label.id, labelName: label.name }] : []),
          { type: 'addComment', text: 'Atenção: prazo vence em {prazo} ({titulo}).' },
        ],
      });
    },
  },
  {
    id: 'overdue-escalation',
    title: 'Escalonar cartão atrasado',
    description: 'Quando vencer, sobe ao topo da lista e marca com etiqueta de atraso/urgente.',
    category: 'prazos',
    build: (boardId, _lists, labels) => {
      const label = findLabel(labels, ['atras', 'urgente', 'crític', 'critic']);
      return createRule({
        name: 'Escalonar vencidos',
        enabled: false,
        boardId,
        trigger: { type: 'overdue' },
        actions: [
          { type: 'moveToTop' },
          ...(label ? [{ type: 'addLabel' as const, labelId: label.id, labelName: label.name }] : []),
          { type: 'addComment', text: 'Cartão vencido desde {prazo}. Priorizado em {data}.' },
        ],
      });
    },
  },
  {
    id: 'checklist-done-advance',
    title: 'Checklist completa conclui cartão',
    description: 'Quando todos os itens da checklist forem marcados, conclui e move para revisão/concluído.',
    category: 'qualidade',
    build: (boardId, lists) =>
      createRule({
        name: 'Checklist completa conclui e move',
        enabled: false,
        boardId,
        trigger: { type: 'checklistCompleted' },
        actions: [
          { type: 'markComplete' },
          { type: 'moveToList', listId: findListId(lists, ['revis', 'conclu', 'pronto', 'final']) },
        ],
      }),
  },
  {
    id: 'reopen-return',
    title: 'Reaberto volta para andamento',
    description: 'Ao reabrir um cartão concluído, devolve para a lista de execução e comenta.',
    category: 'fluxo',
    build: (boardId, lists) =>
      createRule({
        name: 'Reaberto retorna para andamento',
        enabled: false,
        boardId,
        trigger: { type: 'reopened' },
        actions: [
          { type: 'moveToList', listId: findListId(lists, ['andamento', 'execu', 'fazendo', 'fila']) },
          { type: 'moveToTop' },
          { type: 'addComment', text: 'Cartão reaberto em {data} às {hora}.' },
        ],
      }),
  },
  {
    id: 'sei-type-routing',
    title: 'Roteamento por tipo de processo SEI',
    description: 'Se o processo for de determinado tipo no SEI, direciona à lista e encerra a cadeia.',
    category: 'sei',
    build: (boardId, lists) =>
      createRule({
        name: 'Rotear por tipo de processo',
        enabled: false,
        boardId,
        trigger: {
          type: 'created',
          seiProcessType: 'Licitação, Dispensa',
        },
        actions: [
          { type: 'moveToList', listId: findListId(lists, ['licita', 'compra', 'análise', 'analise']) },
          { type: 'stopChain' },
        ],
      }),
  },
  {
    id: 'followup-and-archive',
    title: 'Gerar acompanhamento e arquivar',
    description: 'Ao concluir, cria um cartão de acompanhamento em 3 dias úteis e arquiva o atual.',
    category: 'fluxo',
    build: (boardId, lists) =>
      createRule({
        name: 'Acompanhamento pós-conclusão',
        enabled: false,
        boardId,
        trigger: { type: 'completed' },
        actions: [
          {
            type: 'createFollowUpCard',
            targetBoardId: boardId,
            targetListId: findListId(lists, ['acompanhamento', 'entrada', 'pendente', 'fila']),
            text: 'Acompanhar: {titulo}',
            keepSeiLinks: true,
            days: 3,
            businessDays: true,
            time: '09:00',
          },
          { type: 'archiveCard' },
        ],
      }),
  },
];

export function instantiateRecipe(
  recipeId: string,
  boardId: string,
  lists: TrelloList[],
  labels: TrelloLabel[],
): Rule | null {
  const recipe = RULE_RECIPES.find((item) => item.id === recipeId);
  if (!recipe) return null;
  return recipe.build(boardId, lists, labels);
}
