import { browser } from 'wxt/browser';
import { normalizeOrigin, originPermissionPattern } from '../storage/settings';
import { injectSeiScript } from '../activation/inject';
import { openDashboardTab } from '../extension/dashboard-tab';
import type { RpcMap, RpcRequest, RpcResponse, RpcType } from './contract';
import { TrelloClient, TrelloError } from '../trello/client';
import { cacheClear } from '../trello/cache';
import { TrelloRepository } from '../trello/repository';
import {
  addActivatedOrigin,
  getSettings,
  isOriginActivated,
  removeActivatedOrigin,
  saveSettings,
} from '../storage/settings';
import { getLastActionTab, clearLastActionTab } from '../storage/last-tab';
import { exportBackup, importBackup, type BackupCatalog } from '../storage/backup';
import {
  mapRulesToTarget,
  normalizeCatalogName,
  type CatalogOps,
  type ImportStrategy,
  type TargetBoardInfo,
} from '../transfer/import-rules';
import type { Rule } from '../domain/rules';
import type { Settings } from '../domain/types';
import {
  clearProcesses,
  listProcessRecords,
  markSeiRulesHandled,
  upsertProcessRecords,
} from '../storage/processes';
import { clearMirrors, getMirrorGroup } from '../storage/mirrors';
import { clearRules, getRules, saveRules } from '../storage/rules';
import { clearRuleRuns, getLastRuleRun, getRuleRuns } from '../storage/rule-runs';
import { clearRuleIdempotency } from '../storage/rule-idempotency';
import { clearRuleStats, getRuleStats } from '../storage/rule-stats';
import { clearRuleLog, getRuleLog } from '../storage/rule-log';
import { clearPins } from '../storage/pins';
import {
  clearChecklistTemplates,
  deleteChecklistTemplate,
  listChecklistTemplates,
  saveChecklistTemplate,
} from '../storage/checklist-templates';
import {
  checkForRemoteUpdate,
  dismissRemoteUpdate,
  getUpdateStatus,
  markWhatsNewSeen,
  requestBrowserUpdateCheck,
} from '../updates/checker';
import { clearSyncSnapshot } from '../storage/sync';
import { markSyncChanged } from '../storage/sync-tick';
import { setOptionsTarget } from '../storage/options-target';
import {
  backupLocalConfig,
  cancelConfigSync,
  clearConfigSyncMeta,
  clearLocalConfigBackup,
  pushConfigNow,
  queueConfigSync,
  queueSeenSync,
  restoreLocalConfig,
  syncConfig,
} from '../sync/config';
import { loadTrelloCredentials, refreshTrelloCredentials } from '../auth/credentials';
import { clearOAuthResult, readOAuthResult, startLoginTab, logout } from '../auth/oauth';
import { readSession } from '../auth/session';
import * as demo from '../demo/store';

const repository = new TrelloRepository(
  loadTrelloCredentials,
  new TrelloClient(loadTrelloCredentials, { onUnauthorized: refreshTrelloCredentials }),
);

export async function runScheduledDueRules(): Promise<void> {
  const settings = await getSettings();
  if (settings.skipTrello || !(await hasTrelloCredentials())) return;
  const result = await repository.applyScheduledDueRules();
  if (result.applied > 0) await markSyncChanged();
}

/**
 * Fecha o login: recupera o backup local (se houver) e puxa a configuração
 * sincronizada do Trello. Roda no background, sem depender da tela de Opções.
 */
async function clearDemoConfig(): Promise<void> {
  // Dados do modo sem Trello nunca podem ir para a conta: limpa regras,
  // destino e metadados de sync antes de qualquer leitura/gravação real.
  await clearRules();
  await clearChecklistTemplates();
  await clearRuleStats();
  await clearRuleLog();
  await clearRuleRuns();
  await clearRuleIdempotency();
  await clearSyncSnapshot();
  await clearConfigSyncMeta();
  await saveSettings({
    defaultBoardId: '',
    defaultBoardName: '',
    defaultListId: '',
    defaultListName: '',
  });
}

export async function finishAuth(): Promise<void> {
  const session = await readSession();
  const settings = await getSettings();
  if (settings.skipTrello) {
    if (!session) return;
    // Login concluído enquanto o modo sem Trello estava ativo: sai do modo e
    // descarta os dados de exemplo antes de puxar a configuração real.
    await saveSettings({ skipTrello: false });
    cancelConfigSync();
    await clearDemoConfig();
  }
  try {
    await restoreLocalConfig(session?.account?.id);
  } catch {
    // backup é best-effort
  }
  await Promise.race([
    syncConfig({ force: true }),
    new Promise<void>((resolve) => setTimeout(resolve, 6_000)),
  ]).catch(() => undefined);
}

type HandlerMap = {
  [T in RpcType]: (payload: RpcMap[T]['payload']) => Promise<RpcMap[T]['result']>;
};

type ProcessUpsertPayload = RpcMap['processes:upsert']['payload'];

let processUpsertQueue: Promise<unknown> = Promise.resolve();

async function handleProcessesUpsert(payload: ProcessUpsertPayload) {
  const result = await upsertProcessRecords(payload.processes);
  let rulesApplied = 0;
  let rulesFailed = 0;
  // `pending` também inclui novidades detectadas tarde (extensão fechada no
  // momento da atualização) e que ainda não passaram pelas regras.
  if (result.pending.length > 0) {
    try {
      const applied = await repository.applySeiUpdateRules(result.pending);
      rulesApplied = applied.applied;
      const failed = new Set(applied.failedProcesses);
      const handled = result.pending.filter((number) => !failed.has(number));
      if (handled.length > 0) await markSeiRulesHandled(handled);
      rulesFailed = failed.size;
    } catch {
      rulesApplied = 0;
      rulesFailed = result.pending.length;
    }
  }
  if (result.assignedChanged.length > 0 || result.markersAdded.length > 0) {
    try {
      const meta = await repository.applySeiMetadataRules({
        assigned: result.assignedChanged,
        markers: result.markersAdded,
      });
      rulesApplied += meta.applied;
    } catch {
      // erro em regra de metadado não impede o registro do catálogo
    }
  }
  const sawProcess = payload.processes.some(
    (item) => item.acknowledged === true || item.unread === false,
  );
  if (sawProcess && result.updated > 0) {
    queueSeenSync();
  }
  return { updated: result.updated, total: result.total, rulesApplied, rulesFailed };
}

/** Há credenciais utilizáveis (OAuth ou APP-KEY/TOKEN manual). */
async function hasTrelloCredentials(): Promise<boolean> {
  try {
    const credentials = (await loadTrelloCredentials()) as {
      accessToken?: string | null;
      key?: string | null;
      token?: string | null;
    };
    return Boolean(
      credentials &&
        ((credentials.accessToken ?? '').trim() || (credentials.key ?? '').trim()),
    );
  } catch {
    return false;
  }
}

/** Fotografia de quadros/listas/etiquetas usados pelas regras para o backup. */
async function buildBackupCatalog(rules: Rule[] | undefined): Promise<BackupCatalog | undefined> {
  try {
    const settings = await getSettings();
    if (settings.skipTrello || !(await hasTrelloCredentials())) return undefined;
    const boards = await repository.getBoards(true);
    const wanted = new Set<string>();
    if (settings.defaultBoardId) wanted.add(settings.defaultBoardId);
    for (const boardId of Object.keys(settings.boardColors ?? {})) wanted.add(boardId);
    for (const rule of rules ?? []) {
      if (rule?.boardId) wanted.add(rule.boardId);
    }
    const selected = boards.filter((board) => wanted.has(board.id));
    const catalog: BackupCatalog = { boards: [] };
    for (const board of selected) {
      const [lists, labels] = await Promise.all([
        repository.getLists(board.id, true).catch(() => []),
        repository.getBoardLabels(board.id, true).catch(() => []),
      ]);
      catalog.boards.push({
        id: board.id,
        name: board.name,
        lists: lists.map((list) => ({ id: list.id, name: list.name })),
        labels: labels.map((label) => ({
          id: label.id,
          name: label.name || '',
          color: label.color ?? null,
        })),
      });
    }
    return catalog.boards.length > 0 ? catalog : undefined;
  } catch {
    return undefined;
  }
}

async function loadTargetBoards(catalog: BackupCatalog): Promise<TargetBoardInfo[]> {
  const boards = await repository.getBoards(true);
  const wanted = new Set(
    (catalog.boards ?? []).map((board) => normalizeCatalogName(board.name)).filter(Boolean),
  );
  const targets: TargetBoardInfo[] = [];
  for (const board of boards) {
    if (!wanted.has(normalizeCatalogName(board.name))) continue;
    const [lists, labels] = await Promise.all([
      repository.getLists(board.id, true).catch(() => []),
      repository.getBoardLabels(board.id, true).catch(() => []),
    ]);
    targets.push({
      id: board.id,
      name: board.name,
      lists: lists.map((list) => ({ id: list.id, name: list.name })),
      labels: labels.map((label) => ({
        id: label.id,
        name: label.name || '',
        color: label.color ?? null,
      })),
    });
  }
  return targets;
}

const catalogOps: CatalogOps = {
  createBoard: (name) =>
    repository.createBoard(name, false).then((board) => ({ id: board.id, name: board.name })),
  createList: (boardId, name) =>
    repository.createList(boardId, name).then((list) => ({ id: list.id, name: list.name })),
  createLabel: (boardId, name, color) =>
    repository
      .createLabel(boardId, name, color)
      .then((label) => ({ id: label.id, name: label.name || '', color: label.color ?? null })),
};

const handlers = {
  'settings:get': () => getSettings(),

  'settings:save': async (payload) => {
    const previous = await getSettings();
    let next = await saveSettings(payload);
    if (previous.appKey !== next.appKey || previous.appToken !== next.appToken) {
      await cacheClear();
      // Trocar de credenciais é trocar de conta. Estado local da conta anterior
      // (regras, modelos, destino e histórico) não pode ser enviado à nova.
      if (previous.appKey && previous.appToken && next.appKey && next.appToken) {
        cancelConfigSync();
        await clearRules();
        await clearChecklistTemplates();
        await clearRuleStats();
        await clearRuleLog();
        await clearRuleRuns();
        await clearRuleIdempotency();
        await clearProcesses();
        await clearMirrors();
        await clearPins();
        await clearLastActionTab();
        await clearSyncSnapshot();
        await clearConfigSyncMeta();
        await clearLocalConfigBackup();
        next = await saveSettings({
          defaultBoardId: '',
          defaultBoardName: '',
          defaultListId: '',
          defaultListName: '',
        });
      }
    }
    if (!previous.skipTrello && next.skipTrello) {
      // Entrando no modo sem Trello: nenhum push pendente pode escapar.
      cancelConfigSync();
    }
    if (previous.skipTrello && !next.skipTrello) {
      // Ao sair do modo sem Trello, começa limpo: o login/sync traz o que é real.
      cancelConfigSync();
      await clearDemoConfig();
      next = await getSettings();
    }
    if (
      !next.skipTrello &&
      ('defaultBoardId' in payload ||
        'defaultBoardName' in payload ||
        'defaultListId' in payload ||
        'defaultListName' in payload ||
        'boardColors' in payload ||
        'boardColorCards' in payload)
    ) {
      queueConfigSync({ immediate: true });
    }
    return next;
  },

  'settings:test-connection': () => repository.testConnection(),

  'auth:status': async () => {
    const settings = await getSettings();
    if (settings.skipTrello) {
      return { connected: true, mode: 'demo' as const };
    }
    const session = await readSession();
    if (session) {
      // Uma sessão válida vence qualquer resultado antigo de login em outra aba
      // (por exemplo, um código já usado que gerou erro antes de outra tentativa).
      return {
        connected: true,
        mode: 'oauth' as const,
        account: session.account,
        expiresAt: session.expiresAt,
      };
    }
    const result = await readOAuthResult();
    const error =
      result && !result.ok && Date.now() - result.at < 10 * 60_000
        ? (result.error ?? 'Falha no login com o Trello.')
        : undefined;
    if (settings.appKey && settings.appToken) {
      return { connected: true, mode: 'token' as const, error };
    }
    return { connected: false, mode: 'none' as const, error };
  },

  'auth:start': async () => {
    await startLoginTab();
    return undefined;
  },

  'auth:finish': async () => {
    await finishAuth();
    return undefined;
  },

  'auth:logout': async (payload) => {
    let backupFailed = false;
    if (payload?.clearManual) {
      // Salva o estado mais recente no quadro de configuração antes de limpar.
      cancelConfigSync();
      const session = await readSession();
      try {
        await pushConfigNow();
        await clearLocalConfigBackup();
      } catch {
        // Sem o push, guarda uma cópia local para recuperar no próximo login.
        backupFailed = true;
        await backupLocalConfig(session?.account?.id);
      }
    }
    await logout();
    await clearOAuthResult();
    if (payload?.clearManual) {
      await saveSettings({
        appKey: '',
        appToken: '',
        defaultBoardId: '',
        defaultBoardName: '',
        defaultListId: '',
        defaultListName: '',
      });
      await cacheClear();
      await clearRules();
      await clearChecklistTemplates();
      await clearRuleStats();
      await clearRuleLog();
      await clearRuleRuns();
      await clearRuleIdempotency();
      await clearProcesses();
      await clearMirrors();
      await clearPins();
      await clearLastActionTab();
      await clearSyncSnapshot();
      await clearConfigSyncMeta();
      await markSyncChanged();
    }
    const settings = await getSettings();
    if (settings.appKey && settings.appToken) {
      return { connected: true, mode: 'token' as const };
    }
    return { connected: false, mode: 'none' as const, backupFailed };
  },

  'sync:config': (payload) => syncConfig({ force: payload?.force }),

  'settings:clear-cache': async () => {
    await cacheClear();
    return { cleared: true as const };
  },

  'settings:export': async ({ includeCredentials, includeRules, includeTemplates = true }) => {
    const backup = await exportBackup(includeCredentials, includeRules, includeTemplates);
    const settings = await getSettings();
    if (!settings.skipTrello && (await hasTrelloCredentials())) {
      const catalog = await buildBackupCatalog(includeRules ? backup.rules : undefined);
      if (catalog) backup.catalog = catalog;
    }
    return backup;
  },

  'settings:import': async ({ data, importRules, importTemplates, strategy }) => {
    let result;
    const payload = data as {
      rules?: Rule[];
      catalog?: BackupCatalog;
      settings?: Partial<Settings>;
    } | null;
    const current = await getSettings();
    const connected = !current.skipTrello && (await hasTrelloCredentials());
    if (
      importRules !== false &&
      Array.isArray(payload?.rules) &&
      payload?.catalog &&
      connected
    ) {
      try {
        const targetBoards = await loadTargetBoards(payload.catalog);
        const mode: ImportStrategy = strategy === 'existing' ? 'existing' : 'create';
        const mapped = await mapRulesToTarget(
          payload.rules,
          payload.catalog,
          targetBoards,
          mode,
          catalogOps,
        );
        // Reaponta o destino padrão do backup para o quadro/lista equivalentes no destino.
        const incomingSettings = payload.settings ?? {};
        const sourceDefaultBoard =
          payload.catalog.boards.find(
            (board) => board.id === incomingSettings.defaultBoardId,
          ) ??
          (incomingSettings.defaultBoardName
            ? payload.catalog.boards.find(
                (board) =>
                  normalizeCatalogName(board.name) ===
                  normalizeCatalogName(incomingSettings.defaultBoardName),
              )
            : undefined);
        const defaultBoardName =
          sourceDefaultBoard?.name ?? incomingSettings.defaultBoardName ?? '';
        let targetBoard = defaultBoardName
          ? targetBoards.find(
              (board) =>
                normalizeCatalogName(board.name) === normalizeCatalogName(defaultBoardName),
            )
          : undefined;
        if (!targetBoard && sourceDefaultBoard && mode === 'create') {
          try {
            const created = await catalogOps.createBoard(sourceDefaultBoard.name);
            targetBoard = { id: created.id, name: created.name, lists: [], labels: [] };
            targetBoards.push(targetBoard);
            for (const list of sourceDefaultBoard.lists ?? []) {
              try {
                const createdList = await catalogOps.createList(targetBoard.id, list.name);
                targetBoard.lists.push(createdList);
              } catch {
                // segue com as listas criadas
              }
            }
          } catch {
            targetBoard = undefined;
          }
        }
        const sourceDefaultList =
          sourceDefaultBoard?.lists?.find(
            (list) => list.id === incomingSettings.defaultListId,
          ) ??
          sourceDefaultBoard?.lists?.find(
            (list) =>
              normalizeCatalogName(list.name) ===
              normalizeCatalogName(incomingSettings.defaultListName ?? ''),
          );
        const defaultListName =
          sourceDefaultList?.name ?? incomingSettings.defaultListName ?? '';
        let targetList = targetBoard
          ? targetBoard.lists.find(
              (list) =>
                normalizeCatalogName(list.name) === normalizeCatalogName(defaultListName),
            )
          : undefined;
        if (targetBoard && !targetList && defaultListName && mode === 'create') {
          try {
            const createdList = await catalogOps.createList(targetBoard.id, defaultListName);
            targetBoard.lists.push(createdList);
            targetList = createdList;
          } catch {
            targetList = undefined;
          }
        }
        const settingsForImport: Partial<Settings> = targetBoard
          ? {
              ...incomingSettings,
              defaultBoardId: targetBoard.id,
              defaultBoardName: targetBoard.name,
              defaultListId: targetList?.id ?? '',
              defaultListName: targetList?.name ?? '',
            }
          : incomingSettings;
        const importData = {
          ...(data as Record<string, unknown>),
          settings: settingsForImport,
        };
        const imported = await importBackup(importData, {
          importRules,
          importTemplates,
          rulesOverride: mapped.rules,
        });
        result = {
          ...imported,
          rulesSkipped: mapped.skipped,
          boardsCreated: mapped.boardsCreated,
          listsCreated: mapped.listsCreated,
          labelsCreated: mapped.labelsCreated,
        };
      } catch {
        result = await importBackup(data, { importRules, importTemplates });
      }
    } else {
      result = await importBackup(data, { importRules, importTemplates });
    }
    // O backup antigo não deve voltar por cima da configuração importada no
    // próximo login (restoreLocalConfig).
    await clearLocalConfigBackup();
    // Destino, sites e credenciais podem ter mudado: o cache e o snapshot
    // antigos não valem mais para o novo conjunto de configurações.
    await cacheClear();
    await clearSyncSnapshot();
    // O backup importado também precisa chegar ao quadro de configuração
    // para valer nos outros navegadores.
    if (!result.settings.skipTrello) queueConfigSync({ immediate: true });
    return result;
  },

  'options:open': async (payload) => {
    if (payload?.tab) await setOptionsTarget(payload.tab);
    if (typeof browser.runtime.openOptionsPage === 'function') {
      await browser.runtime.openOptionsPage();
      return undefined;
    }
    await browser.tabs.create({ url: browser.runtime.getURL('/options.html') });
    return undefined;
  },

  'dashboard:open': async () => {
    await openDashboardTab();
    return undefined;
  },

  'trello:boards': (payload) => repository.getBoards(payload?.fresh),
  'trello:lists': ({ boardId, fresh }) => repository.getLists(boardId, fresh),
  'trello:update-list': ({ listId, pos }) => repository.updateListPosition(listId, pos),
  'trello:board-cards': ({ boardId, fresh, forceFull }) =>
    repository.getBoardCards(boardId, fresh, false, true, forceFull),
  'trello:board-cards-cache': ({ boardId }) => repository.getCachedBoardCards(boardId),
  'trello:card': ({ cardId, fresh }) => repository.getCard(cardId, fresh),
  'trello:cards-for-process': ({ processNumber, fresh }) =>
    repository.getCardsForProcess(processNumber, fresh),
  'trello:cards-for-process-cache': ({ processNumber }) => repository.getCachedCardsForProcess(processNumber),
  'trello:all-linked-cards': (payload) =>
    repository.getAllLinkedCards(payload?.fresh, false, payload?.forceFull),
  'trello:all-linked-cards-cache': () => repository.getCachedAllLinkedCards(),
  'trello:search-cards': ({ query }) => repository.searchCardsByName(query),
  'trello:unlinked-candidates': ({ boardId }) => repository.findUnlinkedCandidates(boardId),
  'trello:create-card': (payload) => repository.createCard(payload),
  'trello:update-card': async ({ cardId, patch }) => {
    const card = await repository.updateCard(cardId, patch);
    await repository.syncMirrorsForCard(cardId).catch(() => undefined);
    return card;
  },
  'trello:delete-card': async ({ cardId, deleteMirrors }) => {
    const group = deleteMirrors ? await getMirrorGroup(cardId) : null;
    const ids = group ? Array.from(new Set(group.cardIds)) : [cardId];
    let failed = 0;
    let requestedError: unknown = null;
    for (const id of ids) {
      try {
        await repository.deleteCard(id);
      } catch (error) {
        failed += 1;
        if (id === cardId) requestedError = error;
      }
    }
    // Se o cartão escolhido não foi excluído, mantém o espelho intacto e avisa a interface.
    if (requestedError) throw requestedError;
    if (group) {
      // Falha parcial: mantém o grupo para tentar de novo, sem perder a sincronização.
      if (failed === 0) await repository.deleteMirrorGroup(group.id);
    } else {
      await repository.removeMirror(cardId);
    }
    return undefined;
  },
  'trello:link-cards': ({ cardIds, processNumber }) => repository.linkCards(cardIds, processNumber),
  'trello:link-cards-bulk': ({ cardIds, processNumbers }) =>
    repository.linkCardsToProcesses(cardIds, processNumbers),
  'trello:unlink-card': ({ cardId, processNumber }) => repository.unlinkCard(cardId, processNumber),
  'trello:board-labels': ({ boardId, fresh }) => repository.getBoardLabels(boardId, fresh),
  'trello:board-members': ({ boardId, fresh }) => repository.getBoardMembers(boardId, fresh),
  'trello:attachments': ({ cardId }) => repository.getAttachments(cardId),
  'trello:add-attachment-url': ({ cardId, url, name }) => repository.addAttachmentUrl(cardId, url, name),
  'trello:delete-attachment': async ({ cardId, attachmentId }) => {
    await repository.deleteAttachment(cardId, attachmentId);
    return undefined;
  },
  'trello:copy-card': ({ cardId, listId }) => repository.copyCard(cardId, listId),
  'trello:copy-board': ({ boardId, name }) => repository.copyBoard(boardId, name),
  'trello:create-board': ({ name }) => repository.createBoard(name),
  'trello:rename-board': ({ boardId, name }) => repository.renameBoard(boardId, name),
  'trello:create-list': ({ boardId, name }) => repository.createList(boardId, name),
  'trello:rename-list': ({ boardId, listId, name }) => repository.renameList(boardId, listId, name),
  'trello:mirror-card': ({ cardId, listId }) => repository.createCardMirror(cardId, listId),
  'mirrors:status': ({ cardId }) => getMirrorGroup(cardId),
  'mirrors:remove': async ({ cardId }) => {
    await repository.removeMirror(cardId);
    return undefined;
  },
  'mirrors:sync': () => repository.syncMirrors(),
  'trello:create-label': ({ boardId, name, color }) =>
    repository.createLabel(boardId, name, color),
  'trello:update-label': ({ boardId, labelId, name, color }) =>
    repository.updateLabel(boardId, labelId, { name, color }),
  'trello:delete-label': async ({ boardId, labelId }) => {
    await repository.deleteLabel(boardId, labelId);
    return undefined;
  },
  'trello:add-label': ({ cardId, labelId }) => repository.addLabelToCard(cardId, labelId),
  'trello:remove-label': ({ cardId, labelId }) => repository.removeLabelFromCard(cardId, labelId),
  'trello:checklists': ({ cardId, fresh }) => repository.getChecklists(cardId, fresh),
  'trello:create-checklist': ({ cardId, name }) => repository.createChecklist(cardId, name),
  'trello:add-check-item': ({ checklistId, name }) => repository.addCheckItem(checklistId, name),
  'trello:update-check-item': async ({ cardId, checkItemId, state, name, pos, itemName }) => {
    await repository.updateCheckItem(cardId, checkItemId, { state, name, pos, itemName });
    return undefined;
  },
  'trello:delete-check-item': async ({ checklistId, checkItemId }) => {
    await repository.deleteCheckItem(checklistId, checkItemId);
    return undefined;
  },
  'trello:delete-checklist': async ({ checklistId }) => {
    await repository.deleteChecklist(checklistId);
    return undefined;
  },
  'trello:apply-checklist-template': ({ cardId, name, items }) =>
    repository.createChecklistWithItems(cardId, name, items),
  'checklists:templates': () => listChecklistTemplates(),
  'checklists:template-save': async ({ id, name, items }) => {
    const templates = await saveChecklistTemplate({ id, name, items });
    queueConfigSync();
    await markSyncChanged();
    return templates;
  },
  'checklists:template-delete': async ({ id }) => {
    const templates = await deleteChecklistTemplate(id);
    queueConfigSync();
    await markSyncChanged();
    return templates;
  },
  'trello:card-comments': ({ cardId }) => repository.getComments(cardId),
  'trello:add-comment': ({ cardId, text }) => repository.addComment(cardId, text),

  'activation:add-origin': async ({ origin }) => {
    const normalized = normalizeOrigin(origin);
    if (!normalized) throw new TrelloError('validation', 'Origem inválida.');
    const settings = await getSettings();
    if (!settings.allSites) {
      const granted = await browser.permissions.contains({
        origins: [originPermissionPattern(normalized)],
      });
      if (!granted) {
        throw new TrelloError('permission', 'Permissão de acesso a este site não concedida.');
      }
    }
    const next = addActivatedOrigin(settings, normalized);
    return saveSettings({ activatedOrigins: next.activatedOrigins });
  },

  'activation:remove-origin': async ({ origin }) => {
    const normalized = normalizeOrigin(origin);
    if (!normalized) throw new TrelloError('validation', 'Origem inválida.');
    const settings = await getSettings();
    const next = removeActivatedOrigin(settings, normalized);
    if (!settings.allSites) {
      await browser.permissions.remove({ origins: [originPermissionPattern(normalized)] }).catch(() => false);
    }
    return saveSettings({ activatedOrigins: next.activatedOrigins });
  },

  'activation:set-all-sites': async ({ enabled }) => {
    if (enabled) {
      const granted = await browser.permissions.contains({ origins: ['*://*/*'] });
      if (!granted) {
        throw new TrelloError('permission', 'Permissão para todos os sites não concedida.');
      }
    } else {
      await browser.permissions.remove({ origins: ['*://*/*'] }).catch(() => false);
    }
    return saveSettings({ allSites: enabled });
  },

  'activation:inject-tab': async ({ tabId }) => {
    await injectSeiScript(tabId);
    return undefined;
  },

  'activation:status': async ({ url }) => {
    const settings = await getSettings();
    return {
      activated: isOriginActivated(url, settings),
      allSites: settings.allSites,
      origin: normalizeOrigin(url),
    };
  },

  'activation:last-tab': () => getLastActionTab(),

  'rules:list': () => getRules(),

  'rules:save': async ({ rules }) => {
    const saved = await saveRules(rules);
    const settings = await getSettings();
    if (!settings.skipTrello) queueConfigSync();
    return saved;
  },

  'rules:apply-now': ({ ruleId, dryRun }) => repository.applyRuleNow(ruleId, dryRun),

  'rules:preview-apply': ({ ruleId }) => repository.previewRuleNow(ruleId),

  'rules:test-card': ({ rule, cardId }) => repository.testRuleOnCard(rule, cardId),

  'rules:runs': () => getRuleRuns(),

  'rules:last-run': () => getLastRuleRun(),

  'rules:stats': () => getRuleStats(),

  'rules:clear-stats': async () => {
    await clearRuleStats();
    return {};
  },

  'rules:log': () => getRuleLog(),

  'rules:clear-log': async () => {
    await clearRuleLog();
    return [];
  },

  'rules:undo': (payload) => repository.undoRuleRun(payload?.runId),

  'processes:list': () => listProcessRecords(),

  'processes:upsert': (payload) => {
    // Duas abas/páginas podem enviar a mesma novidade ao mesmo tempo. Serializa
    // para que a segunda leia o catálogo já marcado e não repita as regras.
    const run = processUpsertQueue.then(
      () => handleProcessesUpsert(payload),
      () => handleProcessesUpsert(payload),
    );
    processUpsertQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  },

  'updates:status': () => getUpdateStatus(),

  'updates:check': async (payload) => {
    const [status, browserCheck] = await Promise.all([
      checkForRemoteUpdate({ force: payload?.force }),
      requestBrowserUpdateCheck(),
    ]);
    return { ...status, browserCheck };
  },

  'updates:mark-seen': ({ version }) => markWhatsNewSeen(version),

  'updates:dismiss': ({ version }) => dismissRemoteUpdate(version),
} satisfies HandlerMap;

/** RPCs do "Modo sem Trello": dados de exemplo locais, sem API. */
const demoHandlers = {
  'trello:boards': () => demo.demoBoards(),
  'trello:lists': ({ boardId }) => demo.demoLists(boardId),
  'trello:board-cards': ({ boardId }) => demo.demoBoardCards(boardId),
  'trello:board-cards-cache': ({ boardId }) => demo.demoBoardCards(boardId),
  'trello:card': ({ cardId }) => demo.demoCard(cardId),
  'trello:cards-for-process': ({ processNumber }) => demo.demoCardsForProcess(processNumber),
  'trello:cards-for-process-cache': ({ processNumber }) =>
    demo.demoCardsForProcess(processNumber),
  'trello:all-linked-cards': () => demo.demoAllLinked(),
  'trello:all-linked-cards-cache': () => demo.demoAllLinked(),
  'trello:search-cards': ({ query }) => demo.demoSearchCards(query),
  'trello:unlinked-candidates': async () => [],
  'trello:create-card': (payload) => demo.demoCreateCard(payload),
  'trello:update-card': ({ cardId, patch }) => demo.demoUpdateCard(cardId, patch),
  'trello:delete-card': async ({ cardId }) => {
    await demo.demoDeleteCard(cardId);
    return undefined;
  },
  'trello:link-cards': ({ cardIds, processNumber }) =>
    demo.demoLinkCards(cardIds, processNumber),
  'trello:link-cards-bulk': ({ cardIds, processNumbers }) =>
    demo.demoLinkCardsBulk(cardIds, processNumbers),
  'trello:unlink-card': ({ cardId, processNumber }) =>
    demo.demoUnlinkCard(cardId, processNumber),
  'trello:board-labels': ({ boardId }) => demo.demoBoardLabels(boardId),
  'trello:board-members': async () => [],
  'trello:create-board': ({ name }) => demo.demoCreateBoard(name),
  'trello:rename-board': ({ boardId, name }) => demo.demoRenameBoard(boardId, name),
  'trello:create-list': ({ boardId, name }) => demo.demoCreateList(boardId, name),
  'trello:rename-list': ({ boardId, listId, name }) =>
    demo.demoRenameList(boardId, listId, name),
  'trello:update-list': ({ listId, pos }) => demo.demoUpdateList(listId, pos),
  'trello:create-label': ({ boardId, name, color }) =>
    demo.demoCreateLabel(boardId, name, color),
  'trello:update-label': ({ boardId, labelId, name, color }) =>
    demo.demoUpdateLabel(boardId, labelId, { name, color }),
  'trello:delete-label': async ({ boardId, labelId }) => {
    await demo.demoDeleteLabel(boardId, labelId);
    return undefined;
  },
  'trello:add-label': ({ cardId, labelId }) => demo.demoAddLabel(cardId, labelId),
  'trello:remove-label': ({ cardId, labelId }) => demo.demoRemoveLabel(cardId, labelId),
  'trello:attachments': ({ cardId }) => demo.demoAttachments(cardId),
  'trello:add-attachment-url': ({ cardId, url, name }) =>
    demo.demoAddAttachmentUrl(cardId, url, name),
  'trello:delete-attachment': async ({ cardId }) => {
    await demo.demoDeleteAttachment(cardId);
    return undefined;
  },
  'trello:copy-card': ({ cardId, listId }) => demo.demoCopyCard(cardId, listId),
  'trello:copy-board': ({ boardId, name }) => demo.demoCopyBoard(boardId, name),
  'trello:checklists': ({ cardId }) => demo.demoChecklists(cardId),
  'trello:create-checklist': async () => [],
  'trello:add-check-item': async ({ name }) => ({
    id: `demo-check-${Date.now().toString(36)}`,
    name,
    state: 'incomplete' as const,
  }),
  'trello:update-check-item': async () => undefined,
  'trello:delete-check-item': async () => undefined,
  'trello:delete-checklist': async () => undefined,
  'trello:apply-checklist-template': ({ cardId, name, items }) =>
    demo.demoApplyChecklistTemplate(cardId, name, items),
  'trello:card-comments': ({ cardId }) => demo.demoCardComments(cardId),
  'trello:add-comment': ({ cardId, text }) => demo.demoAddComment(cardId, text),
  'trello:mirror-card': ({ cardId, listId }) => demo.demoMirrorCard(cardId, listId),
  'mirrors:status': async () => null,
  'mirrors:remove': async () => undefined,
  'mirrors:sync': async () => ({ updated: 0 }),
  'settings:test-connection': async () => ({
    id: 'demo',
    username: 'demo',
    fullName: 'Modo sem Trello',
    boardCount: 2,
  }),
  'sync:config': async () => ({ pulled: false, pushed: false, skipped: true, updatedAt: 0 }),
  'rules:apply-now': async () => ({ applied: 0, total: 0, failed: 0 }),
  'rules:preview-apply': async () => ({ applied: 0, total: 0, items: [] }),
  'rules:test-card': async () => ({
    matched: false,
    wouldChange: false,
    triggerMatches: false,
    reasons: [
      { id: 'demo', label: 'Modo sem Trello', passed: false, detail: 'Indisponível no modo sem Trello.' },
    ],
    changes: [],
  }),
  'rules:runs': async () => [],
  'rules:undo': async () => ({ reverted: 0, total: 0, cards: 0 }),
} satisfies Partial<HandlerMap>;

export async function handleRpc(request: RpcRequest): Promise<RpcResponse<unknown>> {
  const handler = (handlers as Record<string, unknown>)[request.rpc] as
    ((payload: unknown) => Promise<unknown>) | undefined;

  if (!handler) {
    return {
      ok: false,
      error: { code: 'validation', message: `Comando desconhecido: ${request.rpc}` },
    };
  }

  try {
    const settings = await getSettings();
    if (settings.skipTrello) {
      const demoHandler = (
        demoHandlers as unknown as Record<string, ((payload: unknown) => Promise<unknown>) | undefined>
      )[request.rpc];
      if (demoHandler) {
        const data = await demoHandler(request.payload);
        return { ok: true, data };
      }
    }
    const data = await handler(request.payload);
    return { ok: true, data };
  } catch (error) {
    if (error instanceof TrelloError) {
      return { ok: false, error: { code: error.code, message: error.message } };
    }
    return {
      ok: false,
      error: {
        code: 'unknown',
        message: error instanceof Error ? error.message : 'Erro inesperado na extensão.',
      },
    };
  }
}
