import { useEffect, useRef, useState } from 'react';
import { Icon } from '../icons';
import { brToIsoDate, classNames, isoToBrDate } from '../utils';

export interface DateInputProps {
  id?: string;
  /** Valor controlado no formato ISO `YYYY-MM-DD` (ou string vazia). */
  value: string;
  onChange: (iso: string) => void;
  disabled?: boolean;
  ariaLabel?: string;
  placeholder?: string;
  className?: string;
}

function maskBrDate(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
}

/**
 * Campo de data sempre exibido em `dd/mm/aaaa`, independente do idioma do
 * navegador ou sistema operacional, mantendo um seletor nativo de calendário
 * acionado pelo botão ao lado.
 */
export function DateInput({
  id,
  value,
  onChange,
  disabled = false,
  ariaLabel,
  placeholder = 'dd/mm/aaaa',
  className,
}: DateInputProps) {
  const [text, setText] = useState(() => isoToBrDate(value));
  const [invalid, setInvalid] = useState(false);
  const nativeRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setText(isoToBrDate(value));
    setInvalid(false);
  }, [value]);

  const handleTextChange = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      setText('');
      setInvalid(false);
      onChange('');
      return;
    }

    // Suporte para colar diretamente YYYY-MM-DD.
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      const iso = brToIsoDate(trimmed);
      if (iso) {
        setText(isoToBrDate(iso));
        setInvalid(false);
        onChange(iso);
        return;
      }
    }

    const masked = maskBrDate(raw);
    setText(masked);
    if (masked.length === 10) {
      const iso = brToIsoDate(masked);
      if (iso) {
        setInvalid(false);
        onChange(iso);
      } else {
        setInvalid(true);
      }
    } else {
      setInvalid(false);
    }
  };

  const handleBlur = () => {
    if (!text.trim()) {
      setInvalid(false);
      if (value) onChange('');
      return;
    }
    const iso = brToIsoDate(text);
    if (iso) {
      setText(isoToBrDate(iso));
      setInvalid(false);
      if (iso !== value) onChange(iso);
    } else {
      setInvalid(true);
    }
  };

  const openPicker = () => {
    const picker = nativeRef.current;
    if (!picker || disabled) return;
    try {
      if (typeof picker.showPicker === 'function') {
        picker.showPicker();
        return;
      }
    } catch {
      // Fallback para navegadores sem showPicker ou fora de gesto.
    }
    picker.focus();
    picker.click();
  };

  return (
    <div
      className={classNames(
        'sf-date-input',
        invalid && 'sf-date-input--invalid',
        disabled && 'sf-date-input--disabled',
        className,
      )}
    >
      <input
        id={id}
        type="text"
        inputMode="numeric"
        className="sf-input sf-date-input__field"
        value={text}
        onChange={(event) => handleTextChange(event.target.value)}
        onBlur={handleBlur}
        placeholder={placeholder}
        maxLength={10}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        autoComplete="off"
      />
      <div className="sf-date-input__actions">
        {text && !disabled && (
          <button
            type="button"
            className="sf-date-input__btn"
            onClick={() => {
              setText('');
              setInvalid(false);
              onChange('');
            }}
            title="Limpar data"
            aria-label="Limpar data"
          >
            <Icon name="close" size={12} />
          </button>
        )}
        <button
          type="button"
          className="sf-date-input__btn"
          onClick={openPicker}
          disabled={disabled}
          title="Abrir calendário"
          aria-label="Abrir calendário"
        >
          <Icon name="calendar" size={13} />
        </button>
      </div>
      <input
        ref={nativeRef}
        type="date"
        tabIndex={-1}
        aria-hidden="true"
        className="sf-date-input__native"
        value={value}
        onChange={(event) => {
          const next = event.target.value;
          setText(isoToBrDate(next));
          setInvalid(false);
          onChange(next);
        }}
        disabled={disabled}
      />
    </div>
  );
}
