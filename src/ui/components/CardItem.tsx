import { useEffect, useRef, useState, type CSSProperties, type FocusEvent } from 'react';
import type { CardPatch, TrelloCard } from '../../core/domain/types';
import { callRpc, errorCode, errorMessage } from '../../core/messaging/client';
import { copyTextToClipboard } from '../clipboard';
import { Icon } from '../icons';
import { showToast } from '../toast';
import { useBoardColors } from '../board-colors';
import { classNames, formatDue, isOverdue, labelColorHex, labelTextColor, locationLabel } from '../utils';
import { CardDescription } from './CardDescription';
import { DescriptionEditor } from './DescriptionEditor';
import { ConfirmDialog } from './Modal';
import { InlineLocationPicker } from './InlineLocationPicker';
import { ChecklistDialog } from './dialogs/ChecklistDialog';
import { AttachmentsDialog } from './dialogs/AttachmentsDialog';
import { ShareDialog } from './dialogs/ShareDialog';
import { DeleteCardDialog } from './dialogs/DeleteCardDialog';
import { DueDialog } from './dialogs/DueDialog';
import { LabelsDialog } from './dialogs/LabelsDialog';

export interface CardItemProps {
  card: TrelloCard;
  processNumber: string;
  showProcessMeta?: boolean;
  showLocation?: boolean;
  compact?: boolean;
  highlight?: boolean;
  activeLabels?: string[];
  pinned?: boolean;
  onTogglePin?: (cardId: string) => void;
  descriptionExpanded?: boolean;
  /** Mostra desvincular/excluir no início do rodapé, menores e discretos. */
  dangerStart?: boolean;
  onToggleLabel?: (labelId: string) => void;
  onChanged: (card: TrelloCard) => void;
  onRemoved: (cardId: string) => void;
}

type DialogKind = 'due' | 'labels' | 'checklist' | 'attachments' | 'share' | null;

export function CardItem({
  card,
  processNumber,
  showProcessMeta = true,
  showLocation = true,
  compact = false,
  highlight = false,
  activeLabels,
  pinned = false,
  onTogglePin,
  descriptionExpanded = false,
  dangerStart = false,
  onToggleLabel,
  onChanged,
  onRemoved,
}: CardItemProps) {
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [busy, setBusy] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(card.name);
  const [editingDesc, setEditingDesc] = useState(false);
  const [descDraft, setDescDraft] = useState(card.description);
  const descDraftRef = useRef(card.description);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const [locationOpen, setLocationOpen] = useState(false);
  const [viewExpanded, setViewExpanded] = useState(descriptionExpanded);
  const [copiedProcess, setCopiedProcess] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const copyProcess = async () => {
    if (!processNumber) return;
    const ok = await copyTextToClipboard(processNumber);
    if (!ok) {
      showToast('Não foi possível copiar o número do processo.', 'error');
      return;
    }
    setCopiedProcess(true);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopiedProcess(false);
    }, 1500);
    showToast(`Número copiado: ${processNumber}`, 'success');
  };
  const boardColors = useBoardColors();
  const boardColor =
    boardColors.onCards ? (boardColors.colors[card.idBoard || ''] ?? null) : null;

  const due = formatDue(card.due, card.dueComplete);
  const overdue = isOverdue(card);

  const update = async (patch: CardPatch) => {
    setBusy(true);
    try {
      const updated = await callRpc('trello:update-card', { cardId: card.id, patch });
      onChanged(updated);
      return true;
    } catch (cause) {
      showToast(errorMessage(cause), 'error');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const saveName = async () => {
    const next = nameDraft.trim();
    if (!next) {
      showToast('O nome do cartão não pode ficar vazio.', 'error');
      return;
    }
    if (next === card.name) {
      setEditingName(false);
      return;
    }
    if (await update({ name: next })) {
      setEditingName(false);
      showToast('Nome atualizado.', 'success');
    }
  };

  const saveDescription = async () => {
    const next = descDraftRef.current;
    if (next === card.description) {
      setEditingDesc(false);
      return;
    }
    if (await update({ description: next })) {
      setEditingDesc(false);
      showToast('Descrição atualizada.', 'success');
    }
  };

  const handleNameBlur = () => {
    if (!nameDraft.trim()) {
      setNameDraft(card.name);
      setEditingName(false);
      return;
    }
    void saveName();
  };

  const handleDescriptionBlur = (event: FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null;
    if (next && event.currentTarget.contains(next)) return;
    void saveDescription();
  };

  const refresh = async () => {
    setBusy(true);
    try {
      const updated = await callRpc('trello:card', { cardId: card.id, fresh: true });
      onChanged(updated);
    } catch (cause) {
      if (errorCode(cause) === 'not_found') {
        onRemoved(card.id);
        showToast('O cartão não existe mais no Trello.', 'error');
      } else {
        showToast(errorMessage(cause), 'error');
      }
    } finally {
      setBusy(false);
    }
  };

  const toggleComplete = async () => {
    const next = !card.dueComplete;
    // Preserva o prazo original: concluir não deve apagar a data do cartão.
    if (await update({ dueComplete: next })) {
      showToast(next ? 'Cartão concluído.' : 'Cartão reaberto.', 'success');
    }
  };

  const unlink = async () => {
    if (!processNumber) return;
    setBusy(true);
    try {
      const updated = await callRpc('trello:unlink-card', {
        cardId: card.id,
        processNumber,
      });
      setConfirmUnlink(false);
      if (updated.links.length > 0) onChanged(updated);
      else onRemoved(card.id);
      showToast('Cartão desvinculado deste processo.', 'success');
    } catch (cause) {
      showToast(errorMessage(cause), 'error');
    } finally {
      setBusy(false);
    }
  };

  const actionLabel = (label: string) => (compact ? undefined : label);

  return (
    <>
      <div
        className={classNames(
          'sf-card',
          compact && 'sf-card--compact',
          overdue && 'sf-card--overdue',
          card.dueComplete && 'sf-card--done',
          highlight && 'sf-card--highlight',
          boardColor && 'sf-card--board-color',
        )}
        style={
          boardColor
            ? ({ '--sf-board-color': boardColor } as CSSProperties)
            : undefined
        }
      >
        {busy && (
          <div className="sf-card__loading" aria-live="polite">
            <span className="sf-spinner" />
          </div>
        )}

        <div className="sf-card__body">
          <div className="sf-card__head">
            <div style={{ flex: 1, minWidth: 0 }}>
              {editingName ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <input
                    className="sf-input"
                    value={nameDraft}
                    onChange={(event) => setNameDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        void saveName();
                      }
                      if (event.key === 'Escape') {
                        event.preventDefault();
                        setNameDraft(card.name);
                        setEditingName(false);
                      }
                    }}
                    onBlur={handleNameBlur}
                    autoFocus
                    disabled={busy}
                    aria-label="Nome do cartão"
                  />
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="sf-btn sf-btn--primary sf-btn--sm"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => void saveName()}
                      disabled={busy}
                    >
                      Salvar
                    </button>
                    <button
                      type="button"
                      className="sf-btn sf-btn--sm"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        setNameDraft(card.name);
                        setEditingName(false);
                      }}
                      disabled={busy}
                    >
                      Cancelar
                    </button>
                  </div>
                </div>
              ) : (
                <div className="sf-card__title-row">
                  <button
                    type="button"
                    className="sf-card__title-button"
                    onClick={() => {
                      setNameDraft(card.name);
                      setEditingName(true);
                    }}
                    title="Editar nome"
                    aria-label="Editar nome"
                  >
                    <h3 className="sf-card__title">{card.name}</h3>
                  </button>
                  {highlight && <span className="sf-card__status">Atualizado</span>}
                </div>
              )}
            </div>

            <div className="sf-card__actions">
              <button
                type="button"
                className="sf-icon-btn"
                onClick={() => void refresh()}
                disabled={busy}
                aria-label="Atualizar cartão"
                title="Atualizar cartão"
              >
                <Icon name="refresh" size={15} />
              </button>
              <a
                className="sf-icon-btn"
                href={card.shortUrl}
                target="_blank"
                rel="noreferrer"
                aria-label="Abrir no Trello"
                title="Abrir no Trello"
              >
                <Icon name="external" size={15} />
              </a>
            </div>
          </div>

          <div className="sf-card__labels">
            {card.labels.map((label) => {
              const name = label.name || label.color || 'Etiqueta';
              const active = Boolean(activeLabels?.includes(label.id));
              const chipStyle = {
                backgroundColor: labelColorHex(label.color),
                color: labelTextColor(label.color),
              };

              return onToggleLabel ? (
                <button
                  key={label.id}
                  type="button"
                  className={classNames(
                    'sf-label-chip',
                    'sf-label-chip--button',
                    active && 'sf-label-chip--active',
                  )}
                  style={chipStyle}
                  onClick={() => onToggleLabel(label.id)}
                  aria-pressed={active}
                  title={`Filtrar por ${name}`}
                >
                  {name}
                </button>
              ) : (
                <span key={label.id} className="sf-label-chip" style={chipStyle} title={name}>
                  {name}
                </span>
              );
            })}
            <button
              type="button"
              className="sf-label-chip sf-label-chip--add"
              onClick={() => setDialog('labels')}
              aria-label="Editar etiquetas"
              title="Editar etiquetas"
            >
              <Icon name="tag" size={11} />
            </button>
          </div>

          {editingDesc ? (
            <div style={{ marginTop: 8 }} onBlur={handleDescriptionBlur}>
              <DescriptionEditor
                value={descDraft}
                onChange={(value) => {
                  setDescDraft(value);
                  descDraftRef.current = value;
                }}
                disabled={busy}
                autoFocus
                placeholder="Escreva a descrição…"
                ariaLabel="Descrição do cartão"
              />
              <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                <button
                  type="button"
                  className="sf-btn sf-btn--primary sf-btn--sm"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => void saveDescription()}
                  disabled={busy}
                >
                  Salvar
                </button>
                <button
                  type="button"
                  className="sf-btn sf-btn--sm"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    descDraftRef.current = card.description;
                    setDescDraft(card.description);
                    setEditingDesc(false);
                  }}
                  disabled={busy}
                >
                  Cancelar
                </button>
              </div>
            </div>
          ) : card.description ? (
            <div
              className="sf-card__desc sf-card__desc-view"
              role="button"
              tabIndex={0}
              onClick={(event) => {
                if ((event.target as HTMLElement).closest('a')) return;
                descDraftRef.current = card.description;
                setDescDraft(card.description);
                setEditingDesc(true);
              }}
              onKeyDown={(event) => {
                if ((event.target as HTMLElement).closest('a')) return;
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                descDraftRef.current = card.description;
                setDescDraft(card.description);
                setEditingDesc(true);
              }}
              title="Editar descrição"
            >
              <CardDescription
                text={card.description}
                compact={!viewExpanded}
                className={viewExpanded ? 'sf-markdown--roomy' : undefined}
              />
            </div>
          ) : (
            <button
              type="button"
              className="sf-card__empty-desc"
              onClick={() => {
                setDescDraft('');
                setEditingDesc(true);
              }}
            >
              <Icon name="edit" size={12} />
              Adicionar descrição
            </button>
          )}

          {card.hasChecklist && (
            <button
              type="button"
              className="sf-card__checklist"
              onClick={() => setDialog('checklist')}
              title="Abrir checklist"
            >
              <Icon name="checklist" size={12} />
              <span>
                Checklist
                {card.checklistItems
                  ? ` · ${card.checklistChecked ?? 0}/${card.checklistItems}`
                  : ''}
              </span>
            </button>
          )}

          {card.description &&
            (viewExpanded || card.description.length > 90 || card.description.includes('\n')) && (
              <div className="sf-card__expand-row">
                <button
                  type="button"
                  className={classNames(
                    'sf-card__expand',
                    viewExpanded && 'sf-card__expand--on',
                  )}
                  onClick={() => setViewExpanded((current) => !current)}
                  aria-expanded={viewExpanded}
                  aria-label={viewExpanded ? 'Recolher descrição' : 'Expandir descrição'}
                  title={viewExpanded ? 'Recolher descrição' : 'Expandir descrição'}
                >
                  <Icon name="more" size={14} />
                </button>
              </div>
            )}

          <div className="sf-card__meta">
            {card.dueComplete && !card.due && <span className="sf-chip sf-chip--success">Concluído</span>}
            {due && (
              <button
                type="button"
                className={classNames('sf-chip', due.tone !== 'neutral' && `sf-chip--${due.tone}`)}
                onClick={() => setDialog('due')}
                title="Editar prazo"
                style={{ cursor: 'pointer' }}
              >
                <Icon name="calendar" size={11} />
                {due.label}
              </button>
            )}
            <span className="sf-card__process-group">
              {showProcessMeta && processNumber && (
                <>
                  <button
                    type="button"
                    className={classNames(
                      'sf-card__copy-process',
                      copiedProcess && 'sf-card__copy-process--copied',
                    )}
                    onClick={() => void copyProcess()}
                    title={copiedProcess ? 'Copiado!' : 'Copiar número do processo'}
                    aria-label={`Copiar número do processo ${processNumber}`}
                  >
                    <Icon name={copiedProcess ? 'check' : 'copy'} size={11} />
                  </button>
                  <span className="sf-card__meta-item" title="Processo vinculado">
                    {processNumber}
                  </span>
                </>
              )}
              {onTogglePin && (
                <button
                  type="button"
                  className={classNames(
                    'sf-icon-btn',
                    'sf-card__pin-inline',
                    pinned && 'sf-icon-btn--pinned',
                  )}
                  onClick={() => onTogglePin(card.id)}
                  aria-pressed={pinned}
                  aria-label={pinned ? 'Desafixar cartão' : 'Fixar cartão no topo'}
                  title={pinned ? 'Desafixar cartão' : 'Fixar cartão no topo'}
                >
                  <Icon name="pin" size={14} />
                </button>
              )}
            </span>
            {card.links.length > 1 && (
              <span className="sf-chip sf-chip--accent" title={card.links.join(', ')}>
                <Icon name="link" size={11} />
                {card.links.length} processos
              </span>
            )}
          </div>

          {locationOpen && (
            <InlineLocationPicker card={card} onClose={() => setLocationOpen(false)} onChanged={onChanged} />
          )}
        </div>

        {showLocation && (
          <button
            type="button"
            className="sf-card__path"
            onClick={() => setLocationOpen((current) => !current)}
            title="Mover cartão"
          >
            <Icon name="board" size={11} />
            <span>{locationLabel(card)}</span>
          </button>
        )}

        <div
          className={classNames(
            'sf-card__footer',
            dangerStart && 'sf-card__footer--danger-start',
          )}
        >
          <div className="sf-card__footer-actions">
            <button
              type="button"
              className="sf-btn sf-btn--ghost sf-btn--sm"
              onClick={() => setLocationOpen((current) => !current)}
              disabled={busy}
              aria-label="Mover cartão"
              title="Mover cartão"
            >
              <Icon name="board" size={14} />
              {actionLabel('Mover')}
            </button>
            <button
              type="button"
              className="sf-btn sf-btn--ghost sf-btn--sm"
              onClick={() => setDialog('share')}
              disabled={busy}
              aria-label="Clonar ou compartilhar"
              title="Clonar ou compartilhar"
            >
              <Icon name="copy" size={14} />
              {actionLabel('Clonar')}
            </button>
            <button
              type="button"
              className="sf-btn sf-btn--ghost sf-btn--sm"
              onClick={() => setDialog('labels')}
              disabled={busy}
              aria-label="Etiquetas"
              title="Etiquetas"
            >
              <Icon name="tag" size={14} />
              {actionLabel('Etiquetas')}
            </button>
            <button
              type="button"
              className="sf-btn sf-btn--ghost sf-btn--sm"
              onClick={() => setDialog('checklist')}
              disabled={busy}
              aria-label="Checklist"
              title="Checklist"
            >
              <Icon name="checklist" size={14} />
              {actionLabel('Checklist')}
            </button>
            <button
              type="button"
              className={classNames(
                'sf-btn sf-btn--ghost sf-btn--sm',
                Boolean(card.attachmentCount) && 'sf-btn--attached',
              )}
              onClick={() => setDialog('attachments')}
              disabled={busy}
              aria-label="Anexos"
              title={card.attachmentCount ? `Anexos (${card.attachmentCount})` : 'Anexos'}
            >
              <Icon name="paperclip" size={14} />
              {actionLabel('Anexos')}
            </button>
            <button
              type="button"
              className="sf-btn sf-btn--ghost sf-btn--sm"
              onClick={() => setDialog('due')}
              disabled={busy}
              aria-label="Prazo"
              title="Prazo"
            >
              <Icon name="calendar" size={14} />
              {actionLabel('Prazo')}
            </button>
            <button
              type="button"
              className={classNames(
                'sf-btn sf-btn--ghost sf-btn--sm',
                !card.dueComplete && 'sf-card__complete',
              )}
              onClick={() => void toggleComplete()}
              disabled={busy}
              aria-label={card.dueComplete ? 'Reabrir cartão' : 'Concluir cartão'}
              title={card.dueComplete ? 'Reabrir cartão' : 'Concluir cartão'}
            >
              <Icon name={card.dueComplete ? 'refresh' : 'check'} size={14} />
              {actionLabel(card.dueComplete ? 'Reabrir' : 'Concluir')}
            </button>
          </div>

          {!dangerStart && (
            <div className="sf-card__footer-side">
              {processNumber && (
                <button
                  type="button"
                  className="sf-icon-btn"
                  onClick={() => setConfirmUnlink(true)}
                  disabled={busy}
                  aria-label="Desvincular deste processo"
                  title="Desvincular deste processo"
                >
                  <Icon name="unlink" size={15} />
                </button>
              )}
              <button
                type="button"
                className="sf-icon-btn sf-icon-btn--danger"
                onClick={() => setConfirmDelete(true)}
                disabled={busy}
                aria-label="Excluir cartão"
                title="Excluir cartão"
              >
                <Icon name="trash" size={15} />
              </button>
            </div>
          )}

          {dangerStart && (
            <div className="sf-card__footer-danger-row">
              {processNumber && (
                <button
                  type="button"
                  className="sf-icon-btn sf-card__footer-danger"
                  onClick={() => setConfirmUnlink(true)}
                  disabled={busy}
                  aria-label="Desvincular deste processo"
                  title="Desvincular deste processo"
                >
                  <Icon name="unlink" size={12} />
                </button>
              )}
              <button
                type="button"
                className="sf-icon-btn sf-icon-btn--danger sf-card__footer-danger"
                onClick={() => setConfirmDelete(true)}
                disabled={busy}
                aria-label="Excluir cartão"
                title="Excluir cartão"
              >
                <Icon name="trash" size={12} />
              </button>
            </div>
          )}
        </div>
      </div>

      {dialog === 'due' && <DueDialog card={card} onClose={() => setDialog(null)} onChanged={onChanged} />}
      {dialog === 'labels' && (
        <LabelsDialog card={card} onClose={() => setDialog(null)} onChanged={onChanged} />
      )}
      {dialog === 'checklist' && (
        <ChecklistDialog card={card} onClose={() => setDialog(null)} onChanged={onChanged} />
      )}
      {dialog === 'attachments' && (
        <AttachmentsDialog card={card} onClose={() => setDialog(null)} onChanged={onChanged} />
      )}
      {dialog === 'share' && <ShareDialog card={card} onClose={() => setDialog(null)} />}
      {confirmUnlink && processNumber && (
        <ConfirmDialog
          title="Desvincular cartão"
          message={`O cartão continuará no Trello, mas deixará de aparecer no processo ${processNumber}.`}
          confirmLabel="Desvincular"
          tone="danger"
          busy={busy}
          onConfirm={() => void unlink()}
          onClose={() => setConfirmUnlink(false)}
        />
      )}

      {confirmDelete && (
        <DeleteCardDialog
          card={card}
          onClose={() => setConfirmDelete(false)}
          onDeleted={(ids) => {
            for (const id of ids) onRemoved(id);
          }}
        />
      )}
    </>
  );
}
