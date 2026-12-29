import type { Rule } from '../../../../core/domain/rules';
import { Icon } from '../../../../ui/icons';
import { Modal } from '../../../../ui/components/Modal';

export interface RulePreviewItem {
  cardId: string;
  cardName: string;
  listName: string;
  changes: string[];
}

export function RuleApplyPreviewModal({
  rule,
  summary,
  matching,
  total,
  items,
  busy,
  onConfirm,
  onClose,
}: {
  rule: Rule;
  summary: string;
  matching: number;
  total: number;
  items: RulePreviewItem[];
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      title="Prévia da aplicação"
      subtitle={`${summary}. ${matching} de ${total} cartão(ões) serão alterados.`}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <button type="button" className="sf-btn" onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button
            type="button"
            className="sf-btn sf-btn--primary"
            onClick={onConfirm}
            disabled={busy || matching === 0}
          >
            {busy ? <span className="sf-spinner" /> : <Icon name="check" size={14} />}
            Aplicar em {matching}
          </button>
        </>
      }
    >
      <p className="sfo-hint" style={{ margin: '0 0 10px' }}>
        Regra: <strong>{rule.name || 'Nova regra'}</strong>. As alterações vão direto para o Trello e podem ser
        desfeitas no histórico de execuções.
      </p>
      {items.length > 0 && (
        <ul className="sfo-preview-list">
          {items.map((item) => (
            <li key={item.cardId} className="sfo-preview-item">
              <div className="sfo-preview-item__head">
                <strong>{item.cardName || item.cardId}</strong>
                {item.listName && <span className="sfo-preview-item__list">{item.listName}</span>}
              </div>
              <div className="sfo-preview-item__changes">
                {item.changes.length > 0 ? item.changes.join(' · ') : 'Sem alteração textual prevista'}
              </div>
            </li>
          ))}
        </ul>
      )}
      {matching > items.length && (
        <p className="sfo-hint" style={{ margin: '8px 0 0' }}>
          Exibindo os primeiros {items.length} de {matching} cartões afetados.
        </p>
      )}
    </Modal>
  );
}
