import { defineBackground } from 'wxt/utils/define-background';
import { browser } from 'wxt/browser';
import { injectSeiScript } from '../core/activation/inject';
import { openDashboardTab } from '../core/extension/dashboard-tab';
import { handleRpc, finishAuth, runScheduledDueRules } from '../core/messaging/handlers';
import { isRpcRequest } from '../core/messaging/contract';
import {
  getSettings,
  isOriginActivated,
  normalizeOrigin,
  removeActivatedOrigin,
  saveSettings,
} from '../core/storage/settings';
import { saveLastActionTab } from '../core/storage/last-tab';
import { markSyncChanged } from '../core/storage/sync-tick';
import { looksLikeSeiUrl } from '../core/sei/detect';
import { registerAttachmentUploadPort } from '../core/attachments/upload-port';
import { handleOAuthCallbackMessage } from '../core/auth/oauth';
import { syncConfig } from '../core/sync/config';
import {
  checkForRemoteUpdate,
  recordFreshInstall,
  recordInstalledUpdate,
} from '../core/updates/checker';

async function maybeInject(tabId: number, url: string): Promise<void> {
  if (tabId < 0 || !url) return;
  if (!normalizeOrigin(url)) return;
  const settings = await getSettings();
  if (!isOriginActivated(url, settings)) return;
  await injectSeiScript(tabId);
}

async function injectIntoOpenTabs(): Promise<void> {
  try {
    const settings = await getSettings();
    const tabs = await browser.tabs.query({});
    for (const tab of tabs) {
      if (tab.id && tab.url && isOriginActivated(tab.url, settings)) {
        void injectSeiScript(tab.id);
      }
    }
  } catch (error) {
    console.debug('[SEI Flow] Falha ao reinjetar nas abas abertas.', error);
  }
}

async function onInstalled(details: { reason: string; previousVersion?: string }): Promise<void> {
  await getSettings();
  await setupAlarms();
  await clearBadge();
  const manifestVersion = browser.runtime.getManifest().version;
  if (details.reason === 'update') {
    await recordInstalledUpdate(details.previousVersion, manifestVersion);
  } else if (details.reason === 'install') {
    await recordFreshInstall(manifestVersion);
    // Primeiro acesso: abre as opções para o guia de primeiros passos.
    try {
      await browser.runtime.openOptionsPage();
    } catch {
      await openDashboardTab();
    }
  }
}

const CONFIG_ALARM = 'sei-flow:config-sync';
const RULES_DUE_ALARM = 'sei-flow:rules-due-check';
const UPDATE_CHECK_ALARM = 'sei-flow:update-check';

/** Alterações feitas dentro do SEI avisam o painel para recarregar. */
const SYNC_MUTATION_RPCS = new Set([
  'trello:create-card',
  'trello:update-card',
  'trello:delete-card',
  'trello:link-cards',
  'trello:link-cards-bulk',
  'trello:unlink-card',
  'trello:create-label',
  'trello:update-label',
  'trello:delete-label',
  'trello:add-label',
  'trello:remove-label',
  'trello:create-checklist',
  'trello:add-check-item',
  'trello:update-check-item',
  'trello:delete-check-item',
  'trello:delete-checklist',
  'trello:apply-checklist-template',
  'trello:add-comment',
  'trello:add-attachment-url',
  'trello:delete-attachment',
  'trello:copy-card',
  'trello:mirror-card',
  'trello:copy-board',
  'trello:create-board',
  'trello:rename-board',
  'trello:create-list',
  'trello:rename-list',
  'trello:update-list',
  'rules:save',
  'rules:apply-now',
  'rules:undo',
]);

async function setupAlarms(): Promise<void> {
  try {
    // Remove o alarme antigo de notificações de prazos (1.7.0 e anteriores).
    await browser.alarms.clear('sei-flow:due-check').catch(() => false);
    await browser.alarms.create(CONFIG_ALARM, { periodInMinutes: 30 });
    await browser.alarms.create(RULES_DUE_ALARM, { periodInMinutes: 15 });
    await browser.alarms.create(UPDATE_CHECK_ALARM, { periodInMinutes: 1440 });
  } catch (error) {
    console.debug('[SEI Flow] Falha ao criar alarmes.', error);
  }
}

/** O ícone não mostra contador; limpa qualquer número de versões anteriores. */
async function clearBadge(): Promise<void> {
  await browser.action.setBadgeText({ text: '' }).catch(() => undefined);
  await browser.action.setTitle({ title: 'SEI Flow' }).catch(() => undefined);
}

async function onPermissionsRemoved(details: { origins?: string[] }): Promise<void> {
  const origins = details.origins ?? [];
  if (origins.length === 0) return;

  const settings = await getSettings();
  let next = settings;

  if (origins.includes('*://*/*')) {
    if (settings.allSites) next = await saveSettings({ allSites: false });
    if (settings.autoSeiHosts) next = await saveSettings({ autoSeiHosts: false });
  }

  for (const pattern of origins) {
    if (pattern === '*://*/*') continue;
    const origin = pattern.replace(/\/\*$/, '');
    next = await saveSettings({
      activatedOrigins: removeActivatedOrigin(next, origin).activatedOrigins,
    });
  }
}

export default defineBackground(() => {
  registerAttachmentUploadPort();

  browser.runtime.onInstalled.addListener((details) => {
    void onInstalled(details as { reason: string; previousVersion?: string });
  });

  browser.runtime.onStartup.addListener(() => {
    void setupAlarms();
    void clearBadge();
    void injectIntoOpenTabs();
    void syncConfig().catch(() => undefined);
  });

  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === CONFIG_ALARM) {
      void syncConfig().catch(() => undefined);
      return;
    }
    if (alarm.name === RULES_DUE_ALARM) {
      void runScheduledDueRules().catch(() => undefined);
      return;
    }
    if (alarm.name === UPDATE_CHECK_ALARM) {
      void checkForRemoteUpdate().catch(() => undefined);
    }
  });

  // O dashboard é a página inicial: o ícone da extensão abre o painel.
  browser.action.onClicked.addListener((tab) => {
    void (async () => {
      if (tab.url) {
        const settings = await getSettings();
        if (isOriginActivated(tab.url, settings) || looksLikeSeiUrl(tab.url)) {
          await saveLastActionTab({ id: tab.id, url: tab.url, title: tab.title });
        }
      }
      await openDashboardTab();
    })();
  });

  browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status !== 'complete') return;
    if (!tab.url) return;
    void maybeInject(tabId, tab.url);
  });

  browser.permissions.onRemoved.addListener((removed) => {
    void onPermissionsRemoved(removed as { origins?: string[] });
  });

  // A página de callback do OAuth entrega o código por content script.
  browser.runtime.onMessage.addListener((message, sender) => {
    if (
      !message ||
      typeof message !== 'object' ||
      (message as { type?: unknown }).type !== 'sei-flow:oauth-callback'
    ) {
      return false;
    }
    void handleOAuthCallbackMessage(
      message as {
        code?: unknown;
        state?: unknown;
        error?: unknown;
        errorDescription?: unknown;
      },
      { url: sender.url, tab: sender.tab ? { id: sender.tab.id } : undefined },
    )
      .then((finished) => {
        if (finished) void finishAuth();
      })
      .catch(() => undefined);
    return false;
  });

  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!isRpcRequest(message)) return false;
    handleRpc(message)
      .then((response) => {
        if (response.ok && sender.tab) {
          if (SYNC_MUTATION_RPCS.has(message.rpc)) {
            void markSyncChanged();
          } else if (message.rpc === 'processes:upsert') {
            const data = response.data as { updated?: number; rulesApplied?: number } | undefined;
            if ((data?.updated ?? 0) > 0 || (data?.rulesApplied ?? 0) > 0) {
              void markSyncChanged();
            }
          }
        }
        sendResponse(response);
      })
      .catch((error: unknown) => {
        sendResponse({
          ok: false,
          error: {
            code: 'unknown',
            message: error instanceof Error ? error.message : 'Erro inesperado.',
          },
        });
      });
    return true;
  });
});
