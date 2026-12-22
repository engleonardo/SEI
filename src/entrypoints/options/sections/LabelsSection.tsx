import { useCallback, useEffect, useState } from 'react';
import type { Settings, TrelloBoard, TrelloLabel } from '../../../core/domain/types';
import { callRpc, errorMessage } from '../../../core/messaging/client';
import { Icon } from '../../../ui/icons';
import { ConfirmDialog } from '../../../ui/components/Modal';
import { labelColorHex, labelTextColor, TRELLO_LABEL_COLORS } from '../../../ui/utils';
import { SectionCard, Spinner, type Notice } from './shared';


function LabelColorPicker({
  value,
  onChange,
  label,
  allowNone = false,
}: {
  value: string;
  onChange: (color: string) => void;
  label: string;
  allowNone?: boolean;
}) {
  const options = allowNone ? ['', ...TRELLO_LABEL_COLORS] : TRELLO_LABEL_COLORS;
  return (
    <div className="sfo-label-colors" role="group" aria-label={label}>
      {options.map((color) => (
        <button
          key={color || 'none'}
          type="button"
          className={`sfo-label-color${value === color ? ' is-active' : ''}`}
          style={{ background: color ? labelColorHex(color) : 'transparent' }}
          title={color ? color.replace(/_/g, ' ') : 'Sem cor'}
          aria-label={color ? color.replace(/_/g, ' ') : 'Sem cor'}
          aria-pressed={value === color}
          onClick={() => onChange(color)}
        >
          {!color && <Icon name="close" size={10} />}
        </button>
      ))}
    </div>
  );
}

interface LabelDraft {
  name: string;
  color: string;
}

export function LabelsSection({
  settings,
  boards,
  connected,
  notify,
}: {
  settings: Settings;
  boards: TrelloBoard[];
  connected: boolean;
  notify: (notice: Notice) => void;
}) {
  const [boardId, setBoardId] = useState(
    settings.defaultBoardId || boards[0]?.id || '',
  );
  const [labels, setLabels] = useState<TrelloLabel[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<LabelDraft>({ name: '', color: '' });
  const [creating, setCreating] = useState(false);
  const [newDraft, setNewDraft] = useState<LabelDraft>({ name: '', color: 'blue' });
  const [deleteTarget, setDeleteTarget] = useState<TrelloLabel | null>(null);

  useEffect(() => {
    const first = boards[0];
    if (!boardId && first) setBoardId(first.id);
  }, [boardId, boards]);

  const loadLabels = useCallback(async (id: string) => {
    if (!id || !connected) {
      setLabels([]);
      return;
    }
    setLoading(true);
    try {
      const value = await callRpc('trello:board-labels', { boardId: id, fresh: true });
      setLabels(value);
    } catch (cause) {
      notify({ kind: 'error', text: errorMessage(cause) });
    } finally {
      setLoading(false);
    }
  }, [connected, notify]);

  useEffect(() => {
    setEditingId(null);
    setCreating(false);
    void loadLabels(boardId);
  }, [boardId, loadLabels]);

  const startEdit = (label: TrelloLabel) => {
    setCreating(false);
    setEditingId(label.id);
    setDraft({ name: label.name || '', color: label.color || '' });
  };

  const saveEdit = async () => {
    if (!editingId) return;
    setBusy(true);
    try {
      const updated = await callRpc('trello:update-label', {
        boardId,
        labelId: editingId,
        name: draft.name,
        // Etiqueta sem cor continua sem cor ao renomear: só envia cor se houver uma escolhida.
        ...(draft.color ? { color: draft.color } : {}),
      });
      setLabels((previous) =>
        previous.map((item) => (item.id === editingId ? updated : item)),
      );
      setEditingId(null);
      notify({ kind: 'success', text: 'Etiqueta atualizada no Trello.' });
    } catch (cause) {
      notify({ kind: 'error', text: errorMessage(cause) });
    } finally {
      setBusy(false);
    }
  };

  const createLabel = async () => {
    if (!newDraft.name.trim()) {
      notify({ kind: 'error', text: 'Informe o nome da nova etiqueta.' });
      return;
    }
    setBusy(true);
    try {
      const created = await callRpc('trello:create-label', {
        boardId,
        name: newDraft.name,
        color: newDraft.color || 'blue',
      });
      setLabels((previous) => [...previous, created]);
      setNewDraft({ name: '', color: 'blue' });
      setCreating(false);
      notify({ kind: 'success', text: 'Etiqueta criada no Trello.' });
    } catch (cause) {
      notify({ kind: 'error', text: errorMessage(cause) });
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await callRpc('trello:delete-label', { boardId, labelId: deleteTarget.id });
      setLabels((previous) => previous.filter((item) => item.id !== deleteTarget.id));
      setDeleteTarget(null);
      notify({ kind: 'success', text: 'Etiqueta excluída do Trello.' });
    } catch (cause) {
      notify({ kind: 'error', text: errorMessage(cause) });
    } finally {
      setBusy(false);
    }
  };

  const previewChip = (label: LabelDraft) => (
    <span
      className="sfo-label-chip"
      style={{
        backgroundColor: labelColorHex(label.color || 'null'),
        color: labelTextColor(label.color || 'null'),
      }}
    >
      {label.name || 'Sem nome'}
    </span>
  );

  return (
    <SectionCard
      title="Etiquetas do quadro"
      subtitle="Crie, renomeie, mude a cor ou exclua as etiquetas reais do Trello."
      icon="tag"
      footer={
        <span className="sfo-hint">
          As alterações vão direto para o quadro escolhido no Trello e aparecem também no seletor de
          etiquetas das regras e dos cartões.
        </span>
      }
    >
      {!connected ? (
        <p className="sfo-hint" style={{ margin: 0 }}>
          Conecte o Trello para editar as etiquetas dos quadros.
        </p>
      ) : boards.length === 0 ? (
        <p className="sfo-hint" style={{ margin: 0 }}>
          Nenhum quadro carregado ainda. Atualize os quadros em Conexão.
        </p>
      ) : (
        <>
          <div className="sfo-field">
            <label htmlFor="sfo-labels-board">Quadro</label>
            <select
              id="sfo-labels-board"
              className="sfo-select"
              value={boardId}
              onChange={(event) => setBoardId(event.target.value)}
            >
              {boards.map((board) => (
                <option key={board.id} value={board.id}>
                  {board.name}
                </option>
              ))}
            </select>
          </div>

          {loading ? (
            <p className="sfo-hint" style={{ margin: 0 }}>
              <Spinner /> Carregando etiquetas…
            </p>
          ) : (
            <div className="sfo-label-editor">
              {labels.length === 0 && (
                <p className="sfo-hint" style={{ margin: 0 }}>
                  Este quadro ainda não tem etiquetas.
                </p>
              )}
              {labels.map((label) => (
                <div key={label.id} className="sfo-label-row">
                  {editingId === label.id ? (
                    <>
                      <input
                        className="sfo-input"
                        value={draft.name}
                        aria-label={`Nome da etiqueta ${label.name || ''}`}
                        onChange={(event) =>
                          setDraft((previous) => ({ ...previous, name: event.target.value }))
                        }
                      />
                      <LabelColorPicker
                        value={draft.color}
                        label="Cor da etiqueta"
                        allowNone={!label.color}
                        onChange={(color) => setDraft((previous) => ({ ...previous, color }))}
                      />
                      {previewChip(draft)}
                      <button
                        type="button"
                        className="sfo-btn sfo-btn--sm sfo-btn--primary"
                        onClick={() => void saveEdit()}
                        disabled={busy}
                      >
                        {busy ? <Spinner /> : <Icon name="check" size={13} />}
                        Salvar
                      </button>
                      <button
                        type="button"
                        className="sfo-btn sfo-btn--sm"
                        onClick={() => setEditingId(null)}
                        disabled={busy}
                      >
                        Cancelar
                      </button>
                    </>
                  ) : (
                    <>
                      <span
                        className="sfo-label-row__swatch"
                        style={{ background: labelColorHex(label.color || 'null') }}
                        title={`Cor: ${(label.color || 'sem cor').replace(/_/g, ' ')}`}
                        aria-hidden="true"
                      />
                      {previewChip({ name: label.name, color: label.color || '' })}
                      <span style={{ flex: 1 }} />
                      <button
                        type="button"
                        className="sfo-icon-btn"
                        title="Editar etiqueta"
                        aria-label={`Editar etiqueta ${label.name || label.color || ''}`}
                        onClick={() => startEdit(label)}
                      >
                        <Icon name="edit" size={14} />
                      </button>
                      <button
                        type="button"
                        className="sfo-icon-btn sfo-icon-btn--danger"
                        title="Excluir etiqueta"
                        aria-label={`Excluir etiqueta ${label.name || label.color || ''}`}
                        onClick={() => setDeleteTarget(label)}
                      >
                        <Icon name="trash" size={14} />
                      </button>
                    </>
                  )}
                </div>
              ))}

              {creating ? (
                <div className="sfo-label-row sfo-label-row--new">
                  <input
                    className="sfo-input"
                    placeholder="Nome da nova etiqueta"
                    value={newDraft.name}
                    aria-label="Nome da nova etiqueta"
                    onChange={(event) =>
                      setNewDraft((previous) => ({ ...previous, name: event.target.value }))
                    }
                  />
                  <LabelColorPicker
                    value={newDraft.color}
                    label="Cor da nova etiqueta"
                    onChange={(color) => setNewDraft((previous) => ({ ...previous, color }))}
                  />
                  {previewChip(newDraft)}
                  <button
                    type="button"
                    className="sfo-btn sfo-btn--sm sfo-btn--primary"
                    onClick={() => void createLabel()}
                    disabled={busy}
                  >
                    {busy ? <Spinner /> : <Icon name="plus" size={13} />}
                    Criar
                  </button>
                  <button
                    type="button"
                    className="sfo-btn sfo-btn--sm"
                    onClick={() => setCreating(false)}
                    disabled={busy}
                  >
                    Cancelar
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="sfo-btn sfo-btn--sm"
                  onClick={() => {
                    setEditingId(null);
                    setCreating(true);
                  }}
                >
                  <Icon name="plus" size={13} />
                  Nova etiqueta
                </button>
              )}
            </div>
          )}
        </>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Excluir etiqueta"
          message={`Excluir a etiqueta “${deleteTarget.name || deleteTarget.color || 'sem nome'}”? Ela será removida dos cartões do quadro no Trello.`}
          confirmLabel="Excluir"
          tone="danger"
          busy={busy}
          onConfirm={() => void confirmDelete()}
          onClose={() => setDeleteTarget(null)}
        />
      )}
    </SectionCard>
  );
}
