import { describe, expect, it } from 'vitest';
import {
  MAX_DATE_OFFSET_DAYS,
  addBusinessDays,
  createRule,
  defaultRules,
  describeRuleActionsForCard,
  evaluateRuleConditions,
  isCardStale,
  isValidRuleTime,
  renderRuleComment,
  ruleAppliesNow,
  ruleConflicts,
  ruleDate,
  ruleDateLabel,
  ruleDateMatches,
  ruleIsConfigured,
  ruleIssue,
  ruleMatches,
  ruleRunChangeCount,
  ruleWouldChange,
  type Rule,
  type RuleRun,
} from './rules';
import { RULE_RECIPES, instantiateRecipe } from './rule-recipes';

const card = { idBoard: 'board-1', idList: 'list-1', links: ['11111.111111/2024-11'] };
const unlinked = { ...card, links: [] };

function rule(overrides: Partial<Rule> = {}): Rule {
  return createRule({ enabled: true, boardId: 'board-1', ...overrides });
}

describe('regras', () => {
  it('cria 6 regras iniciais desativadas e sem quadro', () => {
    const rules = defaultRules();
    expect(rules).toHaveLength(6);
    expect(rules.every((item) => !item.enabled)).toBe(true);
    expect(rules.every((item) => item.boardId === '')).toBe(true);
    expect(rules.some((item) => item.trigger.type === 'created')).toBe(true);
    expect(rules.some((item) => item.actions.some((action) => action.type === 'addComment'))).toBe(true);
  });

  it('não aplica regras em cartões sem vínculo com o SEI', () => {
    const completed = rule({ trigger: { type: 'completed' }, actions: [{ type: 'moveToTop' }] });
    expect(ruleMatches(completed, { kind: 'completed' }, card)).toBe(true);
    expect(ruleMatches(completed, { kind: 'completed' }, unlinked)).toBe(false);
  });

  it('permite liberar cartões sem vínculo em uma regra específica', () => {
    const completed = rule({
      requiresSeiLink: false,
      trigger: { type: 'completed' },
      actions: [{ type: 'moveToTop' }],
    });
    expect(ruleMatches(completed, { kind: 'completed' }, card)).toBe(true);
    expect(ruleMatches(completed, { kind: 'completed' }, unlinked)).toBe(true);
    expect(ruleAppliesNow(completed, { ...unlinked, dueComplete: true })).toBe(true);
    expect(ruleAppliesNow(completed, { ...unlinked, dueComplete: false })).toBe(false);
  });

  it('não aplica regras em cartões de outro quadro', () => {
    const completed = rule({ trigger: { type: 'completed' }, actions: [{ type: 'moveToTop' }] });
    expect(ruleMatches(completed, { kind: 'completed' }, { ...card, idBoard: 'board-2' })).toBe(false);
  });

  it('dispara ao concluir o cartão', () => {
    const completed = rule({ trigger: { type: 'completed' }, actions: [{ type: 'moveToTop' }] });
    expect(ruleMatches(completed, { kind: 'completed' }, card)).toBe(true);
    expect(ruleMatches(completed, { kind: 'seiUpdated' }, card)).toBe(false);
  });

  it('dispara ao entrar na lista configurada', () => {
    const enter = rule({
      trigger: { type: 'enterList', listId: 'list-9' },
      actions: [{ type: 'moveToTop' }],
    });
    expect(ruleMatches(enter, { kind: 'moved', toListId: 'list-9' }, card)).toBe(true);
    expect(ruleMatches(enter, { kind: 'moved', toListId: 'list-2' }, card)).toBe(false);
  });

  it('dispara ao entrar em qualquer lista', () => {
    const enter = rule({ trigger: { type: 'enterAnyList' }, actions: [{ type: 'moveToTop' }] });
    expect(ruleMatches(enter, { kind: 'moved', toListId: 'list-2' }, card)).toBe(true);
    expect(ruleMatches(enter, { kind: 'seiUpdated' }, card)).toBe(false);
  });

  it('dispara quando o processo SEI é atualizado', () => {
    const sei = rule({
      trigger: { type: 'seiUpdated', listId: 'list-1' },
      actions: [{ type: 'moveToTop' }],
    });
    expect(ruleMatches(sei, { kind: 'seiUpdated' }, card)).toBe(true);
    expect(ruleMatches(sei, { kind: 'seiUpdated' }, { ...card, idList: 'list-2' })).toBe(false);
    expect(ruleMatches(sei, { kind: 'moved', toListId: 'list-1' }, card)).toBe(false);
  });

  it('exige etiquetas no gatilho com modo qualquer ou todas', () => {
    const anyRule = rule({
      trigger: { type: 'completed', labelIds: ['label-1', 'label-2'] },
      actions: [{ type: 'moveToTop' }],
    });
    expect(
      ruleMatches(anyRule, { kind: 'completed' }, { ...card, labels: [{ id: 'label-1' }] }),
    ).toBe(true);
    expect(
      ruleMatches(anyRule, { kind: 'completed' }, { ...card, labels: [{ id: 'label-3' }] }),
    ).toBe(false);

    const allRule = rule({
      trigger: { type: 'completed', labelIds: ['label-1', 'label-2'], labelMode: 'all' },
      actions: [{ type: 'moveToTop' }],
    });
    expect(
      ruleMatches(allRule, { kind: 'completed' }, { ...card, labels: [{ id: 'label-1' }] }),
    ).toBe(false);
    expect(
      ruleMatches(allRule, { kind: 'completed' }, {
        ...card,
        labels: [{ id: 'label-1' }, { id: 'label-2' }],
      }),
    ).toBe(true);

    expect(
      ruleAppliesNow(allRule, {
        ...card,
        dueComplete: true,
        labels: [{ id: 'label-1' }, { id: 'label-2' }],
      }),
    ).toBe(true);
  });

  it('exclui etiquetas do gatilho e combina com a condição de prazo', () => {
    const excluded = rule({
      trigger: { type: 'completed', excludeLabelIds: ['label-x'] },
      actions: [{ type: 'moveToTop' }],
    });
    expect(
      ruleMatches(excluded, { kind: 'completed' }, { ...card, labels: [{ id: 'label-x' }] }),
    ).toBe(false);
    expect(
      ruleMatches(excluded, { kind: 'completed' }, { ...card, labels: [{ id: 'label-y' }] }),
    ).toBe(true);

    const due = rule({
      trigger: { type: 'completed', dueState: 'overdue' },
      actions: [{ type: 'moveToTop' }],
    });
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
    expect(
      ruleMatches(due, { kind: 'completed' }, { ...card, due: yesterday, dueComplete: false }),
    ).toBe(true);
    expect(
      ruleMatches(due, { kind: 'completed' }, { ...card, due: tomorrow, dueComplete: false }),
    ).toBe(false);
    expect(
      ruleMatches(due, { kind: 'completed' }, { ...card, due: yesterday, dueComplete: true }),
    ).toBe(false);
  });

  it('aplica a condição de lista aos demais gatilhos', () => {
    const completed = rule({
      trigger: { type: 'completed', listId: 'list-2' },
      actions: [{ type: 'moveToTop' }],
    });
    expect(
      ruleMatches(completed, { kind: 'completed' }, { ...card, idList: 'list-2' }),
    ).toBe(true);
    expect(
      ruleMatches(completed, { kind: 'completed' }, { ...card, idList: 'list-1' }),
    ).toBe(false);
  });

  it('ignora regra desativada', () => {
    const disabled = rule({ enabled: false, trigger: { type: 'completed' } });
    expect(ruleMatches(disabled, { kind: 'completed' }, card)).toBe(false);
  });

  it('bloqueia mover para duas listas diferentes', () => {
    const conflicting = rule({
      actions: [
        { type: 'moveToList', listId: 'list-1' },
        { type: 'moveToList', listId: 'list-2' },
      ],
    });
    expect(ruleIssue(conflicting)).toMatch(/duas listas/);
    expect(ruleIsConfigured(conflicting)).toBe(false);
  });

  it('aceita mover e mover para o topo na mesma regra', () => {
    const combined = rule({
      actions: [
        { type: 'addLabel', labelId: 'label-1' },
        { type: 'moveToList', listId: 'list-2' },
        { type: 'moveToTop' },
      ],
    });
    expect(ruleIssue(combined)).toBeNull();
    expect(ruleIsConfigured(combined)).toBe(true);
  });

  it('exige o quadro da regra', () => {
    expect(ruleIssue(rule({ boardId: '' }))).toMatch(/quadro da regra/);
    expect(ruleMatches(rule({ boardId: '' }), { kind: 'completed' }, card)).toBe(false);
  });

  it('exige lista de destino ao mover', () => {
    expect(ruleIssue(rule({ actions: [{ type: 'moveToList' }] }))).toMatch(/lista de destino/);
  });

  it('exige etiqueta nas ações de etiqueta', () => {
    expect(ruleIssue(rule({ actions: [{ type: 'addLabel' }] }))).toMatch(/etiqueta da ação/);
    expect(ruleIssue(rule({ actions: [{ type: 'removeLabel' }] }))).toMatch(/etiqueta da ação/);
  });

  it('exige lista no gatilho de entrada em lista', () => {
    expect(ruleIssue(rule({ trigger: { type: 'enterList' } }))).toMatch(/dispara a regra/);
  });

  it('exige pelo menos uma ação', () => {
    expect(ruleIssue(rule({ actions: [] }))).toMatch(/pelo menos uma ação/);
  });

  it('valida ações de descrição e nome', () => {
    expect(ruleIssue(rule({ actions: [{ type: 'setDescription' }] }))).toMatch(/texto.*descrição/);
    expect(ruleIssue(rule({ actions: [{ type: 'setCardName' }] }))).toMatch(/texto.*nome/);
    expect(
      ruleIssue(rule({ actions: [{ type: 'setDescription', text: 'Oi' }] })),
    ).toBeNull();
    expect(
      ruleIssue(
        rule({
          actions: [
            { type: 'setDescription', text: 'A' },
            { type: 'setDescription', text: 'B' },
          ],
        }),
      ),
    ).toMatch(/apenas uma alteração de descrição/);
  });

  it('rejeita topo e fim na mesma regra', () => {
    expect(
      ruleIssue(rule({ actions: [{ type: 'moveToTop' }, { type: 'moveToBottom' }] })),
    ).toMatch(/topo ou fim/);
  });

  it('rejeita etiqueta repetida em Com e Sem e add/remove na mesma regra', () => {
    expect(
      ruleIssue(
        rule({
          trigger: {
            type: 'completed',
            labelIds: ['label-1'],
            excludeLabelIds: ['label-1'],
          },
        }),
      ),
    ).toMatch(/Com.*Sem/);
    expect(
      ruleIssue(
        rule({
          actions: [
            { type: 'addLabel', labelId: 'label-1' },
            { type: 'removeLabel', labelId: 'label-1' },
          ],
        }),
      ),
    ).toMatch(/adicionar e remover/);
  });

  it('avisa sobre regras que podem disputar o mesmo cartão', () => {
    const first = rule({
      id: 'rule-1',
      name: 'Mover para A',
      trigger: { type: 'completed' },
      actions: [{ type: 'moveToList', listId: 'list-a' }],
    });
    const second = rule({
      id: 'rule-2',
      name: 'Mover para B',
      trigger: { type: 'completed' },
      actions: [{ type: 'moveToList', listId: 'list-b' }],
    });
    const conflicts = ruleConflicts([first, second]);
    expect(conflicts['rule-1']?.join(' ')).toMatch(/outra lista/);
    expect(conflicts['rule-2']?.join(' ')).toMatch(/outra lista/);
  });

  it('não avisa quando as regras miram etiquetas diferentes sem etiqueta em comum', () => {
    const first = rule({
      id: 'rule-gestante',
      name: 'Adicional de grávidas e lactantes quando atualizado > reabre',
      trigger: {
        type: 'seiUpdated',
        listId: 'list-done',
        labelIds: ['label-adicional', 'label-gestante'],
        labelMode: 'all',
      },
      actions: [
        { type: 'reopenCard' },
        { type: 'moveToList', listId: 'list-demandas' },
      ],
    });
    const second = rule({
      id: 'rule-judicial',
      name: 'Judicial (Concluído e atualizado no SEI) > volta para Judicial',
      trigger: {
        type: 'seiUpdated',
        listId: 'list-done',
        labelIds: ['label-judicial'],
        labelMode: 'any',
      },
      actions: [
        { type: 'reopenCard' },
        { type: 'moveToList', listId: 'list-judicial' },
        { type: 'moveToTop' },
        { type: 'clearDates' },
        { type: 'addComment', text: 'Atualizado em {data}.' },
      ],
    });
    expect(ruleConflicts([first, second])).toEqual({});
  });

  it('continua avisando quando as regras podem atingir os mesmos cartões', () => {
    const base = {
      id: 'rule-a',
      name: 'A',
      trigger: { type: 'seiUpdated' as const, listId: 'list-done' },
      actions: [{ type: 'moveToList' as const, listId: 'list-a' }],
    };
    const other = rule({
      id: 'rule-b',
      name: 'B',
      trigger: { type: 'seiUpdated', listId: 'list-done' },
      actions: [{ type: 'moveToList', listId: 'list-b' }],
    });

    // Mesma etiqueta exigida nas duas.
    const sameLabel = ruleConflicts([
      rule({ ...base, trigger: { ...base.trigger, labelIds: ['label-x'] } }),
      rule({ ...other, trigger: { ...other.trigger, labelIds: ['label-x'] } }),
    ]);
    expect(sameLabel['rule-a']?.join(' ')).toMatch(/outra lista/);

    // Só uma regra tem filtro de etiqueta.
    const oneWithoutLabel = ruleConflicts([
      rule({ ...base, trigger: { ...base.trigger, labelIds: ['label-x'] } }),
      other,
    ]);
    expect(oneWithoutLabel['rule-a']?.join(' ')).toMatch(/outra lista/);

    // Etiqueta exigida por uma regra é proibida pela outra.
    const excluded = ruleConflicts([
      rule({ ...base, trigger: { ...base.trigger, labelIds: ['label-x'] } }),
      rule({ ...other, trigger: { ...other.trigger, excludeLabelIds: ['label-x'] } }),
    ]);
    expect(excluded).toEqual({});

    // Condições de prazo diferentes (atrasado x concluído) não competem.
    const differentDue = ruleConflicts([
      rule({ ...base, trigger: { ...base.trigger, dueState: 'overdue' } }),
      rule({ ...other, trigger: { ...other.trigger, dueState: 'complete' } }),
    ]);
    expect(differentDue).toEqual({});

    // Mesmo prazo: podem competir.
    const sameDue = ruleConflicts([
      rule({ ...base, trigger: { ...base.trigger, dueState: 'overdue' } }),
      rule({ ...other, trigger: { ...other.trigger, dueState: 'overdue' } }),
    ]);
    expect(sameDue['rule-a']?.join(' ')).toMatch(/outra lista/);
  });

  describe('aplicar agora', () => {
    const completedRule = rule({
      trigger: { type: 'completed' },
      actions: [{ type: 'moveToList', listId: 'list-done' }],
    });

    it('só atinge cartões já concluídos', () => {
      expect(ruleAppliesNow(completedRule, { ...card, dueComplete: true })).toBe(true);
      expect(ruleAppliesNow(completedRule, { ...card, dueComplete: false })).toBe(false);
    });

    it('só atinge cartões do quadro da regra e vinculados ao SEI', () => {
      expect(ruleAppliesNow(completedRule, { ...card, idBoard: 'board-2', dueComplete: true })).toBe(false);
      expect(ruleAppliesNow(completedRule, { ...unlinked, dueComplete: true })).toBe(false);
    });

    it('entrou na lista só atinge cartões que estão naquela lista', () => {
      const enter = rule({
        trigger: { type: 'enterList', listId: 'list-2' },
        actions: [{ type: 'addLabel', labelId: 'label-1' }],
      });
      expect(ruleAppliesNow(enter, { ...card, dueComplete: false })).toBe(false);
      expect(ruleAppliesNow(enter, { ...card, idList: 'list-2', dueComplete: false })).toBe(true);
    });

    it('processo SEI atualizado só atinge cartões com novidade', () => {
      const sei = rule({
        trigger: { type: 'seiUpdated', listId: 'list-1' },
        actions: [{ type: 'moveToTop' }],
      });
      expect(ruleAppliesNow(sei, { ...card, dueComplete: false })).toBe(false);
      expect(ruleAppliesNow(sei, { ...card, dueComplete: false }, { seiUnread: true })).toBe(true);
      expect(
        ruleAppliesNow(sei, { ...card, idList: 'list-2', dueComplete: false }, { seiUnread: true }),
      ).toBe(false);
    });
  });

  it('ignora cartões que já estão com a regra aplicada', () => {
    const combined = rule({
      actions: [
        { type: 'moveToList', listId: 'list-2' },
        { type: 'addLabel', labelId: 'label-1' },
      ],
    });

    expect(ruleWouldChange(combined, { idList: 'list-1', labels: [] })).toBe(true);
    expect(ruleWouldChange(combined, { idList: 'list-2', labels: [{ id: 'label-1' }] })).toBe(false);
    expect(ruleWouldChange(combined, { idList: 'list-2', labels: [] })).toBe(true);
    expect(ruleWouldChange(combined, { idList: 'list-1', labels: [{ id: 'label-1' }] })).toBe(true);

    const removeRule = rule({ actions: [{ type: 'removeLabel', labelId: 'label-1' }] });
    expect(ruleWouldChange(removeRule, { idList: 'list-1', labels: [] })).toBe(false);
    expect(ruleWouldChange(removeRule, { idList: 'list-1', labels: [{ id: 'label-1' }] })).toBe(true);

    const top = rule({ actions: [{ type: 'moveToTop' }] });
    expect(ruleWouldChange(top, { idList: 'list-1', labels: [] })).toBe(true);
  });

  describe('criação do cartão', () => {
    it('dispara só no evento de criação', () => {
      const created = rule({ trigger: { type: 'created' }, actions: [{ type: 'moveToTop' }] });
      expect(ruleMatches(created, { kind: 'created', toListId: 'list-1' }, card)).toBe(true);
      expect(ruleMatches(created, { kind: 'moved', toListId: 'list-1' }, card)).toBe(false);
      expect(ruleMatches(created, { kind: 'completed' }, card)).toBe(false);
    });

    it('entrada em lista também considera a criação do cartão', () => {
      const enter = rule({
        trigger: { type: 'enterList', listId: 'list-1' },
        actions: [{ type: 'moveToTop' }],
      });
      expect(ruleMatches(enter, { kind: 'created', toListId: 'list-1' }, card)).toBe(true);
    });

    it('não entra no aplicar agora', () => {
      const created = rule({
        trigger: { type: 'created' },
        actions: [{ type: 'setDueDate', days: 7 }],
      });
      expect(ruleAppliesNow(created, { ...card, dueComplete: true })).toBe(false);
    });
  });

  describe('datas e comentários', () => {
    it('calcula a data ao meio-dia local e reconhece o mesmo dia', () => {
      const base = new Date(2026, 10, 3, 9, 30, 0);
      const today = ruleDate(0, base);
      expect(new Date(today).getHours()).toBe(12);
      expect(ruleDateMatches(today, 0, base)).toBe(true);
      expect(ruleDateMatches(today, 1, base)).toBe(false);
      expect(ruleDateLabel(0)).toBe('hoje');
      expect(ruleDateLabel(1)).toBe('amanhã');
      expect(ruleDateLabel(-1)).toBe('ontem');
      expect(ruleDateLabel(7)).toBe('em 7 dias');
      expect(ruleDateLabel(-3)).toBe('há 3 dias');
    });

    it('exige dias dentro do limite', () => {
      const invalid = rule({
        actions: [{ type: 'setDueDate', days: MAX_DATE_OFFSET_DAYS + 1 }],
      });
      expect(ruleIssue(invalid)).toMatch(/número de dias/);
      expect(ruleIsConfigured(invalid)).toBe(false);
    });

    it('não aceita início posterior ao término', () => {
      const invalid = rule({
        actions: [
          { type: 'setStartDate', days: 10 },
          { type: 'setDueDate', days: 5 },
        ],
      });
      expect(ruleIssue(invalid)).toMatch(/posterior/);
    });

    it('não mistura limpar datas com definir datas', () => {
      const invalid = rule({
        actions: [{ type: 'clearDates' }, { type: 'setDueDate', days: 1 }],
      });
      expect(ruleIssue(invalid)).toMatch(/Limpar início e término/);
    });

    it('exige texto no comentário e limita a um por regra', () => {
      expect(ruleIssue(rule({ actions: [{ type: 'addComment' }] }))).toMatch(/texto do comentário/);
      expect(
        ruleIssue(
          rule({
            actions: [
              { type: 'addComment', text: 'Um' },
              { type: 'addComment', text: 'Dois' },
            ],
          }),
        ),
      ).toMatch(/apenas um comentário/);
    });

    it('não mistura concluir com reabrir', () => {
      expect(ruleIssue(rule({ actions: [{ type: 'markComplete' }, { type: 'reopenCard' }] }))).toMatch(
        /conclusão/,
      );
    });

    it('substitui os marcadores do comentário', () => {
      const text = renderRuleComment(
        'Processo {processo} do cartão {cartao} em {data} às {hora} ({lista}/{quadro}/{regra}).',
        {
          processNumber: '11111.111111/2024-11',
          cardName: 'Cartão teste',
          boardName: 'Quadro',
          listName: 'Lista',
          ruleName: 'Minha regra',
          now: new Date(2026, 10, 3, 14, 5, 0),
        },
      );
      expect(text).toBe(
        'Processo 11111.111111/2024-11 do cartão Cartão teste em 03/11/2026 às 14:05 (Lista/Quadro/Minha regra).',
      );
    });

    it('detecta mudança de datas e de conclusão', () => {
      const dates = rule({
        actions: [
          { type: 'setStartDate', days: 0 },
          { type: 'setDueDate', days: 7 },
        ],
      });
      expect(
        ruleWouldChange(dates, {
          idList: 'list-1',
          labels: [],
          start: ruleDate(0),
          due: ruleDate(7),
        }),
      ).toBe(false);
      expect(
        ruleWouldChange(dates, {
          idList: 'list-1',
          labels: [],
          start: ruleDate(0),
          due: ruleDate(3),
        }),
      ).toBe(true);

      const complete = rule({ actions: [{ type: 'markComplete' }] });
      expect(ruleWouldChange(complete, { idList: 'list-1', labels: [], dueComplete: true })).toBe(false);
      expect(ruleWouldChange(complete, { idList: 'list-1', labels: [], dueComplete: false })).toBe(true);

      const clear = rule({ actions: [{ type: 'clearDates' }] });
      expect(ruleWouldChange(clear, { idList: 'list-1', labels: [] })).toBe(false);
      expect(ruleWouldChange(clear, { idList: 'list-1', labels: [], due: ruleDate(1) })).toBe(true);

      const description = rule({
        actions: [{ type: 'setDescription', mode: 'append', text: 'Atualizado' }],
      });
      expect(
        ruleWouldChange(description, {
          idList: 'list-1',
          labels: [],
          description: 'Texto\n\nAtualizado',
        }),
      ).toBe(false);
      expect(
        ruleWouldChange(description, { idList: 'list-1', labels: [], description: 'Texto' }),
      ).toBe(true);

      const name = rule({
        actions: [{ type: 'setCardName', mode: 'prepend', text: '[URGENTE]' }],
      });
      expect(
        ruleWouldChange(name, { idList: 'list-1', labels: [], name: '[URGENTE] Cartão' }),
      ).toBe(false);
      expect(
        ruleWouldChange(name, { idList: 'list-1', labels: [], name: 'Cartão' }),
      ).toBe(true);

      const onlyIfEmpty = rule({
        actions: [{ type: 'setDueDate', days: 7, onlyIfEmpty: true }],
      });
      expect(
        ruleWouldChange(onlyIfEmpty, { idList: 'list-1', labels: [], due: ruleDate(3) }),
      ).toBe(false);
      expect(
        ruleWouldChange(onlyIfEmpty, { idList: 'list-1', labels: [], due: null }),
      ).toBe(true);

      const fromCurrent = rule({
        actions: [{ type: 'setDueDate', days: 1, fromCurrent: true }],
      });
      const currentDue = ruleDate(5);
      expect(
        ruleWouldChange(fromCurrent, { idList: 'list-1', labels: [], due: currentDue }),
      ).toBe(true);
      expect(ruleWouldChange(fromCurrent, { idList: 'list-1', labels: [], due: null })).toBe(true);
    });

    it('conta todas as alterações registradas na execução', () => {
      const run: RuleRun = {
        id: 'run-1',
        at: 0,
        ruleId: 'rule-1',
        ruleName: 'Regra',
        moves: [{ cardId: 'card-1', cardName: 'A', fromListId: 'list-1', toListId: 'list-2' }],
        labels: [{ cardId: 'card-1', cardName: 'A', labelId: 'label-1', added: true }],
        dates: [
          {
            cardId: 'card-1',
            cardName: 'A',
            previousStart: null,
            previousDue: null,
            start: ruleDate(0),
            due: ruleDate(7),
          },
        ],
        comments: [{ cardId: 'card-1', cardName: 'A', text: 'Oi', actionId: 'action-1' }],
        completes: [{ cardId: 'card-1', cardName: 'A', previous: false, value: true }],
        descriptions: [],
        names: [],
      };
      expect(ruleRunChangeCount(run)).toBe(5);
    });
  });

  describe('automações v2', () => {
    it('calcula dias úteis pulando finais de semana e valida horário HH:MM', () => {
      // Sexta-feira, 2026-01-02
      const friday = new Date(2026, 0, 2, 10, 0, 0, 0);
      const plus1 = addBusinessDays(friday, 1);
      expect(plus1.getFullYear()).toBe(2026);
      expect(plus1.getMonth()).toBe(0);
      expect(plus1.getDate()).toBe(5); // Segunda-feira

      const zero = addBusinessDays(friday, 0);
      expect(zero.getDate()).toBe(2);

      // Segunda-feira - 1 dia útil = Sexta-feira
      const monday = new Date(2026, 0, 5, 10, 0, 0, 0);
      expect(addBusinessDays(monday, -1).getDate()).toBe(2);

      expect(isValidRuleTime('09:30')).toBe(true);
      expect(isValidRuleTime('18:00')).toBe(true);
      expect(isValidRuleTime(undefined)).toBe(true);
      expect(isValidRuleTime('25:00')).toBe(false);
      expect(isValidRuleTime('9:30')).toBe(false);
      expect(isValidRuleTime('')).toBe(true);
    });

    it('suporta ruleDate, ruleDateMatches e ruleDateLabel com dias úteis e horário', () => {
      const friday = new Date(2026, 0, 2, 9, 0, 0, 0);
      const due = ruleDate(1, friday, { businessDays: true, time: '17:30' });
      const parsed = new Date(due);
      expect(parsed.getDate()).toBe(5);
      expect(parsed.getHours()).toBe(17);
      expect(parsed.getMinutes()).toBe(30);

      expect(ruleDateMatches(due, 1, friday, { businessDays: true, time: '17:30' })).toBe(true);
      expect(ruleDateMatches(due, 1, friday, { businessDays: true, time: '18:00' })).toBe(false);
      expect(ruleDateLabel(1, { businessDays: true, time: '17:30' })).toBe('em 1 dia útil às 17:30');
      expect(ruleDateLabel(5, { businessDays: true })).toBe('em 5 dias úteis');
    });

    it('substitui os novos marcadores de texto em comentários e ações', () => {
      const rendered = renderRuleComment(
        '{titulo} | {tipo} | {especificacao} | {marcador} | {atribuido} | {prazo} | {etiquetas}',
        {
          cardName: 'Cartão SEI',
          processType: 'Licitação',
          specification: 'Compra de TI',
          markers: ['Prioritário', 'Contrato'],
          assignee: 'maria.silva',
          due: new Date(2026, 4, 20, 12, 0, 0).toISOString(),
          labelNames: ['Urgente', 'TI'],
        },
      );
      expect(rendered).toBe(
        'Cartão SEI | Licitação | Compra de TI | Prioritário, Contrato | maria.silva | 20/05/2026 | Urgente, TI',
      );
    });

    it('dispara e avalia novos gatilhos v2', () => {
      const reopened = rule({ trigger: { type: 'reopened' }, actions: [{ type: 'moveToTop' }] });
      expect(ruleMatches(reopened, { kind: 'reopened' }, card)).toBe(true);
      expect(ruleMatches(reopened, { kind: 'completed' }, card)).toBe(false);
      expect(ruleAppliesNow(reopened, { ...card, dueComplete: false })).toBe(true);
      expect(ruleAppliesNow(reopened, { ...card, dueComplete: true })).toBe(false);

      const labelAdded = rule({
        trigger: { type: 'labelAdded', triggerLabelId: 'lbl-urg' },
        actions: [{ type: 'moveToTop' }],
      });
      expect(ruleMatches(labelAdded, { kind: 'labelAdded', labelId: 'lbl-urg' }, card)).toBe(true);
      expect(ruleMatches(labelAdded, { kind: 'labelAdded', labelId: 'lbl-out' }, card)).toBe(false);
      expect(
        ruleAppliesNow(labelAdded, { ...card, dueComplete: false, labels: [{ id: 'lbl-urg' }] }),
      ).toBe(true);

      const labelAddedAny = rule({
        trigger: { type: 'labelAdded' },
        actions: [{ type: 'moveToTop' }],
      });
      expect(ruleMatches(labelAddedAny, { kind: 'labelAdded', labelId: 'lbl-qualquer' }, card)).toBe(
        true,
      );

      const labelRemoved = rule({
        trigger: { type: 'labelRemoved', triggerLabelId: 'lbl-urg' },
        actions: [{ type: 'moveToTop' }],
      });
      expect(ruleMatches(labelRemoved, { kind: 'labelRemoved', labelId: 'lbl-urg' }, card)).toBe(
        true,
      );
      expect(
        ruleAppliesNow(labelRemoved, { ...card, dueComplete: false, labels: [{ id: 'lbl-out' }] }),
      ).toBe(true);

      const checklistDone = rule({
        trigger: { type: 'checklistCompleted' },
        actions: [{ type: 'markComplete' }],
      });
      expect(ruleMatches(checklistDone, { kind: 'checklistCompleted' }, card)).toBe(true);
      expect(
        ruleAppliesNow(checklistDone, {
          ...card,
          dueComplete: false,
          checklistItems: 3,
          checklistChecked: 3,
        }),
      ).toBe(true);
      expect(
        ruleAppliesNow(checklistDone, {
          ...card,
          dueComplete: false,
          checklistItems: 3,
          checklistChecked: 2,
        }),
      ).toBe(false);

      const now = new Date(2026, 0, 10, 12, 0, 0);
      const dueInTwoDays = new Date(2026, 0, 12, 12, 0, 0).toISOString();
      const dueInFiveDays = new Date(2026, 0, 15, 12, 0, 0).toISOString();
      const overdueDate = new Date(2026, 0, 8, 12, 0, 0).toISOString();

      const dueSoon = rule({
        trigger: { type: 'dueSoon', dueWithinDays: 2 },
        actions: [{ type: 'moveToTop' }],
      });
      expect(
        ruleMatches(dueSoon, { kind: 'dueSoon' }, { ...card, due: dueInTwoDays }, { now }),
      ).toBe(true);
      expect(
        ruleMatches(dueSoon, { kind: 'dueSoon' }, { ...card, due: dueInFiveDays }, { now }),
      ).toBe(false);
      expect(
        ruleAppliesNow(dueSoon, { ...card, dueComplete: false, due: dueInTwoDays }, { now }),
      ).toBe(true);

      const overdue = rule({
        trigger: { type: 'overdue' },
        actions: [{ type: 'moveToTop' }],
      });
      expect(
        ruleMatches(overdue, { kind: 'overdue' }, { ...card, due: overdueDate }, { now }),
      ).toBe(true);
      expect(
        ruleAppliesNow(overdue, { ...card, dueComplete: false, due: dueInTwoDays }, { now }),
      ).toBe(false);
    });

    it('avalia múltiplas listas, matchMode E/OU, texto, metadados SEI, checklist, anexos e membros', () => {
      const multiList = rule({
        trigger: { type: 'enterList', listIds: ['list-a', 'list-b'] },
        actions: [{ type: 'moveToTop' }],
      });
      expect(
        ruleMatches(multiList, { kind: 'moved', toListId: 'list-b' }, { ...card, idList: 'list-b' }),
      ).toBe(true);
      expect(
        ruleMatches(multiList, { kind: 'moved', toListId: 'list-c' }, { ...card, idList: 'list-c' }),
      ).toBe(false);

      const richCard = {
        ...card,
        name: 'Contrato TI 2026',
        description: 'Renovação anual do servidor',
        labels: [{ id: 'l1' }],
        idMembers: ['m1'],
        checklistItems: 2,
        checklistChecked: 2,
        attachmentCount: 1,
      };
      const seiContext = {
        processRecords: [
          {
            processType: 'Licitação',
            specification: 'Compra de notebooks',
            markers: ['Prioritário'],
            assignee: 'ana.souza',
          },
        ],
      };

      const allMode = rule({
        trigger: {
          type: 'seiUpdated',
          matchMode: 'all',
          textMatch: { target: 'both', mode: 'contains', value: 'renovação' },
          seiProcessType: 'licitação',
          seiSpecification: 'notebook',
          seiMarker: 'priorit',
          seiAssignee: 'ana.souza',
          checklistState: 'complete',
          attachmentState: 'has',
          memberState: 'specific',
          memberIds: ['m1'],
        },
        actions: [{ type: 'moveToTop' }],
      });
      const evalAll = evaluateRuleConditions(allMode, richCard, seiContext);
      expect(evalAll.passed).toBe(true);
      expect(evalAll.checks.length).toBeGreaterThanOrEqual(7);

      const notContains = rule({
        trigger: {
          type: 'seiUpdated',
          textMatch: { target: 'name', mode: 'notContains', value: 'Urgente' },
        },
        actions: [{ type: 'moveToTop' }],
      });
      expect(evaluateRuleConditions(notContains, richCard).passed).toBe(true);

      const startsWithMatch = rule({
        trigger: {
          type: 'seiUpdated',
          textMatch: { target: 'name', mode: 'startsWith', value: 'contrato ti' },
        },
        actions: [{ type: 'moveToTop' }],
      });
      expect(evaluateRuleConditions(startsWithMatch, richCard).passed).toBe(true);

      const anyMode = rule({
        trigger: {
          type: 'seiUpdated',
          matchMode: 'any',
          checklistState: 'none', // falha
          attachmentState: 'has', // passa
        },
        actions: [{ type: 'moveToTop' }],
      });
      expect(evaluateRuleConditions(anyMode, richCard).passed).toBe(true);

      const allFail = rule({
        ...anyMode,
        trigger: { ...anyMode.trigger, matchMode: 'all' },
      });
      expect(evaluateRuleConditions(allFail, richCard).passed).toBe(false);
    });

    it('valida ruleIssue e ruleConflicts para as novas ações v2', () => {
      expect(
        ruleIssue(
          rule({ actions: [{ type: 'moveToBoard', targetBoardId: 'b2', targetListId: '' }] }),
        ),
      ).toMatch(/quadro e a lista/);
      expect(
        ruleIssue(rule({ actions: [{ type: 'createFollowUpCard' }] })),
      ).toMatch(/lista de destino/);
      expect(
        ruleIssue(rule({ actions: [{ type: 'addMember' }] })),
      ).toMatch(/responsável/);
      expect(
        ruleIssue(
          rule({
            actions: [
              { type: 'addMember', memberId: 'm1' },
              { type: 'removeMember', memberId: 'm1' },
            ],
          }),
        ),
      ).toMatch(/mesmo responsável/);
      expect(
        ruleIssue(rule({ actions: [{ type: 'archiveCard' }, { type: 'archiveCard' }] })),
      ).toMatch(/arquivar/);
      expect(
        ruleIssue(rule({ actions: [{ type: 'stopChain' }, { type: 'stopChain' }] })),
      ).toMatch(/encerrar cadeia/);
      expect(
        ruleIssue(rule({ actions: [{ type: 'setDueDate', days: 1, time: '99:99' }] })),
      ).toMatch(/HH:MM/);

      const conflicts = ruleConflicts([
        rule({
          id: 'r-board',
          name: 'Mover quadro',
          trigger: { type: 'completed' },
          actions: [{ type: 'moveToBoard', targetBoardId: 'b2', targetListId: 'l9' }],
        }),
        rule({
          id: 'r-list',
          name: 'Mover lista',
          trigger: { type: 'completed' },
          actions: [{ type: 'moveToList', listId: 'l2' }],
        }),
        rule({
          id: 'r-archive',
          name: 'Arquivar',
          trigger: { type: 'completed' },
          actions: [{ type: 'archiveCard' }],
        }),
      ]);
      expect(conflicts['r-board']?.join(' ')).toMatch(/outra lista ou quadro/);
      expect(conflicts['r-archive']?.join(' ')).toMatch(/Arquiva/);
    });

    it('gera resumo descritivo das ações para um cartão e instancia receitas', () => {
      const sample = rule({
        actions: [
          { type: 'moveToBoard', targetBoardId: 'b2', targetListId: 'l2' },
          { type: 'addMember', memberId: 'm1', memberName: 'Ana' },
          { type: 'setDueDate', days: 2, businessDays: true, time: '16:00' },
          { type: 'createFollowUpCard', targetListId: 'l3', cloneCard: true },
          { type: 'stopChain' },
        ],
      });
      const changes = describeRuleActionsForCard(
        sample,
        { idBoard: 'board-1', idList: 'list-1', labels: [], idMembers: [] },
        {
          boardNames: { b2: 'Arquivo' },
          listNames: { l2: 'Entrada', l3: 'Acompanhamento' },
          now: new Date(2026, 0, 2, 10, 0, 0),
        },
      );
      expect(changes).toContain('Mover para "Arquivo" » "Entrada"');
      expect(changes).toContain('Adicionar responsável "Ana"');
      expect(changes).toContain('Definir término (em 2 dias úteis às 16:00)');
      expect(changes).toContain('Clonar cartão em "Acompanhamento"');
      expect(changes).toContain('Encerrar cadeia de regras');

      expect(RULE_RECIPES.length).toBeGreaterThanOrEqual(16);
      expect(RULE_RECIPES.some((item) => item.id === 'completed-to-done')).toBe(true);
      expect(RULE_RECIPES.some((item) => item.id === 'reopen-return-origin')).toBe(true);
      expect(RULE_RECIPES.some((item) => item.id === 'checklist-item-advance')).toBe(true);
      expect(RULE_RECIPES.some((item) => item.id === 'attachment-review')).toBe(true);
      for (const recipe of RULE_RECIPES) {
        const instance = instantiateRecipe(
          recipe.id,
          'board-1',
          [{ id: 'list-1', name: 'Análise' }],
          [{ id: 'lbl-1', name: 'Urgente', color: 'red' }],
        );
        expect(instance).not.toBeNull();
        expect(instance?.boardId).toBe('board-1');
        expect(instance?.enabled).toBe(false);
        expect(ruleIssue(instance!)).toBeNull();
      }
      expect(instantiateRecipe('nao-existe', 'board-1', [], [])).toBeNull();
    });

    it('avalia leaveList, dueDateChanged, staleDays, seiAssigned, seiMarkerAdded e moveToPreviousList', () => {
      const leaveRule = rule({
        trigger: { type: 'leaveList', listId: 'list-1' },
        actions: [{ type: 'moveToPreviousList' }],
      });
      expect(ruleIssue(leaveRule)).toBeNull();
      expect(ruleIssue(rule({ trigger: { type: 'leaveList' }, actions: [{ type: 'moveToTop' }] }))).not.toBeNull();
      expect(ruleMatches(leaveRule, { kind: 'moved', fromListId: 'list-1', toListId: 'list-2' }, card)).toBe(true);
      expect(ruleMatches(leaveRule, { kind: 'moved', fromListId: 'list-2', toListId: 'list-1' }, card)).toBe(false);

      const dueChangedRule = rule({
        trigger: { type: 'dueDateChanged' },
        actions: [{ type: 'addComment', text: 'Prazo atualizado' }],
      });
      expect(ruleMatches(dueChangedRule, { kind: 'dueDateChanged' }, card)).toBe(true);

      const now = new Date('2026-12-29T12:00:00.000Z');
      const staleCard = {
        ...card,
        lastActivity: new Date(now.getTime() - 8 * 86_400_000).toISOString(),
        dueComplete: false,
      };
      const freshCard = {
        ...card,
        lastActivity: new Date(now.getTime() - 2 * 86_400_000).toISOString(),
        dueComplete: false,
      };
      expect(isCardStale(staleCard, 7, now)).toBe(true);
      expect(isCardStale(freshCard, 7, now)).toBe(false);
      expect(isCardStale({ ...staleCard, dueComplete: true }, 7, now)).toBe(false);

      const staleRule = rule({
        trigger: { type: 'staleDays', staleDays: 7 },
        actions: [{ type: 'addComment', text: 'Parado' }],
      });
      expect(ruleIssue(staleRule)).toBeNull();
      expect(ruleIssue(rule({ trigger: { type: 'staleDays', staleDays: 0 }, actions: [{ type: 'moveToTop' }] }))).not.toBeNull();
      expect(ruleMatches(staleRule, { kind: 'staleDays' }, staleCard, { now })).toBe(true);

      const assignedRule = rule({
        trigger: { type: 'seiAssigned' },
        actions: [{ type: 'addComment', text: 'Atribuído' }],
      });
      expect(ruleMatches(assignedRule, { kind: 'seiAssigned' }, card)).toBe(true);

      const markerRule = rule({
        trigger: { type: 'seiMarkerAdded' },
        actions: [{ type: 'addComment', text: 'Marcador' }],
      });
      expect(ruleMatches(markerRule, { kind: 'seiMarkerAdded' }, card)).toBe(true);
    });

    it('avalia attachmentAdded, checklistItemCompleted, memberAdded, memberRemoved, processLinked e processUnlinked', () => {
      const attachmentRule = rule({
        trigger: { type: 'attachmentAdded' },
        actions: [{ type: 'moveToTop' }],
      });
      expect(ruleMatches(attachmentRule, { kind: 'attachmentAdded' }, card)).toBe(true);
      expect(ruleAppliesNow(attachmentRule, { ...card, dueComplete: false, attachmentCount: 1 })).toBe(true);
      expect(ruleAppliesNow(attachmentRule, { ...card, dueComplete: false, attachmentCount: 0 })).toBe(false);

      const anyCheckItemRule = rule({
        trigger: { type: 'checklistItemCompleted' },
        actions: [{ type: 'moveToTop' }],
      });
      expect(
        ruleMatches(anyCheckItemRule, { kind: 'checklistItemCompleted', checkItemName: 'Qualquer' }, card),
      ).toBe(true);
      expect(ruleAppliesNow(anyCheckItemRule, { ...card, dueComplete: false })).toBe(false);

      const filteredCheckItemRule = rule({
        trigger: { type: 'checklistItemCompleted', checkItemText: 'Parecer, Aprovação' },
        actions: [{ type: 'moveToTop' }],
      });
      expect(
        ruleMatches(
          filteredCheckItemRule,
          { kind: 'checklistItemCompleted', checkItemName: 'Aprovacao final' },
          card,
        ),
      ).toBe(true);
      expect(
        ruleMatches(
          filteredCheckItemRule,
          { kind: 'checklistItemCompleted', checkItemName: 'Minuta inicial' },
          card,
        ),
      ).toBe(false);

      const memberAddedSpecific = rule({
        trigger: { type: 'memberAdded', triggerMemberId: 'm-1' },
        actions: [{ type: 'moveToTop' }],
      });
      expect(ruleMatches(memberAddedSpecific, { kind: 'memberAdded', memberId: 'm-1' }, card)).toBe(true);
      expect(ruleMatches(memberAddedSpecific, { kind: 'memberAdded', memberId: 'm-2' }, card)).toBe(false);
      expect(
        ruleAppliesNow(memberAddedSpecific, { ...card, dueComplete: false, idMembers: ['m-1'] }),
      ).toBe(true);
      expect(
        ruleAppliesNow(memberAddedSpecific, { ...card, dueComplete: false, idMembers: ['m-2'] }),
      ).toBe(false);

      const memberAddedAny = rule({
        trigger: { type: 'memberAdded' },
        actions: [{ type: 'moveToTop' }],
      });
      expect(ruleMatches(memberAddedAny, { kind: 'memberAdded', memberId: 'm-9' }, card)).toBe(true);
      expect(ruleAppliesNow(memberAddedAny, { ...card, dueComplete: false, idMembers: ['m-9'] })).toBe(true);
      expect(ruleAppliesNow(memberAddedAny, { ...card, dueComplete: false, idMembers: [] })).toBe(false);

      const memberRemovedSpecific = rule({
        trigger: { type: 'memberRemoved', triggerMemberId: 'm-1' },
        actions: [{ type: 'moveToTop' }],
      });
      expect(ruleMatches(memberRemovedSpecific, { kind: 'memberRemoved', memberId: 'm-1' }, card)).toBe(true);
      expect(ruleMatches(memberRemovedSpecific, { kind: 'memberRemoved', memberId: 'm-2' }, card)).toBe(false);
      expect(
        ruleAppliesNow(memberRemovedSpecific, { ...card, dueComplete: false, idMembers: ['m-2'] }),
      ).toBe(true);
      expect(
        ruleAppliesNow(memberRemovedSpecific, { ...card, dueComplete: false, idMembers: ['m-1'] }),
      ).toBe(false);

      const memberRemovedAny = rule({
        trigger: { type: 'memberRemoved' },
        actions: [{ type: 'moveToTop' }],
      });
      expect(ruleMatches(memberRemovedAny, { kind: 'memberRemoved', memberId: 'm-9' }, card)).toBe(true);
      expect(ruleAppliesNow(memberRemovedAny, { ...card, dueComplete: false, idMembers: [] })).toBe(true);

      const linkedRule = rule({
        trigger: { type: 'processLinked' },
        actions: [{ type: 'moveToTop' }],
      });
      expect(ruleMatches(linkedRule, { kind: 'processLinked' }, card)).toBe(true);
      expect(ruleAppliesNow(linkedRule, { ...card, dueComplete: false })).toBe(true);
      expect(ruleAppliesNow(linkedRule, { ...card, dueComplete: false, links: [] })).toBe(false);

      const unlinkedRule = rule({
        requiresSeiLink: true,
        trigger: { type: 'processUnlinked' },
        actions: [{ type: 'addComment', text: 'Desvinculado' }],
      });
      expect(ruleMatches(unlinkedRule, { kind: 'processUnlinked' }, { ...card, links: [] })).toBe(true);
      expect(ruleAppliesNow(unlinkedRule, { ...card, dueComplete: false, links: [] })).toBe(false);
    });
  });
});
