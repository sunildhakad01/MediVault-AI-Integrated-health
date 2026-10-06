// Client error reporting. Off unless NEXT_PUBLIC_SENTRY_DSN is set (a DSN is a public
// identifier, not a secret); the SDK is only downloaded then, so it costs nothing otherwise.
// Events carry the API request id and the route pattern only: no user, no request bodies,
// no URLs with identifiers, no console breadcrumbs — PHI must never leave the browser in an
// error report.

type SentryModule = typeof import('@sentry/browser');
let sdk: Promise<SentryModule> | null = null;

export function startMonitoring(): void {
  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
  if (sdk || !dsn || typeof window === 'undefined') return;
  sdk = import('@sentry/browser').then((Sentry) => {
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
    return Sentry;
  });
  sdk.catch((err: unknown) => {
    // Reporting is best-effort: the app works without it, and says so in the console.
    console.warn('Error reporting unavailable:', (err as Error).message);
    sdk = null;
  });
}

/** Reports a render or request failure with its route pattern and the API request id. */
export function reportError(
  error: unknown,
  ctx: { route?: string; requestId?: string | null; boundary?: string },
): void {
  if (!sdk) return;
  // Only the error type travels: messages can echo user input.
  const e = error instanceof Error ? error : new Error('Non-error thrown');
  const safe = new Error(e.name);
  safe.name = e.name;
  safe.stack = e.stack?.replace(/^.*\n/, `${e.name}\n`);
  void sdk
    .then((Sentry) =>
      Sentry.withScope((scope) => {
        if (ctx.route) scope.setTag('route', ctx.route);
        if (ctx.requestId) scope.setTag('request_id', ctx.requestId);
        if (ctx.boundary) scope.setTag('boundary', ctx.boundary);
        Sentry.captureException(safe);
      }),
    )
    .catch((err: unknown) => console.warn('Error report not sent:', (err as Error).message));
}
