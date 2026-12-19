import { useEffect, useId, useRef } from 'react';
import { useWindowDimensions } from 'react-native';
import { radii } from '../tokens/scale';
import { useUi } from './context';
import { DialogContent, type DialogProps } from './dialog-content';

function tabbableChildren(dialog: HTMLDialogElement) {
  return Array.from(
    dialog.querySelectorAll<HTMLElement>(
      'button, a[href], input, select, textarea, [tabindex]',
    ),
  ).filter(
    (element) =>
      element.tabIndex >= 0 &&
      !element.matches(':disabled,[aria-disabled=true]') &&
      element.getClientRects().length > 0,
  );
}

export function Dialog({ visible, onCancel, busy, ...props }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const { colors, direction, locale } = useUi();
  const { width } = useWindowDimensions();
  const compact = width < 768;

  useEffect(() => {
    const dialog = ref.current;
    if (!visible || !dialog) return;
    const trigger = document.activeElement;
    dialog.showModal();
    const initial = dialog.querySelector<HTMLElement>(
      '[data-testid="dialog-cancel"]',
    );
    if (initial?.tabIndex === 0) initial.focus();
    return () => {
      dialog.close();
      if (trigger instanceof HTMLElement && trigger.isConnected)
        trigger.focus();
    };
  }, [visible]);

  return (
    <dialog
      ref={ref}
      dir={direction}
      lang={locale}
      aria-labelledby={id + '-title'}
      aria-describedby={id + '-consequence'}
      aria-busy={busy}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return;
        const controls = tabbableChildren(event.currentTarget);
        const first = controls[0];
        const last = controls.at(-1);
        const active = document.activeElement;
        if (!first || !last) {
          event.preventDefault();
          return;
        }
        if (
          !controls.some((element) => element === active) ||
          active === (event.shiftKey ? first : last)
        ) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }}
      style={{
        backgroundColor: colors.surface,
        color: colors.text,
        border: '1px solid ' + colors.border,
        borderRadius: compact ? 0 : radii[3],
        boxSizing: 'border-box',
        width: compact ? '100%' : 'min(34rem, 100% - 2rem)',
        maxWidth: '100%',
        minHeight: compact ? '100%' : undefined,
        maxHeight: compact ? '100%' : 'calc(100% - 2rem)',
        padding: 0,
        position: 'fixed',
      }}
    >
      <DialogContent
        {...props}
        onCancel={onCancel}
        busy={busy}
        titleId={id + '-title'}
        consequenceId={id + '-consequence'}
      />
    </dialog>
  );
}
