import { browser } from 'wxt/browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRule } from '../domain/rules';

beforeEach(async () => {
  await browser.storage.local.clear();
  vi.resetModules();
});

describe('storage de regras', () => {
  it('preserva os espaços do comentário ao salvar e recarregar', async () => {
    const { getRules, saveRules } = await import('./rules');
    const rule = createRule({
      actions: [{ type: 'addComment', text: 'Conclusão 1 em: {data} — processo {processo}' }],
    });

    await saveRules([rule]);
    const [stored] = await getRules();

    expect(stored?.actions[0]?.text).toBe('Conclusão 1 em: {data} — processo {processo}');
  });

  it('mantém o modelo de checklist e limpa um identificador em branco', async () => {
    const { getRules, saveRules } = await import('./rules');
    const rule = createRule({
      actions: [
        { type: 'applyChecklist', templateId: 'checklist_1' },
        { type: 'applyChecklist', templateId: '   ' },
      ],
    });

    await saveRules([rule]);
    const [stored] = await getRules();

    expect(stored?.actions).toHaveLength(2);
    expect(stored?.actions[0]?.templateId).toBe('checklist_1');
    expect(stored?.actions[1]?.templateId).toBeUndefined();
  });

  it('descarta um comentário só com espaços', async () => {
    const { getRules, saveRules } = await import('./rules');
    const rule = createRule({ actions: [{ type: 'addComment', text: '   ' }] });

    await saveRules([rule]);
    const [stored] = await getRules();

    expect(stored?.actions[0]?.text).toBeUndefined();
  });

  it('preserva exclusão de etiquetas, prazo, modo de texto e opções de data', async () => {
    const { getRules, saveRules } = await import('./rules');
    const rule = createRule({
      trigger: {
        type: 'seiUpdated',
        listId: 'list-1',
        labelIds: ['label-a'],
        excludeLabelIds: ['label-x'],
        dueState: 'overdue',
      },
      actions: [
        { type: 'setDescription', text: 'Atualizado em {data}', mode: 'append' },
        { type: 'setCardName', text: '[SEI]', mode: 'prepend' },
        { type: 'setDueDate', days: 3, fromCurrent: true, onlyIfEmpty: true },
        { type: 'moveToBottom' },
      ],
    });

    await saveRules([rule]);
    const [stored] = await getRules();

    expect(stored?.trigger.excludeLabelIds).toEqual(['label-x']);
    expect(stored?.trigger.dueState).toBe('overdue');
    expect(stored?.actions[0]).toMatchObject({ type: 'setDescription', mode: 'append' });
    expect(stored?.actions[1]).toMatchObject({ type: 'setCardName', mode: 'prepend' });
    expect(stored?.actions[2]).toMatchObject({
      type: 'setDueDate',
      days: 3,
      fromCurrent: true,
      onlyIfEmpty: true,
    });
    expect(stored?.actions[3]).toMatchObject({ type: 'moveToBottom' });
  });
});
