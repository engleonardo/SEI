import { useState } from 'react';
import type { ChecklistTemplate } from '../../../core/storage/checklist-templates';
import { callRpc, errorMessage } from '../../../core/messaging/client';
import { Icon } from '../../../ui/icons';
import { ConfirmDialog } from '../../../ui/components/Modal';
import { Spinner, type Notice } from './shared';

export interface ChecklistTemplatesManagerProps {
  templates: ChecklistTemplate[];
  onChanged: (templates: ChecklistTemplate[]) => void;
  notify: (notice: Notice) => void;
}

export function ChecklistTemplatesManager({
  templates,
  onChanged,
  notify,
}: ChecklistTemplatesManagerProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [items, setItems] = useState('');
  const [busy, setBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ChecklistTemplate | null>(null);

  const openNew = () => {
    setCreating(true);
    setEditingId(null);
    setName('');
    setItems('');
  };

  const openEdit = (template: ChecklistTemplate) => {
    setCreating(false);
    setEditingId(template.id);
    setName(template.name);
    setItems(template.items.join('\n'));
  };

  const closeForm = () => {
    setCreating(false);
    setEditingId(null);
    setName('');
    setItems('');
  };

  const save = async () => {
    const value = name.trim();
    const lines = items
      .split('\n')
      .map((item) => item.trim())
      .filter(Boolean);
    if (!value || lines.length === 0) {
      notify({ kind: 'error', text: 'Informe o nome e pelo menos um item por linha.' });
      return;
    }
    setBusy(true);
    try {
      const next = await callRpc('checklists:template-save', {
        id: editingId ?? undefined,
        name: value,
        items: lines,
      });
      onChanged(next);
      notify({ kind: 'success', text: 'Modelo de checklist salvo.' });
      closeForm();
    } catch (cause) {
      notify({ kind: 'error', text: errorMessage(cause) });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      const next = await callRpc('checklists:template-delete', { id: deleteTarget.id });
      onChanged(next);
      setDeleteTarget(null);
      notify({ kind: 'success', text: 'Modelo de checklist removido.' });
    } catch (cause) {
      notify({ kind: 'error', text: errorMessage(cause) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sfo-templates">
      <div className="sfo-templates__head">
        <span className="sfo-hint">
          Os modelos ficam salvos nesta conta e são usados pela ação “Aplicar modelo de checklist”.
        </span>
        <button type="button" className="sfo-btn sfo-btn--sm sfo-btn--primary" onClick={openNew}>
          <Icon name="plus" size={13} />
          Novo modelo
        </button>
      </div>

      {(creating || editingId) && (
        <div className="sfo-templates__form">
          <label className="sfo-field">
            <span>Nome do modelo</span>
            <input
              className="sfo-input"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Ex.: Análise inicial"
              disabled={busy}
            />
          </label>
          <label className="sfo-field">
            <span>Itens (um por linha)</span>
            <textarea
              className="sfo-input"
              value={items}
              onChange={(event) => setItems(event.target.value)}
              rows={5}
              placeholder={'Ler os autos\nConferir documentos\nRegistrar andamento'}
              disabled={busy}
            />
          </label>
          <div className="sfo-actions">
            <button
              type="button"
              className="sfo-btn sfo-btn--sm sfo-btn--primary"
              onClick={() => void save()}
              disabled={busy}
            >
              {busy ? <Spinner /> : <Icon name="check" size={13} />}
              Salvar modelo
            </button>
            <button type="button" className="sfo-btn sfo-btn--sm" onClick={closeForm} disabled={busy}>
              Cancelar
            </button>
          </div>
        </div>
      )}

      {templates.length === 0 ? (
        <p className="sfo-hint">Nenhum modelo salvo ainda.</p>
      ) : (
        <div className="sfo-templates__list">
          {templates.map((template) => (
            <div key={template.id} className="sfo-templates__item">
              <div className="sfo-templates__info">
                <strong>{template.name}</strong>
                <span className="sfo-hint">
                  {template.items.length} {template.items.length === 1 ? 'item' : 'itens'}
                </span>
                <span className="sfo-templates__preview" title={template.items.join(' · ')}>
                  {template.items.join(' · ')}
                </span>
              </div>
              <div className="sfo-templates__actions">
                <button
                  type="button"
                  className="sfo-icon-btn"
                  onClick={() => openEdit(template)}
                  disabled={busy}
                  aria-label={`Editar modelo ${template.name}`}
                  title="Editar modelo"
                >
                  <Icon name="edit" size={13} />
                </button>
                <button
                  type="button"
                  className="sfo-icon-btn sfo-icon-btn--danger"
                  onClick={() => setDeleteTarget(template)}
                  disabled={busy}
                  aria-label={`Remover modelo ${template.name}`}
                  title="Remover modelo"
                >
                  <Icon name="trash" size={13} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Remover modelo de checklist"
          message={`Remover “${deleteTarget.name}”? Regras que usam este modelo ficarão sem ele.`}
          confirmLabel="Remover"
          tone="danger"
          busy={busy}
          onConfirm={() => void remove()}
          onClose={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
