import { useEffect, useId, useRef, useState } from 'react';
import type { TrelloLabel } from '../../../../core/domain/types';
import { Icon } from '../../../../ui/icons';
import {
  TRELLO_LABEL_COLORS,
  labelColorHex,
  labelTextColor,
} from '../../../../ui/utils';

export interface LabelMultiSelectProps {
  labels: TrelloLabel[];
  selectedIds: string[];
  onChange: (ids: string[]) => void;
  onCreate?: (name: string, color: string) => Promise<TrelloLabel | null>;
  disabled?: boolean;
  multiple?: boolean;
  placeholder?: string;
  ariaLabel?: string;
}

function labelTitle(label: TrelloLabel): string {
  return label.name || label.color || 'Etiqueta';
}

export function LabelMultiSelect({
  labels,
  selectedIds,
  onChange,
  onCreate,
  disabled = false,
  multiple = true,
  placeholder = 'Nenhuma etiqueta',
  ariaLabel = 'Etiquetas',
}: LabelMultiSelectProps) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const groupName = useId();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [color, setColor] = useState<string>('blue');
  const [busy, setBusy] = useState(false);
  const selected = new Set(selectedIds);
  const selectedLabels = labels.filter((label) => selected.has(label.id));

  useEffect(() => {
    const closeOnOutside = (event: PointerEvent) => {
      const details = detailsRef.current;
      if (!details?.open) return;
      const target = event.target;
      if (target instanceof Node && !details.contains(target)) {
        details.removeAttribute('open');
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') detailsRef.current?.removeAttribute('open');
    };
    document.addEventListener('pointerdown', closeOnOutside, true);
    document.addEventListener('keydown', closeOnEscape, true);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutside, true);
      document.removeEventListener('keydown', closeOnEscape, true);
    };
  }, []);

  const commit = (ids: string[]) => {
    onChange(multiple ? ids : ids.slice(0, 1));
    if (!multiple) detailsRef.current?.removeAttribute('open');
  };

  const toggle = (label: TrelloLabel) => {
    if (disabled) return;
    if (!multiple) {
      commit([label.id]);
      return;
    }
    commit(
      selected.has(label.id)
        ? selectedIds.filter((id) => id !== label.id)
        : [...selectedIds, label.id],
    );
  };

  const create = async () => {
    const value = name.trim();
    if (!onCreate || !value || busy) return;
    setBusy(true);
    try {
      const created = await onCreate(value, color);
      if (created) {
        commit(multiple ? [...selectedIds, created.id] : [created.id]);
        setName('');
        setCreating(false);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <details ref={detailsRef} className="sfo-label-picker">
      <summary aria-label={ariaLabel}>
        <span className="sfo-label-picker__value">
          {selectedLabels.length === 0 ? (
            <span className="sfo-label-picker__placeholder">{placeholder}</span>
          ) : (
            selectedLabels.slice(0, 3).map((label) => (
              <span
                key={label.id}
                className="sfo-label-picker__chip"
                style={{
                  backgroundColor: labelColorHex(label.color),
                  color: labelTextColor(label.color),
                }}
              >
                {labelTitle(label)}
              </span>
            ))
          )}
          {selectedLabels.length > 3 && (
            <span className="sfo-label-picker__more">+{selectedLabels.length - 3}</span>
          )}
        </span>
        <Icon name="chevronDown" size={13} />
      </summary>

      <div className="sfo-label-picker__panel">
        {selectedIds.length > 0 && (
          <div className="sfo-label-picker__clear">
            <button
              type="button"
              className="sfo-btn sfo-btn--sm"
              onClick={() => commit([])}
              disabled={disabled}
            >
              Limpar seleção
            </button>
          </div>
        )}
        {labels.length === 0 ? (
          <span className="sfo-hint">
            {disabled ? 'Escolha o quadro para listar as etiquetas.' : 'Nenhuma etiqueta neste quadro.'}
          </span>
        ) : (
          <div className="sfo-label-picker__options">
            {labels.map((label) => (
              <label key={label.id} className="sfo-label-picker__option">
                <input
                  type={multiple ? 'checkbox' : 'radio'}
                  checked={selected.has(label.id)}
                  onChange={() => toggle(label)}
                  disabled={disabled}
                  name={multiple ? undefined : groupName}
                />
                <span
                  className="sfo-label-picker__swatch"
                  style={{ backgroundColor: labelColorHex(label.color) }}
                />
                <span>{labelTitle(label)}</span>
              </label>
            ))}
          </div>
        )}

        {onCreate && (
          <div className="sfo-label-picker__create">
            {creating ? (
              <>
                <input
                  className="sfo-input"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Nome da nova etiqueta"
                  disabled={busy}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void create();
                    }
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      setCreating(false);
                    }
                  }}
                />
                <select
                  className="sfo-select"
                  value={color}
                  onChange={(event) => setColor(event.target.value)}
                  disabled={busy}
                  aria-label="Cor da nova etiqueta"
                >
                  {TRELLO_LABEL_COLORS.map((option) => (
                    <option key={option} value={option}>
                      {option.replace(/_/g, ' ')}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="sfo-btn sfo-btn--sm sfo-btn--primary"
                  onClick={() => void create()}
                  disabled={busy || !name.trim()}
                >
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
              </>
            ) : (
              <button
                type="button"
                className="sfo-btn sfo-btn--sm"
                onClick={() => setCreating(true)}
                disabled={disabled}
              >
                <Icon name="plus" size={13} />
                Criar etiqueta
              </button>
            )}
          </div>
        )}
      </div>
    </details>
  );
}
