import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Button } from './Button';

/** Content dialog using the same modal and focus contract as ConfirmDialog. */
export function Dialog({
  open,
  title,
  children,
  onClose,
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const element = dialog.current;
    if (!element || !open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element.showModal();
    return () => {
      element.close();
      if (opener?.isConnected) opener.focus();
    };
  }, [open]);
  return (
    <dialog
      ref={dialog}
      className="confirm-dialog content-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header className="content-dialog-heading">
        <h2 id={titleId}>{title}</h2>
        <Button type="button" variant="secondary" onClick={onClose}>
          关闭
        </Button>
      </header>
      <div className="content-dialog-body">{children}</div>
    </dialog>
  );
}
