import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { browser } from 'wxt/browser';
import type { AuthStatus } from '../../core/auth/session';
import type { Settings, TrelloBoard } from '../../core/domain/types';
import { callRpc, errorMessage } from '../../core/messaging/client';
import { openDashboard } from '../../core/messaging/actions';
import {
  hasBroadSiteAccess,
  requestBroadSiteAccess,
  requestOAuthCallbackAccess,
} from '../../core/activation/permission';
import { watchSettings } from '../../core/storage/settings';
import { takeOptionsTarget, watchOptionsTarget } from '../../core/storage/options-target';
import { BrandMark } from '../../ui/BrandMark';
import { Icon, type IconName } from '../../ui/icons';
import { ConnectionSection } from './sections/ConnectionSection';
import { BackupSection } from './sections/BackupSection';
import { BoardColorsSection } from './sections/BoardColorsSection';
import { ChecklistTemplatesPanel } from './sections/ChecklistTemplatesPanel';
import { DestinationSection } from './sections/DestinationSection';
import { DiagnosticsSection } from './sections/DiagnosticsSection';
import { LabelsSection } from './sections/LabelsSection';
import { OnboardingWizard } from './sections/OnboardingWizard';
import { PreferencesSection } from './sections/PreferencesSection';
import { RulesSection } from './sections/RulesSection';
import { SetupChecklist } from './sections/SetupChecklist';
import { SitesSection } from './sections/SitesSection';
import { Spinner, type Notice } from './sections/shared';
import { setThemePreference } from '../../ui/theme';
import './style.css';

type Tab = 'connection' | 'destination' | 'rules' | 'sites' | 'preferences' | 'backup' | 'diagnostics';

const ALL_TABS: Tab[] = [
  'connection',
  'destination',
  'rules',
  'sites',
  'preferences',
  'backup',
  'diagnostics',
];

const CONNECTION_TABS: Tab[] = ['connection', 'destination', 'sites'];

const SUB_TABS: Array<{ id: Tab; label: string }> = [
  { id: 'connection', label: 'Conexão' },
  { id: 'destination', label: 'Destino' },
  { id: 'sites', label: 'Sites do SEI' },
];

const PREF_TABS: Array<{ id: 'interface' | 'colors' | 'labels' | 'checklists'; label: string }> = [
  { id: 'interface', label: 'Interface' },
  { id: 'colors', label: 'Cores dos quadros' },
  { id: 'labels', label: 'Etiquetas' },
  { id: 'checklists', label: 'Modelos de checklist' },
];

const NAV: Array<{ id: Tab; label: string; icon: IconName }> = [
  { id: 'connection', label: 'Conexão', icon: 'settings' },
  { id: 'rules', label: 'Regras', icon: 'refresh' },
  { id: 'preferences', label: 'Preferências', icon: 'tag' },
  { id: 'backup', label: 'Backup e importação', icon: 'download' },
  { id: 'diagnostics', label: 'Diagnóstico', icon: 'info' },
];

const PAGE_TITLES: Record<Tab, { title: string; subtitle: string }> = {
  connection: {
    title: 'Conexão',
    subtitle: 'Autorize o SEI Flow a falar com a sua conta do Trello.',
  },
  destination: {
    title: 'Destino principal',
    subtitle: 'Defina onde os cartões criados pelo SEI serão adicionados.',
  },
  rules: {
    title: 'Regras automáticas',
    subtitle: 'Ações instantâneas por quadro, com opção de incluir cartões sem vínculo.',
  },
  sites: {
    title: 'Sites do SEI',
    subtitle: 'Escolha em quais instalações do SEI a extensão pode aparecer.',
  },
  preferences: {
    title: 'Preferências',
    subtitle: 'Aparência e comportamento da interface dentro do SEI.',
  },
  backup: {
    title: 'Backup e importação',
    subtitle: 'Exporte e importe configurações, regras, cores, etiquetas e preferências.',
  },
  diagnostics: {
    title: 'Diagnóstico',
    subtitle: 'Ferramentas de manutenção e suporte.',
  },
};

function App() {
  const [tab, setTab] = useState<Tab>('connection');
  const [prefTab, setPrefTab] = useState<'interface' | 'colors' | 'labels' | 'checklists'>(
    'interface',
  );
  const [settings, setSettings] = useState<Settings | null>(null);
  const [boards, setBoards] = useState<TrelloBoard[]>([]);
  const [connected, setConnected] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [demoMode, setDemoMode] = useState(false);
  const [sitePermission, setSitePermission] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [statusLoaded, setStatusLoaded] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const noticeTimer = useRef<number | null>(null);
  const version = browser.runtime.getManifest().version;

  const notify = useCallback((next: Notice) => {
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    setNotice(next);
    if (next) {
      noticeTimer.current = window.setTimeout(() => setNotice(null), 7_000);
    }
  }, []);

  const applySettings = useCallback((next: Settings) => {
    setSettings(next);
  }, []);

  const save = useCallback(async (patch: Partial<Settings>) => {
    const next = await callRpc('settings:save', patch);
    setSettings(next);
    return next;
  }, []);

  useEffect(() => {
    if (settings) setThemePreference(settings.theme);
  }, [settings]);

  useEffect(
    () =>
      watchSettings((next) => {
        setThemePreference(next.theme);
        setSettings(next);
      }),
    [],
  );

  const dark = settings?.theme === 'dark';

  const toggleTheme = useCallback(async () => {
    const next = settings?.theme === 'dark' ? 'light' : 'dark';
    setThemePreference(next);
    try {
      await save({ theme: next });
    } catch (cause) {
      setThemePreference(settings?.theme ?? 'light');
      notify({ kind: 'error', text: errorMessage(cause) });
    }
  }, [settings, save, notify]);

  const activeNav: Tab = CONNECTION_TABS.includes(tab) ? 'connection' : tab;
  const destinationDone = Boolean(settings?.defaultBoardId && settings?.defaultListId);
  const siteDone = Boolean(
    settings &&
      (settings.allSites ||
        (settings.autoSeiHosts && sitePermission === true) ||
        settings.activatedOrigins.length > 0),
  );
  const configured = Boolean(settings && connected && destinationDone && siteDone);
  const showOnboarding = Boolean(
    settings && statusLoaded && !demoMode && !settings.onboardingDone && !configured,
  );

  useEffect(() => {
    if (!settings || demoMode || !configured || settings.onboardingDone) return;
    void save({ onboardingDone: true }).catch(() => undefined);
  }, [configured, demoMode, save, settings]);

  const dismissOnboarding = useCallback(async (message?: string) => {
    try {
      await save({ onboardingDone: true });
      if (message) notify({ kind: 'success', text: message });
    } catch (cause) {
      notify({ kind: 'error', text: errorMessage(cause) });
    }
  }, [notify, save]);

  const reloadBoards = useCallback(async (): Promise<Settings | null> => {
    try {
      // Espera o pull terminar antes de ler as configurações; assim o destino
      // e as regras já aparecem corretos ao abrir em outro navegador.
      await callRpc('sync:config', { force: true }).catch(() => null);
      const current = await callRpc('settings:get', undefined);
      setSettings(current);
      setSitePermission(await hasBroadSiteAccess().catch(() => false));
      const status = await callRpc('auth:status', undefined).catch(() => null);
      const isConnected = status
        ? status.connected
        : Boolean(current.appKey && current.appToken);
      setDemoMode(status?.mode === 'demo');
      setConnected(isConnected);
      if (!isConnected) {
        setBoards([]);
        return current;
      }
      const value = await callRpc('trello:boards', { fresh: true });
      setBoards(value);
      return current;
    } catch (cause) {
      notify({ kind: 'error', text: errorMessage(cause) });
      return null;
    } finally {
      setStatusLoaded(true);
    }
  }, [notify]);

  const goToNextStep = useCallback(
    async (fresh?: Settings | null) => {
      const current = fresh ?? settings;
      if (!current) return;
      if (!current.defaultBoardId || !current.defaultListId) {
        setTab('destination');
        return;
      }
      const autoOk = current.autoSeiHosts ? await hasBroadSiteAccess() : false;
      if (current.autoSeiHosts) setSitePermission(autoOk);
      if (!current.allSites && !autoOk && current.activatedOrigins.length === 0) {
        setTab('sites');
        return;
      }
      await openDashboard();
    },
    [settings],
  );

  const startTrelloLogin = useCallback(async () => {
    // Em alguns Firefox o host da callback não é liberado só pelo manifest.
    // O pedido precisa ocorrer no clique, antes de qualquer await.
    const callbackPromise = requestOAuthCallbackAccess();
    setAuthBusy(true);
    try {
      const callbackAllowed = await callbackPromise;
      if (!callbackAllowed) {
        notify({
          kind: 'warning',
          text: 'Permita o acesso a engleonardo.github.io para concluir o login do Trello. Se preferir, use APP-KEY/TOKEN.',
        });
        return;
      }
      await callRpc('auth:start', undefined);

      // O login acontece em outra aba; aguarda a sessão aparecer.
      const started = Date.now();
      let status: AuthStatus | null = null;
      while (Date.now() - started < 3 * 60_000) {
        await new Promise((resolve) => window.setTimeout(resolve, 1_000));
        const current = await callRpc('auth:status', undefined);
        if (current.connected && current.mode === 'oauth') {
          status = current;
          break;
        }
        if (current.error) throw new Error(current.error);
      }

      if (!status) {
        throw new Error(
          'Tempo esgotado. Se a aba de callback foi aberta, confirme a permissão para engleonardo.github.io ou use APP-KEY/TOKEN.',
        );
      }

      notify({
        kind: 'success',
        text: status.account ? `Conectado como ${status.account.fullName}.` : 'Login com o Trello concluído.',
      });

      await save({ skipTrello: false }).catch(() => null);
      await callRpc('auth:finish', undefined).catch(() => null);
      const fresh = await callRpc('settings:get', undefined).catch(() => null);
      await goToNextStep(fresh);
      void reloadBoards();
    } catch (cause) {
      notify({ kind: 'error', text: errorMessage(cause) });
    } finally {
      setAuthBusy(false);
    }
  }, [goToNextStep, notify, reloadBoards, save]);

  const activateSeiSites = useCallback(async () => {
    const granted = (await requestBroadSiteAccess()) || (await hasBroadSiteAccess());
    setSitePermission(granted);
    if (!granted) {
      notify({
        kind: 'warning',
        text: 'Permissão não concedida. Você pode ativar um site específico em Sites do SEI.',
      });
      return false;
    }
    let next = settings;
    if (settings && !settings.autoSeiHosts) {
      next = await save({ autoSeiHosts: true });
      setSettings(next);
    }
    notify({
      kind: 'success',
      text: 'Sites do SEI ativados automaticamente.',
    });
    await goToNextStep(next);
    return true;
  }, [goToNextStep, notify, save, settings]);

  useEffect(() => {
    let active = true;
    void takeOptionsTarget().then((target) => {
      if (active && target && ALL_TABS.includes(target as Tab)) {
        setTab(target as Tab);
      }
    });
    const unwatch = watchOptionsTarget((target) => {
      if (ALL_TABS.includes(target as Tab)) setTab(target as Tab);
    });
    return () => {
      active = false;
      unwatch();
    };
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const current = await callRpc('settings:get', undefined);
        if (active) setSettings(current);
      } catch (cause) {
        if (active) notify({ kind: 'error', text: errorMessage(cause) });
      } finally {
        if (active) setLoading(false);
        if (active) void reloadBoards();
      }
    })();
    return () => {
      active = false;
    };
  }, [notify, reloadBoards]);

  const page = PAGE_TITLES[tab];

  if (loading || !settings) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 10,
        }}
      >
        <Spinner />
        <span style={{ color: 'var(--muted)' }}>Carregando configurações…</span>
      </div>
    );
  }

  return (
    <div className="sfo-shell">
      <aside className="sfo-sidebar">
        <div className="sfo-brand">
          <BrandMark size={40} />
          <div>
            <div className="sfo-brand__name">SEI Flow</div>
            <div className="sfo-brand__tag">Gestão eficiente</div>
          </div>
        </div>

        <nav className="sfo-nav" aria-label="Seções das opções">
          <button
            type="button"
            className="sfo-nav__item sfo-nav__item--dashboard"
            onClick={() => void openDashboard()}
          >
            <Icon name="board" size={16} />
            Dashboard
            <span className="sfo-nav__badge">abrir</span>
          </button>
          <div className="sfo-nav__sep" />
          {NAV.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`sfo-nav__item ${activeNav === item.id ? 'sfo-nav__item--active' : ''}`}
              onClick={() => setTab(item.id)}
              aria-current={activeNav === item.id ? 'page' : undefined}
            >
              <Icon name={item.icon} size={16} />
              {item.label}
            </button>
          ))}
        </nav>

        <div className="sfo-sidebar__footer">
          <span>Versão {version}</span>
          <span>Suporte em Diagnóstico</span>
        </div>
      </aside>

      <main className="sfo-content">
        <header className="sfo-page-head">
          <div>
            <h1 className="sfo-page-title">{page.title}</h1>
            <p className="sfo-page-sub">{page.subtitle}</p>
          </div>
          <button
            type="button"
            className="sfo-theme-toggle"
            onClick={() => void toggleTheme()}
            title={dark ? 'Mudar para o tema claro' : 'Mudar para o tema escuro'}
            aria-label={dark ? 'Mudar para o tema claro' : 'Mudar para o tema escuro'}
          >
            <Icon name={dark ? 'sun' : 'moon'} size={15} />
            {dark ? 'Tema claro' : 'Tema escuro'}
          </button>
        </header>

        {notice && <div className={`sfo-alert sfo-alert--${notice.kind}`}>{notice.text}</div>}

        {showOnboarding && settings && (
          <OnboardingWizard
            settings={settings}
            connected={connected}
            sitePermission={sitePermission}
            connecting={authBusy}
            onConnect={startTrelloLogin}
            onGo={(next) => setTab(next)}
            onActivateSites={activateSeiSites}
            onSkip={() => void dismissOnboarding('Você pode configurar o restante em Conexão.')}
            onFinish={() => void dismissOnboarding('Configuração concluída.')}
          />
        )}

        {connected && !demoMode && !showOnboarding && (
          <SetupChecklist
            settings={settings}
            connected={connected}
            sitePermission={sitePermission}
            onActivateSites={activateSeiSites}
            onGo={setTab}
          />
        )}

        {activeNav === 'connection' && (
          <div className="sfo-subtabs" role="tablist" aria-label="Conexão">
            {SUB_TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                className={`sfo-subtab${tab === item.id ? ' is-active' : ''}`}
                onClick={() => setTab(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
        )}

        {tab === 'connection' && (
          <ConnectionSection
            settings={settings}
            save={save}
            notify={notify}
            reloadBoards={reloadBoards}
            onLoginComplete={goToNextStep}
            onLoggedOut={() => setTab('connection')}
            onConnect={startTrelloLogin}
            connecting={authBusy}
          />
        )}

        {tab === 'destination' && (
          <DestinationSection
            settings={settings}
            boards={boards}
            reloadBoards={reloadBoards}
            save={save}
            notify={notify}
            onSaved={(next) => void goToNextStep(next)}
          />
        )}

        {tab === 'rules' && (
          <RulesSection boards={boards} notify={notify} demoMode={demoMode} />
        )}

        {tab === 'sites' && (
          <SitesSection
            settings={settings}
            applySettings={applySettings}
            save={save}
            notify={notify}
            onActivated={(next) => void goToNextStep(next)}
          />
        )}

        {tab === 'preferences' && (
          <>
            <div className="sfo-subtabs" role="tablist" aria-label="Preferências">
              {PREF_TABS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={prefTab === item.id}
                  className={`sfo-subtab${prefTab === item.id ? ' is-active' : ''}`}
                  onClick={() => setPrefTab(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            {prefTab === 'interface' && (
              <PreferencesSection settings={settings} save={save} notify={notify} />
            )}
            {prefTab === 'colors' && (
              <BoardColorsSection
                settings={settings}
                boards={boards}
                save={save}
                notify={notify}
              />
            )}
            {prefTab === 'labels' && (
              <LabelsSection
                settings={settings}
                boards={boards}
                connected={connected && !demoMode}
                notify={notify}
              />
            )}
            {prefTab === 'checklists' && <ChecklistTemplatesPanel notify={notify} />}
          </>
        )}

        {tab === 'backup' && <BackupSection settings={settings} notify={notify} />}

        {tab === 'diagnostics' && <DiagnosticsSection settings={settings} boards={boards} notify={notify} />}

        <nav className="sfo-global-links" aria-label="Links úteis">
          <span className="sfo-global-links__label">Links úteis</span>
          <button type="button" className="sfo-link" onClick={() => void openDashboard()}>
            <Icon name="board" size={13} />
            Abrir dashboard
          </button>
          <a
            className="sfo-link"
            href="https://github.com/engleonardo/SEI/issues"
            target="_blank"
            rel="noreferrer"
          >
            <Icon name="alert" size={13} />
            Reportar um problema
          </a>
          <a
            className="sfo-link"
            href="https://engleonardo.github.io/SEI/manual/"
            target="_blank"
            rel="noreferrer"
          >
            <Icon name="info" size={13} />
            Manual do usuário
          </a>
          <a
            className="sfo-link"
            href="https://engleonardo.github.io/SEI/privacy.html"
            target="_blank"
            rel="noreferrer"
          >
            <Icon name="info" size={13} />
            Privacidade
          </a>
          <a className="sfo-link" href="https://trello.com/app-key" target="_blank" rel="noreferrer">
            <Icon name="settings" size={13} />
            Chave e token do Trello
          </a>
        </nav>

        <footer className="sfo-footer">
          <span>SEI Flow · projeto independente · licença MIT · não afiliado ao Trello ou ao SEI</span>
          <span>Desenvolvido por Engenheiro Leonardo Almeida de Oliveira</span>
        </footer>
      </main>
    </div>
  );
}

const root = document.getElementById('root');
if (root) createRoot(root).render(<App />);
