/**
 * Browser error monitoring (MNX-037). The server tells us the public Sentry DSN at
 * /api/monitoring/config; without one, the Sentry SDK is never downloaded.
 *
 * Privacy: no cookies, headers, bodies, query strings or user identity, and no input
 * values in breadcrumbs. Memonix pages show users' private memories, so events must not
 * carry page text either: DOM breadcrumbs are dropped.
 */
interface MonitoringConfig {
  sentryDsn: string | null;
  environment: string;
  release: string | null;
}

function stripQuery(url: string | undefined): string | undefined {
  return url ? url.split("?")[0].split("#")[0] : url;
}

export async function initBrowserMonitoring(): Promise<void> {
  try {
    const res = await fetch("/api/monitoring/config");
    if (!res.ok) return;
    const cfg = (await res.json()) as MonitoringConfig;
    if (!cfg.sentryDsn) return;

    const Sentry = await import("@sentry/browser");
    Sentry.init({
      dsn: cfg.sentryDsn,
      environment: cfg.environment,
      release: cfg.release ?? undefined,
      tracesSampleRate: 0,
      dataCollection: {
        userInfo: false,
        cookies: false,
        httpHeaders: false,
        httpBodies: [],
        urlQueryParams: false,
        stackFrameVariables: false,
      },
      beforeBreadcrumb(crumb) {
        // ui.click / ui.input breadcrumbs name DOM nodes that can hold memory text.
        if (crumb.category?.startsWith("ui.")) return null;
        if (crumb.data && typeof crumb.data.url === "string") crumb.data.url = stripQuery(crumb.data.url);
        if (crumb.data && typeof crumb.data.from === "string") crumb.data.from = stripQuery(crumb.data.from);
        if (crumb.data && typeof crumb.data.to === "string") crumb.data.to = stripQuery(crumb.data.to);
        return crumb;
      },
      beforeSend(event) {
        if (event.request) {
          event.request.url = stripQuery(event.request.url);
          delete event.request.headers;
          delete event.request.cookies;
          delete event.request.query_string;
          delete event.request.data;
        }
        delete event.user;
        return event;
      },
    });
  } catch {
    // Monitoring must never break the app.
  }
}
