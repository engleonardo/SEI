import type { Rule, RuleAction } from '../domain/rules';
import type { BackupCatalog, BackupCatalogBoard, BackupCatalogLabel } from '../storage/backup';

export type ImportStrategy = 'create' | 'existing';

export interface TargetBoardInfo {
  id: string;
  name: string;
  lists: Array<{ id: string; name: string }>;
  labels: Array<{ id: string; name: string; color: string | null }>;
}

export interface CatalogOps {
  createBoard(name: string): Promise<{ id: string; name: string }>;
  createList(boardId: string, name: string): Promise<{ id: string; name: string }>;
  createLabel(
    boardId: string,
    name: string,
    color: string,
  ): Promise<{ id: string; name: string; color: string | null }>;
}

export interface MappedImport {
  rules: Rule[];
  skipped: number;
  boardsCreated: number;
  listsCreated: number;
  labelsCreated: number;
}

export function normalizeCatalogName(value: string | null | undefined): string {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
}

function findBoardByName(boards: TargetBoardInfo[], name: string): TargetBoardInfo | undefined {
  const key = normalizeCatalogName(name);
  return boards.find((board) => normalizeCatalogName(board.name) === key);
}

function findListByName(board: TargetBoardInfo, name: string) {
  const key = normalizeCatalogName(name);
  return board.lists.find((list) => normalizeCatalogName(list.name) === key);
}

function findLabel(board: TargetBoardInfo, source: BackupCatalogLabel) {
  if (source.name?.trim()) {
    const key = normalizeCatalogName(source.name);
    return board.labels.find((label) => label.name.trim() && normalizeCatalogName(label.name) === key);
  }
  return board.labels.find((label) => !label.name.trim() && (label.color || null) === (source.color || null));
}

/**
 * Remapeia as regras de um backup para os quadros, listas e etiquetas do
 * destino, associando pelo nome. Com `strategy: 'create'`, cria o que falta
 * (quadros, listas e etiquetas) no Trello. Com `'existing'`, regras que
 * dependem de algo ausente são ignoradas.
 */
export async function mapRulesToTarget(
  rules: Rule[],
  catalog: BackupCatalog,
  targetBoards: TargetBoardInfo[],
  strategy: ImportStrategy,
  ops: CatalogOps,
): Promise<MappedImport> {
  const sourceBoards = new Map<string, BackupCatalogBoard>();
  const sourceBoardsByName = new Map<string, BackupCatalogBoard>();
  for (const board of catalog.boards ?? []) {
    if (!board || typeof board.id !== 'string') continue;
    sourceBoards.set(board.id, board);
    if (board.name) sourceBoardsByName.set(normalizeCatalogName(board.name), board);
  }

  const result: MappedImport = {
    rules: [],
    skipped: 0,
    boardsCreated: 0,
    listsCreated: 0,
    labelsCreated: 0,
  };

  const createBoardListsAndLabels = async (
    sourceBoard: BackupCatalogBoard,
    target: TargetBoardInfo,
  ) => {
    for (const list of sourceBoard.lists ?? []) {
      if (!list?.name) continue;
      if (findListByName(target, list.name)) continue;
      try {
        const created = await ops.createList(target.id, list.name);
        target.lists.push({ id: created.id, name: created.name || list.name });
        result.listsCreated += 1;
      } catch {
        // segue: a lista ausente será ignorada nas regras que dependem dela
      }
    }
    for (const label of sourceBoard.labels ?? []) {
      if (!label) continue;
      if (findLabel(target, label)) continue;
      try {
        const created = await ops.createLabel(
          target.id,
          label.name || '',
          label.color || 'null',
        );
        target.labels.push({
          id: created.id,
          name: created.name ?? label.name ?? '',
          color: created.color ?? label.color ?? null,
        });
        result.labelsCreated += 1;
      } catch {
        // segue
      }
    }
  };

  for (const rule of rules) {
    if (!rule || typeof rule !== 'object' || !rule.boardId) {
      result.skipped += 1;
      continue;
    }
    const directTarget = targetBoards.find((board) => board.id === rule.boardId);
    const sourceBoard =
      sourceBoards.get(rule.boardId) ??
      (directTarget ? sourceBoardsByName.get(normalizeCatalogName(directTarget.name)) : undefined);

    let target: TargetBoardInfo | undefined;
    if (sourceBoard) {
      target = findBoardByName(targetBoards, sourceBoard.name);
      if (!target) {
        if (strategy !== 'create') {
          result.skipped += 1;
          continue;
        }
        try {
          const created = await ops.createBoard(sourceBoard.name);
          target = { id: created.id, name: created.name || sourceBoard.name, lists: [], labels: [] };
          targetBoards.push(target);
          result.boardsCreated += 1;
          await createBoardListsAndLabels(sourceBoard, target);
        } catch {
          result.skipped += 1;
          continue;
        }
      }
    } else if (directTarget) {
      target = directTarget;
    } else {
      result.skipped += 1;
      continue;
    }
    const resolved = target;

    const mapListId = async (sourceListId: string | undefined): Promise<string | null | undefined> => {
      if (!sourceListId) return sourceListId;
      if (!sourceBoard) {
        return resolved.lists.some((list) => list.id === sourceListId) ? sourceListId : null;
      }
      const sourceList = (sourceBoard.lists ?? []).find((list) => list.id === sourceListId);
      if (!sourceList) return null;
      const existing = findListByName(target, sourceList.name);
      if (existing) return existing.id;
      if (strategy !== 'create') return null;
      try {
        const created = await ops.createList(resolved.id, sourceList.name);
        resolved.lists.push({ id: created.id, name: created.name || sourceList.name });
        result.listsCreated += 1;
        return created.id;
      } catch {
        return null;
      }
    };

    const mapLabel = async (
      sourceLabelId: string,
    ): Promise<{ id: string; name: string } | null> => {
      if (!sourceBoard) {
        const direct = resolved.labels.find((label) => label.id === sourceLabelId);
        return direct ? { id: direct.id, name: direct.name } : null;
      }
      const sourceLabel = (sourceBoard.labels ?? []).find((label) => label.id === sourceLabelId);
      if (!sourceLabel) return null;
      const existing = findLabel(target, sourceLabel);
      if (existing) return { id: existing.id, name: existing.name };
      if (strategy !== 'create') return null;
      try {
        const created = await ops.createLabel(
          resolved.id,
          sourceLabel.name || '',
          sourceLabel.color || 'null',
        );
        resolved.labels.push({
          id: created.id,
          name: created.name ?? sourceLabel.name ?? '',
          color: created.color ?? sourceLabel.color ?? null,
        });
        result.labelsCreated += 1;
        return { id: created.id, name: created.name ?? sourceLabel.name ?? '' };
      } catch {
        return null;
      }
    };

    let failed = false;

    const triggerListId = await mapListId(rule.trigger?.listId);
    if (triggerListId === null) failed = true;

    const mappedTriggerListIds: string[] = [];
    if (!failed && Array.isArray(rule.trigger?.listIds)) {
      for (const listId of rule.trigger.listIds) {
        const mapped = await mapListId(listId);
        if (!mapped) {
          failed = true;
          break;
        }
        mappedTriggerListIds.push(mapped);
      }
    }

    let mappedTriggerLabelId: string | undefined;
    if (!failed && rule.trigger?.triggerLabelId) {
      const mapped = await mapLabel(rule.trigger.triggerLabelId);
      if (!mapped) failed = true;
      else mappedTriggerLabelId = mapped.id;
    }

    const mappedTriggerLabels: string[] = [];
    if (!failed) {
      for (const labelId of rule.trigger?.labelIds ?? []) {
        const mapped = await mapLabel(labelId);
        if (!mapped) {
          failed = true;
          break;
        }
        mappedTriggerLabels.push(mapped.id);
      }
    }

    const mappedExcludeLabels: string[] = [];
    if (!failed) {
      for (const labelId of rule.trigger?.excludeLabelIds ?? []) {
        const mapped = await mapLabel(labelId);
        if (!mapped) {
          failed = true;
          break;
        }
        mappedExcludeLabels.push(mapped.id);
      }
    }

    const mappedActions: RuleAction[] = [];
    if (!failed) {
      for (const action of rule.actions ?? []) {
        if ((action.type === 'moveToList' || action.type === 'moveToPreviousList') && action.listId) {
          const listId = await mapListId(action.listId);
          if (!listId) {
            if (action.type === 'moveToPreviousList') {
              mappedActions.push({ ...action, listId: undefined });
              continue;
            }
            failed = true;
            break;
          }
          mappedActions.push({ ...action, listId });
        } else if ((action.type === 'addLabel' || action.type === 'removeLabel') && action.labelId) {
          const mapped = await mapLabel(action.labelId);
          if (!mapped) {
            failed = true;
            break;
          }
          mappedActions.push({ ...action, labelId: mapped.id, labelName: mapped.name || action.labelName });
        } else {
          mappedActions.push({ ...action });
        }
      }
    }

    if (failed) {
      result.skipped += 1;
      continue;
    }

    result.rules.push({
      ...rule,
      boardId: resolved.id,
      trigger: {
        ...rule.trigger,
        listId: triggerListId || undefined,
        listIds: rule.trigger.listIds ? mappedTriggerListIds : rule.trigger.listIds,
        triggerLabelId: rule.trigger.triggerLabelId
          ? mappedTriggerLabelId
          : rule.trigger.triggerLabelId,
        labelIds: rule.trigger.labelIds ? mappedTriggerLabels : rule.trigger.labelIds,
        excludeLabelIds: rule.trigger.excludeLabelIds
          ? mappedExcludeLabels
          : rule.trigger.excludeLabelIds,
      },
      actions: mappedActions,
    });
  }

  return result;
}
