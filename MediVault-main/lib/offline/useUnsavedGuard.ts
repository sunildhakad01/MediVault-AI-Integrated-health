import * as React from 'react';
import { useRouter } from 'next/router';

/**
 * Guards a dirty form (brief §6 Phase 8.6): the browser's own prompt on tab close/reload,
 * and an in-app confirmation (no window.confirm) on in-app navigation. Returns the pending
 * destination while the dialog is open, plus leave/stay actions for the caller's dialog.
 */
export function useUnsavedGuard(dirty: boolean) {
  const router = useRouter();
  const [pending, setPending] = React.useState<string | null>(null);
  const allow = React.useRef(false);

  React.useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  React.useEffect(() => {
    if (!dirty) return;
    const onRouteChange = (url: string) => {
      if (allow.current) return;
      setPending(url);
      router.events.emit('routeChangeError', new Error('Navigation paused: unsaved changes'), url, { shallow: false });
      // Next.js documents throwing here as the way to cancel a route change.
      throw 'Navigation paused: unsaved changes';
    };
    router.events.on('routeChangeStart', onRouteChange);
    return () => router.events.off('routeChangeStart', onRouteChange);
  }, [dirty, router]);

  return {
    pending,
    stay: () => setPending(null),
    leave: () => {
      const to = pending;
      setPending(null);
      if (!to) return;
      allow.current = true;
      void router.push(to).finally(() => {
        allow.current = false;
      });
    },
  };
}
