import * as Sentry from '@sentry/browser';

// Client error reporting. Off unless NEXT_PUBLIC_SENTRY_DSN is set (a DSN is a public
// identifier, not a secret). Events carry the API request id and the route pattern only:
// no user, no request bodies, no URLs with identifiers, no console breadcrumbs — PHI must
// never leave the browser in an error report.

let started = false;

export function startMonitoring(): void {
  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
  if (started || !dsn || typeof window === 'undefined') return;
  started = true;
  Sentry.init({
    dsn,
    environment: process.env.NEXT_PUBLIC_APP_ENV ?? 'development',
    defaultIntegrations: false,
    integrations: [Sentry.globalHandlersIntegration(), Sentry.dedupeIntegration()],
    beforeBreadcrumb: () => null,
    beforeSend(event) {
      delete event.user;
      delete event.request;
      delete event.extra;
      delete event.contexts;
      return event;
    },
  });
}

/** Reports a render or request failure with its route pattern and the API request id. */
export function reportError(
  error: unknown,
  ctx: { route?: string; requestId?: string | null; boundary?: string },
): void {
  if (!started) return;
  Sentry.withScope((scope) => {
    if (ctx.route) scope.setTag('route', ctx.route);
    if (ctx.requestId) scope.setTag('request_id', ctx.requestId);
    if (ctx.boundary) scope.setTag('boundary', ctx.boundary);
    // Only the error type travels: messages can echo user input.
    const e = error instanceof Error ? error : new Error('Non-error thrown');
    const safe = new Error(e.name);
    safe.name = e.name;
    safe.stack = e.stack?.replace(/^.*\n/, `${e.name}\n`);
    Sentry.captureException(safe);
  });
}
