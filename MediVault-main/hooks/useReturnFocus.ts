import { useRef } from 'react';

/**
 * Focus goes back to whatever opened a dialog when it closes (WCAG 2.4.3). Radix returns focus to
 * its own Trigger; our dialogs are opened by ordinary buttons, so without this focus falls to
 * <body>. Spread the result on a Radix Dialog / AlertDialog Content.
 */
export function useReturnFocus() {
  const opener = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: () => {
      // Runs before focus moves into the dialog: the active element is still the opener.
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    },
    onCloseAutoFocus: (event: Event) => {
      const el = opener.current;
      opener.current = null;
      if (el && el.isConnected) {
        event.preventDefault();
        el.focus();
      }
    },
  };
}
