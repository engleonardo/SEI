import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from '../../ui/icons';
import { classNames } from '../../ui/utils';

export interface BoardPickerOption {
  id: string;
  name: string;
}

export interface BoardPickerProps {
  boards: BoardPickerOption[];
  value: string;
  fallbackLabel?: string;
  boardColors?: Record<string, string>;
  onChange: (boardId: string) => void;
  onCreateBoard: (name: string) => Promise<void>;
}

/**
 * Seletor de quadros estilizado para respeitar os temas claro e escuro
 * (evita o menu nativo `<select>` sem contraste no modo escuro) e permitir
 * criar um novo quadro sem sair do painel.
 */
export function BoardPicker({
  boards,
  value,
  fallbackLabel,
  boardColors,
  onChange,
  onCreateBoard,
}: BoardPickerProps) {
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const selectedBoard = value ? boards.find((board) => board.id === value) : undefined;
  const currentLabel = !value
    ? 'Todos os quadros'
    : selectedBoard?.name ?? fallbackLabel ?? 'Quadro selecionado';
  const currentColor = value ? boardColors?.[value] : undefined;

  const options: BoardPickerOption[] = [
    { id: '', name: 'Todos os quadros' },
    ...boards,
    ...(value && !selectedBoard ? [{ id: value, name: currentLabel }] : []),
  ];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && event.target instanceof Node && !rootRef.current.contains(event.target)) {
        setOpen(false);
        setCreating(false);
        setNewName('');
      }
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        if (creating) {
          setCreating(false);
          setNewName('');
        } else {
          setOpen(false);
          triggerRef.current?.focus();
        }
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, creating]);

  useEffect(() => {
    if (creating) inputRef.current?.focus();
  }, [creating]);

  const selectOption = (boardId: string) => {
    onChange(boardId);
    setOpen(false);
    setCreating(false);
    setNewName('');
    triggerRef.current?.focus();
  };

  const toggleOpen = () => {
    if (open) {
      setOpen(false);
      setCreating(false);
      setNewName('');
      return;
    }
    const index = options.findIndex((option) => option.id === value);
    setActiveIndex(index >= 0 ? index : 0);
    setOpen(true);
  };

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) {
        const index = options.findIndex((option) => option.id === value);
        setActiveIndex(index >= 0 ? index : 0);
        setOpen(true);
      } else {
        setActiveIndex((current) => (current + 1) % options.length);
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        const index = options.findIndex((option) => option.id === value);
        setActiveIndex(index >= 0 ? index : options.length - 1);
        setOpen(true);
      } else {
        setActiveIndex((current) => (current - 1 + options.length) % options.length);
      }
    } else if (event.key === 'Enter' || event.key === ' ') {
      if (open && !creating) {
        event.preventDefault();
        const option = options[activeIndex];
        if (option) selectOption(option.id);
      }
    }
  };

  const submitCreate = async () => {
    const trimmed = newName.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await onCreateBoard(trimmed);
      setNewName('');
      setCreating(false);
      setOpen(false);
      triggerRef.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div ref={rootRef} className={classNames('sdo-board-picker', open && 'is-open')}>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-label="Quadro"
        aria-expanded={open}
        aria-haspopup="listbox"
        data-value={value}
        className="sdo-board-picker__trigger"
        title="Escolher o quadro exibido no painel"
        onClick={toggleOpen}
        onKeyDown={handleTriggerKeyDown}
      >
        <Icon name="board" size={15} />
        <span className="sdo-board-picker__label">Quadro</span>
        {currentColor && (
          <span
            className="sdo-board-picker__dot"
            style={{ background: currentColor }}
            aria-hidden="true"
          />
        )}
        <span className="sdo-board-picker__value">{currentLabel}</span>
        <Icon name="chevronDown" size={13} />
      </button>

      {open && (
        <div className="sdo-board-picker__menu" role="listbox" aria-label="Quadros disponíveis">
          <div className="sdo-board-picker__options">
            {options.map((option, index) => {
              const selected = option.id === value;
              const dotColor = option.id ? boardColors?.[option.id] : undefined;
              return (
                <button
                  key={option.id || '__all__'}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className={classNames(
                    'sdo-board-picker__option',
                    selected && 'is-active',
                    index === activeIndex && 'is-focused',
                  )}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => selectOption(option.id)}
                >
                  <span
                    className={classNames(
                      'sdo-board-picker__dot',
                      !dotColor && 'sdo-board-picker__dot--empty',
                    )}
                    style={dotColor ? { background: dotColor } : undefined}
                    aria-hidden="true"
                  />
                  <span className="sdo-board-picker__option-label">{option.name}</span>
                  {selected && <Icon name="check" size={13} />}
                </button>
              );
            })}
          </div>

          <div className="sdo-board-picker__divider" />

          {creating ? (
            <div className="sdo-board-picker__create">
              <input
                ref={inputRef}
                type="text"
                className="sdo-inline-input"
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void submitCreate();
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    setCreating(false);
                    setNewName('');
                  }
                }}
                placeholder="Nome do novo quadro"
                disabled={busy}
                aria-label="Nome do novo quadro"
              />
              <div className="sdo-board-picker__create-actions">
                <button
                  type="button"
                  className="sfo-btn sfo-btn--sm sfo-btn--primary"
                  onClick={() => void submitCreate()}
                  disabled={busy || !newName.trim()}
                >
                  {busy ? <span className="sfo-spinner" /> : <Icon name="plus" size={12} />}
                  Criar
                </button>
                <button
                  type="button"
                  className="sfo-btn sfo-btn--sm"
                  onClick={() => {
                    setCreating(false);
                    setNewName('');
                  }}
                  disabled={busy}
                >
                  Cancelar
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="sdo-board-picker__add"
              onClick={() => setCreating(true)}
            >
              <Icon name="plus" size={14} />
              Adicionar novo quadro
            </button>
          )}
        </div>
      )}
    </div>
  );
}
