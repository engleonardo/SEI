import { describe, expect, it, vi } from 'vitest';
import { createRule } from '../domain/rules';
import type { BackupCatalog } from '../storage/backup';
import { mapRulesToTarget, type TargetBoardInfo } from './import-rules';

const catalog: BackupCatalog = {
  boards: [
    {
      id: 'board-src',
      name: 'Contratos',
      lists: [
        { id: 'list-src-todo', name: 'A fazer' },
        { id: 'list-src-done', name: 'Concluídos' },
      ],
      labels: [
        { id: 'label-src-urgent', name: 'Urgente', color: 'red' },
        { id: 'label-src-judicial', name: 'Judicial', color: 'purple' },
      ],
    },
  ],
};

function target(): TargetBoardInfo {
  return {
    id: 'board-dst',
    name: 'contratos',
    lists: [{ id: 'list-dst-todo', name: 'A fazer' }],
    labels: [{ id: 'label-dst-urgent', name: 'Urgente', color: 'red' }],
  };
}

function ops() {
  let seq = 0;
  return {
    createBoard: vi.fn(async (name: string) => ({ id: `board-new-${++seq}`, name })),
    createList: vi.fn(async (_boardId: string, name: string) => ({
      id: `list-new-${++seq}`,
      name,
    })),
    createLabel: vi.fn(async (_boardId: string, name: string, color: string) => ({
      id: `label-new-${++seq}`,
      name,
      color,
    })),
  };
}

function rule(overrides: Parameters<typeof createRule>[0]) {
  return createRule({ enabled: true, boardId: 'board-src', ...overrides });
}

describe('importação de regras entre quadros', () => {
  it('remapeia listas e etiquetas existentes pelo nome', async () => {
    const ruleA = rule({
      name: 'Ao entrar em A fazer',
      trigger: { type: 'enterList', listId: 'list-src-todo', labelIds: ['label-src-urgent'] },
      actions: [
        { type: 'moveToList', listId: 'list-src-todo' },
        { type: 'addLabel', labelId: 'label-src-urgent', labelName: 'Urgente' },
      ],
    });
    const result = await mapRulesToTarget([ruleA], catalog, [target()], 'existing', ops());

    expect(result.skipped).toBe(0);
    expect(result.rules).toHaveLength(1);
    expect(result.rules[0]?.boardId).toBe('board-dst');
    expect(result.rules[0]?.trigger.listId).toBe('list-dst-todo');
    expect(result.rules[0]?.trigger.labelIds).toEqual(['label-dst-urgent']);
    expect(result.rules[0]?.actions[0]).toMatchObject({ type: 'moveToList', listId: 'list-dst-todo' });
    expect(result.rules[0]?.actions[1]).toMatchObject({ labelId: 'label-dst-urgent' });
    expect(result.boardsCreated).toBe(0);
    expect(result.listsCreated).toBe(0);
    expect(result.labelsCreated).toBe(0);
  });

  it('ignora regras que dependem de lista ou etiqueta ausente no modo existente', async () => {
    const missingLabel = rule({
      trigger: { type: 'seiUpdated', listId: 'list-src-todo', labelIds: ['label-src-judicial'] },
      actions: [{ type: 'moveToList', listId: 'list-src-todo' }],
    });
    const missingList = rule({
      trigger: { type: 'enterList', listId: 'list-src-done' },
      actions: [{ type: 'moveToTop' }],
    });
    const result = await mapRulesToTarget(
      [missingLabel, missingList],
      catalog,
      [target()],
      'existing',
      ops(),
    );
    expect(result.rules).toHaveLength(0);
    expect(result.skipped).toBe(2);
  });

  it('cria listas e etiquetas ausentes no modo criar', async () => {
    const fake = ops();
    const ruleA = rule({
      trigger: { type: 'enterList', listId: 'list-src-done', labelIds: ['label-src-judicial'] },
      actions: [{ type: 'moveToList', listId: 'list-src-done' }],
    });
    const result = await mapRulesToTarget([ruleA], catalog, [target()], 'create', fake);

    expect(result.skipped).toBe(0);
    expect(result.rules).toHaveLength(1);
    expect(result.listsCreated).toBe(1);
    expect(result.labelsCreated).toBe(1);
    expect(fake.createList).toHaveBeenCalledWith('board-dst', 'Concluídos');
    expect(fake.createLabel).toHaveBeenCalledWith('board-dst', 'Judicial', 'purple');
    expect(result.rules[0]?.trigger.listId).not.toBe('list-src-done');
    expect(result.rules[0]?.trigger.labelIds?.[0]).not.toBe('label-src-judicial');
  });

  it('cria o quadro inteiro quando ele não existe no destino', async () => {
    const fake = ops();
    const ruleA = rule({
      trigger: { type: 'enterList', listId: 'list-src-todo' },
      actions: [{ type: 'moveToTop' }],
    });
    const result = await mapRulesToTarget([ruleA], catalog, [], 'create', fake);

    expect(result.skipped).toBe(0);
    expect(result.boardsCreated).toBe(1);
    expect(result.listsCreated).toBe(2);
    expect(result.labelsCreated).toBe(2);
    expect(fake.createBoard).toHaveBeenCalledWith('Contratos');
    expect(result.rules[0]?.boardId).toMatch(/^board-new-/);
  });

  it('ignora regras de quadros ausentes no modo existente', async () => {
    const ruleA = rule({
      trigger: { type: 'completed' },
      actions: [{ type: 'moveToTop' }],
    });
    const result = await mapRulesToTarget([ruleA], catalog, [], 'existing', ops());
    expect(result.rules).toHaveLength(0);
    expect(result.skipped).toBe(1);
  });
});
