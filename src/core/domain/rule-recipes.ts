import { createRule, type Rule } from './rules';
import type { TrelloLabel, TrelloList } from './types';

export interface RuleRecipe {
  id: string;
  title: string;
  /** Resumo curto (mantido para compatibilidade com consumidores existentes). */
  description: string;
  /** Explicação objetiva do objetivo da regra. */
  summary: string;
  /** Gatilho em português simples. */
  when: string;
  /** Lista clara das ações executadas. */
  then: string[];
  /** O que vale conferir antes de ativar a regra. */
  reviewHint: string;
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
    id: 'completed-to-done',
    title: 'Concluído vai para "Concluído"',
    description: 'Ao concluir um cartão, move automaticamente para a lista "Concluído".',
    summary: 'Mantém o quadro limpo levando todo cartão concluído para a coluna final.',
    when: 'Quando um cartão for marcado como concluído.',
    then: ['Mover o cartão para a lista "Concluído" (ou equivalente do quadro).'],
    reviewHint: 'Confira se a lista selecionada é exatamente a sua coluna de concluídos.',
    category: 'fluxo',
    build: (boardId, lists) =>
      createRule({
        name: 'Concluído vai para "Concluído"',
        enabled: false,
        boardId,
        trigger: { type: 'completed' },
        actions: [
          {
            type: 'moveToList',
            listId: findListId(lists, ['conclu', 'finaliz', 'pronto', 'encerrad', 'feito']),
          },
        ],
      }),
  },
  {
    id: 'reopen-return-origin',
    title: 'Reaberto volta para a lista de origem',
    description:
      'Ao reabrir um cartão concluído, devolve para a lista anterior de onde ele veio, coloca no topo e comenta.',
    summary:
      'Devolve o cartão automaticamente para a lista em que ele estava antes de ser concluído.',
    when: 'Quando um cartão concluído for reaberto.',
    then: [
      'Voltar para a lista de origem (ou lista alternativa configurada).',
      'Mover para o topo da lista.',
      'Adicionar comentário registrando data e hora da reabertura.',
    ],
    reviewHint:
      'Escolha uma lista alternativa opcional (ex.: Em andamento) caso o cartão ainda não tenha histórico de origem.',
    category: 'fluxo',
    build: (boardId, lists) =>
      createRule({
        name: 'Reaberto volta para a lista de origem',
        enabled: false,
        boardId,
        trigger: { type: 'reopened' },
        actions: [
          {
            type: 'moveToPreviousList',
            listId: findListId(lists, ['andamento', 'execu', 'fazendo', 'demanda', 'fila']),
          },
          { type: 'moveToTop' },
          { type: 'addComment', text: 'Cartão reaberto em {data} às {hora}.' },
        ],
      }),
  },
  {
    id: 'sei-update-reopen-done',
    title: 'Novidade do SEI reabre cartão concluído',
    description:
      'Se um processo com cartão concluído tiver novidade no SEI, reabre o cartão e devolve para a lista de origem.',
    summary:
      'Evita perder despachos novos em processos que já estavam marcados como concluídos.',
    when: 'Quando o processo SEI for atualizado e o cartão estiver com prazo concluído.',
    then: [
      'Reabrir o cartão (desmarcar como concluído).',
      'Voltar para a lista de origem (ou lista alternativa).',
      'Mover para o topo e registrar comentário com data e hora.',
    ],
    reviewHint: 'Revise a lista alternativa para cartões sem histórico de movimentação.',
    category: 'sei',
    build: (boardId, lists) =>
      createRule({
        name: 'Novidade do SEI reabre concluído',
        enabled: false,
        boardId,
        trigger: { type: 'seiUpdated', dueState: 'complete' },
        actions: [
          { type: 'reopenCard' },
          {
            type: 'moveToPreviousList',
            listId: findListId(lists, ['novos', 'atualiz', 'análise', 'analise', 'andamento']),
          },
          { type: 'moveToTop' },
          {
            type: 'addComment',
            text: 'Reaberto automaticamente: processo {processo} teve novidade no SEI em {data} às {hora}.',
          },
        ],
      }),
  },
  {
    id: 'leave-done-reopen',
    title: 'Saiu de "Concluído" reabre o cartão',
    description:
      'Ao arrastar um cartão para fora da lista "Concluído", desmarca a conclusão e sobe ao topo.',
    summary:
      'Garante que cartões trazidos de volta ao fluxo não fiquem marcados como concluídos por engano.',
    when: 'Quando um cartão sair da lista "Concluído".',
    then: ['Reabrir o cartão.', 'Mover para o topo da nova lista.'],
    reviewHint: 'Confirme qual é a lista de saída (sua coluna "Concluído").',
    category: 'fluxo',
    build: (boardId, lists) =>
      createRule({
        name: 'Saiu de Concluído reabre',
        enabled: false,
        boardId,
        trigger: {
          type: 'leaveList',
          listId: findListId(lists, ['conclu', 'finaliz', 'pronto', 'feito']),
        },
        actions: [{ type: 'reopenCard' }, { type: 'moveToTop' }],
      }),
  },
  {
    id: 'sei-update-triage',
    title: 'Triagem de novidade do SEI',
    description: 'Quando o processo SEI atualizar, move para a lista de análise, sobe ao topo e comenta.',
    summary: 'Centraliza em uma fila de triagem os cartões cujos processos receberam novo andamento.',
    when: 'Quando o processo SEI for atualizado (uma vez por novidade).',
    then: [
      'Mover para a lista de análise/novos.',
      'Mover para o topo da lista.',
      'Adicionar comentário com número, tipo, data e hora.',
    ],
    reviewHint: 'Selecione a lista onde sua equipe faz a triagem de novidades.',
    category: 'sei',
    build: (boardId, lists) =>
      createRule({
        name: 'Novidade do SEI vai para análise',
        enabled: false,
        boardId,
        trigger: { type: 'seiUpdated' },
        actions: [
          {
            type: 'moveToList',
            listId: findListId(lists, ['novos', 'atualiz', 'análise', 'analise', 'entrada', 'demanda']),
          },
          { type: 'moveToTop' },
          {
            type: 'addComment',
            text: 'Processo {processo} ({tipo}) atualizado no SEI em {data} às {hora}.',
          },
        ],
      }),
  },
  {
    id: 'sei-type-routing',
    title: 'Roteamento por tipo de processo SEI',
    description: 'Se o processo for de determinado tipo no SEI, direciona à lista e encerra a cadeia.',
    summary: 'Separa automaticamente novos cartões por assunto (ex.: Licitação, Dispensa, Contratos).',
    when: 'Ao criar o cartão, se o tipo do processo SEI contiver os termos configurados.',
    then: [
      'Mover para a lista correspondente.',
      'Encerrar a cadeia de regras para evitar sobrescrita.',
    ],
    reviewHint: 'Edite os termos em "Metadados do SEI" e a lista de destino.',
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
    id: 'sei-marker-priority',
    title: 'Marcador do SEI prioriza o cartão',
    description:
      'Quando um marcador prioritário for adicionado no SEI, aplica etiqueta, sobe ao topo e define prazo curto.',
    summary: 'Reflete imediatamente no Trello os marcadores de urgência definidos dentro do SEI.',
    when: 'Quando um marcador contendo "Prioritário" ou "Urgente" for adicionado no SEI.',
    then: [
      'Adicionar etiqueta de urgência (se disponível no quadro).',
      'Mover para o topo da lista.',
      'Definir término em 2 dias úteis às 18:00 (somente se estiver vazio).',
    ],
    reviewHint: 'Ajuste os nomes dos marcadores do SEI e confirme a etiqueta do quadro.',
    category: 'sei',
    build: (boardId, _lists, labels) => {
      const label = findLabel(labels, ['urgente', 'priorit', 'crític', 'critic', 'atenção']);
      return createRule({
        name: 'Marcador do SEI prioriza cartão',
        enabled: false,
        boardId,
        trigger: {
          type: 'seiMarkerAdded',
          seiMarker: 'Prioritário, Urgente',
        },
        actions: [
          ...(label ? [{ type: 'addLabel' as const, labelId: label.id, labelName: label.name }] : []),
          { type: 'moveToTop' },
          { type: 'setDueDate', days: 2, businessDays: true, time: '18:00', onlyIfEmpty: true },
        ],
      });
    },
  },
  {
    id: 'sei-assigned-notify',
    title: 'Atribuição no SEI registra histórico',
    description:
      'Quando a atribuição do processo mudar no SEI, sobe o cartão e registra quem assumiu no comentário.',
    summary: 'Mantém rastro de quem ficou responsável pelo processo sem precisar abrir o SEI.',
    when: 'Quando o usuário atribuído ao processo mudar na lista do SEI.',
    then: [
      'Mover o cartão para o topo.',
      'Comentar o nome do usuário atribuído com data e hora.',
    ],
    reviewHint: 'Você pode adicionar uma condição de "Atribuído no SEI" para filtrar só o seu usuário.',
    category: 'sei',
    build: (boardId) =>
      createRule({
        name: 'Registrar mudança de atribuição SEI',
        enabled: false,
        boardId,
        trigger: { type: 'seiAssigned' },
        actions: [
          { type: 'moveToTop' },
          {
            type: 'addComment',
            text: 'Processo {processo} atribuído a {atribuido} no SEI em {data} às {hora}.',
          },
        ],
      }),
  },
  {
    id: 'business-days-deadline',
    title: 'Prazo automático em dias úteis',
    description: 'Ao criar um cartão, define início hoje e término em 5 dias úteis às 18:00.',
    summary: 'Padroniza o prazo inicial de novos cartões sem sobrescrever datas já preenchidas.',
    when: 'Ao criar um cartão pela extensão.',
    then: [
      'Definir início hoje às 09:00 (se vazio).',
      'Definir término em 5 dias úteis às 18:00 (se vazio).',
    ],
    reviewHint: 'Ajuste a quantidade de dias úteis e os horários conforme seu SLA.',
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
    id: 'due-soon-warning',
    title: 'Alerta de prazo próximo',
    description: 'Quando faltar até 2 dias para o vencimento, adiciona etiqueta e registra lembrete.',
    summary: 'Dá visibilidade antecipada aos cartões prestes a vencer (verificado a cada 15 min).',
    when: 'Quando o prazo estiver a 2 dias ou menos de vencer.',
    then: [
      'Adicionar etiqueta de atenção/prazo (se disponível).',
      'Adicionar comentário de lembrete com a data do prazo.',
    ],
    reviewHint: 'Confirme a antecedência em dias e a etiqueta aplicada.',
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
    summary: 'Coloca demandas vencidas no topo para tratamento imediato.',
    when: 'Quando a data de vencimento do cartão expirar sem conclusão.',
    then: [
      'Mover para o topo da lista.',
      'Adicionar etiqueta de atraso/urgente (se disponível).',
      'Registrar comentário informando o vencimento.',
    ],
    reviewHint: 'Escolha a etiqueta de atraso correta do seu quadro.',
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
    id: 'stale-card-alert',
    title: 'Cartão parado sem movimentação',
    description: 'Quando ficar 7 dias sem atividade, destaca com etiqueta e registra lembrete.',
    summary: 'Ajuda a identificar processos esquecidos no quadro mesmo quando não têm prazo definido.',
    when: 'Quando o cartão estiver sem atividade há 7 dias ou mais (e não concluído).',
    then: [
      'Adicionar etiqueta de acompanhamento/atenção (se disponível).',
      'Adicionar comentário lembrando de revisar o andamento.',
    ],
    reviewHint: 'Ajuste o número de dias sem atividade e, se quiser, filtre por lista.',
    category: 'prazos',
    build: (boardId, _lists, labels) => {
      const label = findLabel(labels, ['atenção', 'atencao', 'aguard', 'prazo', 'urgente']);
      return createRule({
        name: 'Aviso de cartão parado (7 dias)',
        enabled: false,
        boardId,
        trigger: { type: 'staleDays', staleDays: 7 },
        actions: [
          ...(label ? [{ type: 'addLabel' as const, labelId: label.id, labelName: label.name }] : []),
          {
            type: 'addComment',
            text: 'Sem atividade há pelo menos 7 dias. Revisar andamento em {data}.',
          },
        ],
      });
    },
  },
  {
    id: 'checklist-done-advance',
    title: 'Checklist completa conclui cartão',
    description: 'Quando todos os itens da checklist forem marcados, conclui e move para revisão/concluído.',
    summary: 'Conclui o cartão automaticamente assim que todas as etapas da checklist terminam.',
    when: 'Quando 100% dos itens da checklist forem marcados como concluídos.',
    then: [
      'Marcar o cartão como concluído.',
      'Mover para a lista de revisão/concluído.',
    ],
    reviewHint: 'Confirme a lista de destino (ex.: Revisão ou Concluído).',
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
    id: 'followup-and-archive',
    title: 'Gerar acompanhamento e arquivar',
    description: 'Ao concluir, cria um cartão de acompanhamento em 3 dias úteis e arquiva o atual.',
    summary: 'Encerra a entrega principal e agenda automaticamente a checagem pós-conclusão.',
    when: 'Quando o cartão for marcado como concluído.',
    then: [
      'Criar cartão de acompanhamento com vínculo SEI e prazo em 3 dias úteis.',
      'Arquivar o cartão original.',
    ],
    reviewHint: 'Atenção: este modelo arquiva o cartão concluído; revise a lista do acompanhamento.',
    category: 'qualidade',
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
  {
    id: 'checklist-item-advance',
    title: 'Item-chave da checklist avança cartão',
    description:
      'Quando um item com "Parecer", "Aprovação" ou "Assinatura" for concluído, sobe o cartão e registra comentário.',
    summary: 'Destaca imediatamente o cartão ao concluir etapas críticas da checklist.',
    when: 'Quando um item de checklist contendo "Parecer", "Aprovação" ou "Assinatura" for marcado.',
    then: [
      'Mover o cartão para o topo da lista.',
      'Registrar comentário com data e hora da etapa concluída.',
    ],
    reviewHint: 'Ajuste os termos do item em "Quando" para os nomes usados na sua checklist.',
    category: 'qualidade',
    build: (boardId) =>
      createRule({
        name: 'Item-chave da checklist destaca cartão',
        enabled: false,
        boardId,
        trigger: {
          type: 'checklistItemCompleted',
          checkItemText: 'Parecer, Aprovação, Assinatura',
        },
        actions: [
          { type: 'moveToTop' },
          { type: 'addComment', text: 'Etapa da checklist concluída em {data} às {hora}.' },
        ],
      }),
  },
  {
    id: 'attachment-review',
    title: 'Anexo adicionado destaca para revisão',
    description: 'Sempre que um arquivo ou link for anexado ao cartão, sobe ao topo e comenta.',
    summary: 'Evita perder documentos novos incluídos no cartão por você ou pela equipe.',
    when: 'Quando um anexo (arquivo ou link) for adicionado ao cartão.',
    then: [
      'Mover o cartão para o topo da lista.',
      'Adicionar comentário registrando data e hora do novo anexo.',
    ],
    reviewHint: 'Se preferir, adicione uma condição de lista para monitorar só colunas em revisão.',
    category: 'fluxo',
    build: (boardId) =>
      createRule({
        name: 'Novo anexo destaca para revisão',
        enabled: false,
        boardId,
        trigger: { type: 'attachmentAdded' },
        actions: [
          { type: 'moveToTop' },
          { type: 'addComment', text: 'Novo anexo adicionado ao cartão em {data} às {hora}.' },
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
