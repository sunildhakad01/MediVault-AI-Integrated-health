import { useEffect, useRef } from 'react';

/**
 * Escape closes what `active` has open: a dialog, a dropdown, a slide-over sidebar. Their backdrops
 * close on a mouse click, so this is the keyboard's way out. Newer screens use the Radix overlays in
 * components/ui/overlay.tsx, which do this (and trap focus) themselves.
 */
export function useEscape(active, onEscape) {
  const handler = useRef(onEscape);
  useEffect(() => {
    handler.current = onEscape;
  }, [onEscape]);
  useEffect(() => {
    if (!active) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') handler.current?.();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [active]);
}
