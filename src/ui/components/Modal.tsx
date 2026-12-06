import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../icons';
import { getDialogContainer } from '../shadow';
import { classNames } from '../utils';

export interface ModalProps {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md';
  className?: string;
  closeOnBackdrop?: boolean;
  /** Evita portal em conteúdo editável no Firefox (bug de edição). */
  inline?: boolean;
}

const modalStack: symbol[] = [];

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([type="hidden"]):not([disabled])',
  'textarea:not([disabled])',
  'select:not([disabled])',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function deepActiveElement(): HTMLElement | null {
  let element = document.activeElement as HTMLElement | null;
  while (element?.shadowRoot?.activeElement) {
    element = element.shadowRoot.activeElement as HTMLElement;
  }
  return element;
}

function focusableIn(modal: HTMLElement | null): HTMLElement[] {
  if (!modal) return [];
  return Array.from(modal.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((element) => {
    if (element.hidden || element.getAttribute('aria-hidden') === 'true') return false;
    return element.offsetParent !== null || element === document.activeElement;
  });
}

function wantsLocalEscape(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest('[data-escape-local]'));
}

export function Modal({
  title,
  subtitle,
  onClose,
  children,
  footer,
  size = 'md',
  className,
  closeOnBackdrop = true,
  inline = false,
}: ModalProps) {
  const [container] = useState(() => getDialogContainer());
  const titleId = useId();
  const modalRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const stackId = Symbol('modal');
    modalStack.push(stackId);
    previousFocus.current = deepActiveElement();
    const modal = modalRef.current;

    const preferred = modal?.querySelector<HTMLElement>('[data-autofocus]');
    const bodyFocusable = modal?.querySelector<HTMLElement>(
      `.sf-modal__body ${FOCUSABLE_SELECTOR.split(',').join(', .sf-modal__body ')}`,
    );
    const footerFocusable = modal?.querySelector<HTMLElement>(
      `.sf-modal__footer ${FOCUSABLE_SELECTOR.split(',').join(', .sf-modal__footer ')}`,
    );
    (preferred ?? bodyFocusable ?? footerFocusable ?? focusableIn(modal)[0])?.focus();

    const isTop = () => modalStack[modalStack.length - 1] === stackId;

    const onKeyDown = (event: KeyboardEvent) => {
      if (!isTop()) return;
      if (event.key === 'Escape') {
        if (wantsLocalEscape(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = focusableIn(modalRef.current);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = deepActiveElement();
      if (!event.shiftKey && active === last) {
        event.preventDefault();
        first?.focus();
      } else if (event.shiftKey && (active === first || !modalRef.current?.contains(active))) {
        event.preventDefault();
        last?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      const index = modalStack.indexOf(stackId);
      if (index >= 0) modalStack.splice(index, 1);
      previousFocus.current?.focus?.();
    };
  }, []);

  const dialog = (
    <div
      className="sf-modal-overlay"
      onMouseDown={(event) => {
        if (closeOnBackdrop && event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={modalRef}
        className={classNames('sf-modal', size === 'sm' && 'sf-modal--sm', className)}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="sf-modal__head">
          <div style={{ flex: 1, minWidth: 0 }}>
            <h2 id={titleId} className="sf-modal__title">
              {title}
            </h2>
            {subtitle && <p className="sf-modal__subtitle">{subtitle}</p>}
          </div>
          <button type="button" className="sf-icon-btn" aria-label="Fechar" onClick={onClose}>
            <Icon name="close" size={16} />
          </button>
        </div>
        <div className="sf-modal__body">{children}</div>
        {footer && <div className="sf-modal__footer">{footer}</div>}
      </div>
    </div>
  );

  return inline ? dialog : createPortal(dialog, container);
}

export interface ConfirmDialogProps {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'primary' | 'danger';
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  tone = 'primary',
  busy = false,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  return (
    <Modal
      title={title}
      onClose={onClose}
      size="sm"
      footer={
        <>
          <button type="button" className="sf-btn" onClick={onClose} disabled={busy}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={classNames('sf-btn', tone === 'danger' ? 'sf-btn--danger' : 'sf-btn--primary')}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy && <span className="sf-spinner" />}
            {confirmLabel}
          </button>
        </>
      }
    >
      <p style={{ margin: 0, color: 'var(--sf-text-soft)', fontSize: 13.5 }}>{message}</p>
    </Modal>
  );
}
