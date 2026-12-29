import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { detectPageKind } from '../core/sei/detect';
import { looksLikeSeiUrl } from '../core/sei/url';
import { startProcessContent } from '../core/sei/process-content';
import { getSettings, watchSettings } from '../core/storage/settings';
import { startListManager } from '../ui/list/manager';
import { setThemePreference } from '../ui/theme';

declare global {
  interface Window {
    __seiFlowInjected?: boolean;
    __seiFlowCleanup?: () => void;
    __seiFlowUrlTimer?: number;
  }
}

export default defineUnlistedScript(() => {
  if (window.__seiFlowInjected) return;
  window.__seiFlowInjected = true;

  let stopWatchSettings: (() => void) | null = null;
  // Mantém o tema sincronizado quando o usuário alterna no painel ou nas opções.
  try {
    stopWatchSettings = watchSettings((settings) => setThemePreference(settings.theme));
  } catch {
    // segue com o tema carregado no boot
  }

  let cleanup: (() => void) | null = null;
  let mode: 'list' | 'content' | null = null;
  let destroyed = false;
  let booting = false;
  let lastHref = location.href;
  let urlWatchStopped = false;

  const start = (kind: 'process-list' | 'process-content') => {
    if (destroyed) return;
    cleanup?.();
    cleanup = kind === 'process-list' ? startListManager() : startProcessContent();
    mode = kind === 'process-list' ? 'list' : 'content';
  };

  const boot = async () => {
    if (destroyed || booting) return;
    booting = true;
    try {
      try {
        const settings = await getSettings();
        setThemePreference(settings.theme);
      } catch {
        // segue com o tema automático
      }
      if (destroyed) return;

      const kind = detectPageKind(document, location.href);
      if (kind === 'process-list') start('process-list');
      else if (kind === 'process-content') start('process-content');
    } finally {
      booting = false;
    }
  };

  const restartIfNeeded = () => {
    if (destroyed || location.href === lastHref) return;
    lastHref = location.href;
    const kind = detectPageKind(document, location.href);
    if (kind === 'unknown') return;
    if (kind === 'process-list' && mode === 'list') return;
    if (kind === 'process-content' && mode === 'content') return;
    start(kind);
  };

  const stopUrlWatch = () => {
    if (urlWatchStopped) return;
    urlWatchStopped = true;
    window.clearInterval(window.__seiFlowUrlTimer);
    window.removeEventListener('popstate', restartIfNeeded);
    window.removeEventListener('hashchange', restartIfNeeded);
  };

  void boot();

  const retryTimer = window.setInterval(() => {
    if (destroyed) return;
    if (mode) {
      window.clearInterval(retryTimer);
      return;
    }
    void boot();
  }, 500);

  const bootStopTimer = window.setTimeout(() => {
    window.clearInterval(retryTimer);
    if (!destroyed && mode === null && !looksLikeSeiUrl(location.href)) {
      stopUrlWatch();
    }
  }, 15_000);

  window.addEventListener('popstate', restartIfNeeded);
  window.addEventListener('hashchange', restartIfNeeded);
  window.__seiFlowUrlTimer = window.setInterval(restartIfNeeded, 1_000);

  window.__seiFlowCleanup = () => {
    destroyed = true;
    stopWatchSettings?.();
    stopWatchSettings = null;
    cleanup?.();
    cleanup = null;
    stopUrlWatch();
    window.clearInterval(retryTimer);
    window.clearTimeout(bootStopTimer);
    delete window.__seiFlowInjected;
    delete window.__seiFlowCleanup;
    delete window.__seiFlowUrlTimer;
  };
});
