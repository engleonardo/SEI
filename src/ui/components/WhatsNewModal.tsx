import { useState } from 'react';
import { getRecentChangelog } from '../../core/updates/changelog';
import {
  detectBrowserStore,
  getStoreUrl,
  type UpdateStatus,
} from '../../core/updates/checker';
import { callRpc } from '../../core/messaging/client';
import { Icon } from '../icons';
import { showToast } from '../toast';
import { formatDateBR } from '../utils';
import { Spinner } from './common';
import { Modal } from './Modal';

export interface WhatsNewModalProps {
  status: UpdateStatus | null;
  currentVersion: string;
  onStatusChange: (next: UpdateStatus) => void;
  onClose: () => void;
}

const STORE_LABELS = {
  chrome: 'Chrome Web Store',
  firefox: 'Firefox Add-ons',
  edge: 'Microsoft Edge Add-ons',
} as const;

export function WhatsNewModal({
  status,
  currentVersion,
  onStatusChange,
  onClose,
}: WhatsNewModalProps) {
  const [checking, setChecking] = useState(false);
  const store = detectBrowserStore();
  const entries = getRecentChangelog(3);
  const remote = status?.remote ?? null;
  const storeUrl = getStoreUrl(remote, store);
  const manualUrl = remote?.manualUrl ?? 'https://engleonardo.github.io/SEI/manual/';

  const markSeenAndClose = async () => {
    try {
      const next = await callRpc('updates:mark-seen', { version: currentVersion });
      onStatusChange(next);
    } catch {
      // mantém fechamento fluido mesmo em modo de teste/stub
    }
    onClose();
  };

  const dismissRemote = async () => {
    if (!remote) return;
    try {
      const next = await callRpc('updates:dismiss', { version: remote.version });
      onStatusChange(next);
      showToast('Aviso adiado para esta versão.', 'info');
    } catch {
      // ignora em stub
    }
  };

  const checkNow = async () => {
    setChecking(true);
    try {
      const next = await callRpc('updates:check', { force: true });
      onStatusChange(next);
      if (next.updateAvailable && next.remote) {
        showToast(`Nova versão v${next.remote.version} disponível.`, 'info');
      } else {
        showToast(`Você está na versão mais recente (v${currentVersion}).`, 'success');
      }
    } catch {
      showToast('Não foi possível verificar atualizações agora.', 'error');
    } finally {
      setChecking(false);
    }
  };

  return (
    <Modal
      title={`Novidades do SEI Flow v${currentVersion}`}
      subtitle={
        status?.previousVersion && status.previousVersion !== currentVersion
          ? `Atualizado de v${status.previousVersion} para v${currentVersion}.`
          : 'Resumo das melhorias e verificação de atualizações disponíveis.'
      }
      onClose={() => void markSeenAndClose()}
      footer={
        <>
          <a className="sf-btn" href={manualUrl} target="_blank" rel="noreferrer">
            <Icon name="info" size={14} />
            Manual do usuário
          </a>
          <button
            type="button"
            className="sf-btn"
            onClick={() => void checkNow()}
            disabled={checking}
          >
            {checking ? <Spinner /> : <Icon name="refresh" size={14} />}
            Verificar atualizações
          </button>
          <button
            type="button"
            className="sf-btn sf-btn--primary"
            onClick={() => void markSeenAndClose()}
          >
            <Icon name="check" size={14} />
            Entendi
          </button>
        </>
      }
    >
      <div className="sf-whats-new">
        {status?.updateAvailable && remote && (
          <div className="sf-whats-new__remote">
            <div className="sf-whats-new__remote-head">
              <Icon name="download" size={16} />
              <strong>Nova versão v{remote.version} disponível</strong>
              {remote.releaseDate && (
                <span className="sf-hint">{formatDateBR(remote.releaseDate)}</span>
              )}
            </div>
            {remote.highlights.length > 0 && (
              <ul>
                {remote.highlights.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            )}
            <div className="sf-whats-new__remote-actions">
              <a className="sf-btn sf-btn--sm sf-btn--primary" href={storeUrl} target="_blank" rel="noreferrer">
                <Icon name="external" size={13} />
                Atualizar na {STORE_LABELS[store]}
              </a>
              <button
                type="button"
                className="sf-btn sf-btn--sm"
                onClick={() => void dismissRemote()}
              >
                Lembrar depois
              </button>
            </div>
          </div>
        )}

        <div className="sf-whats-new__list">
          {entries.map((entry) => (
            <section key={entry.version} className="sf-whats-new__entry">
              <header>
                <strong>v{entry.version}</strong>
                <span>{entry.title}</span>
                <small>{formatDateBR(entry.date)}</small>
              </header>
              <ul>
                {entry.items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </Modal>
  );
}
