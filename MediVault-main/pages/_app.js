import "../styles/globals.css";
import "../styles/ai-vaidya.css";
import App from "next/app";
import Head from "next/head";
import { useEffect, useRef, useState } from "react";
import { Toaster } from "react-hot-toast";
import { QueryClientProvider } from "@tanstack/react-query";
import { AuthProvider, homeFor, useAuth } from "../context/AuthContext";
import AuthPrompts from "../components/auth/AuthPrompts";
import BreakGlassBanner from "../components/auth/BreakGlassBanner";
import Layout from "../components/layout/Layout";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { makeQueryClient } from "../lib/api/query";
import { startMonitoring } from "../lib/monitoring";
// Connection + sync state (its IndexedDB queue is loaded lazily, outside the shared bundle).
import { OnlineBanner } from "../components/offline/OnlineBanner";
import { NextIntlClientProvider } from "next-intl";
import { LocaleSetter, MESSAGES, localeFromCookie, rememberLocale } from "../lib/i18n";

// The page's CSP nonce for code that creates <style> elements (the toast library reads
// window.__nonce__; print windows use utils/html styleNonce). Read from Next's own scripts:
// the nonce property survives the browser's hiding of the attribute.
if (typeof window !== "undefined" && !window.__nonce__) {
  window.__nonce__ = document.querySelector("script[nonce]")?.nonce || undefined;
}

// Pages that render without the main Layout (Header / Sidebar)
const NO_LAYOUT_PAGES = [
  "/login",
  "/forgot-password",
  "/invite/accept",
  "/hospital/login",
  "/register",
  "/register/role-select",
  "/register/doctor",
  "/register/practice",
  "/forgot-pin",
  "/admin/login",
  "/hospital/register",
  "/hospital/status",
];

// Routes that require a signed-in session — anonymous visitors are sent to /login
const PROTECTED_PREFIXES = [
  "/patient",
  "/doctor",
  "/hospital",
  "/admin",
  "/ai-vaidya",
];

// ── Inner shell (needs to be inside AuthProvider to call useAuth) ─────────────
function AppShell({ Component, pageProps, router }) {
  const { isAuthenticated, user, loading: authLoading } = useAuth();
  // Once signed in, losing the session mid-page is handled by the re-auth
  // modal (AuthPrompts) so the page and its unsaved state survive (F-FE-6).
  const hadSession = useRef(false);

  // All /hospital/* routes use HospitalDashboard's own full layout (sidebar + header)
  const isHospitalDashboardRoute = router.pathname.startsWith('/hospital/')
    && !NO_LAYOUT_PAGES.includes(router.pathname)
    && !router.pathname.startsWith('/hospital/resubmit/');

  const isAuthPage  = NO_LAYOUT_PAGES.includes(router.pathname)
    || router.pathname.startsWith('/hospital/resubmit/');
  const isProtected = PROTECTED_PREFIXES.some(p => router.pathname.startsWith(p));
  const isHomePage  = router.pathname === '/';

  const isHospitalAdmin = user?.role === 'hospital_admin';
  const isHospitalRoute = router.pathname.startsWith('/hospital/');
  const isHospitalStatusRoute = router.pathname === '/hospital/status'
    || router.pathname.startsWith('/hospital/resubmit/');

  useEffect(() => {
    if (authLoading) return;
    if (isAuthenticated) hadSession.current = true;

    if (isHomePage && isAuthenticated && user) {
      router.replace(homeFor(user.role));
      return;
    }

    const isAdminRoute = router.pathname.startsWith('/admin');
    if (isProtected && !isAuthenticated && !isAuthPage && !hadSession.current) {
      router.replace(isAdminRoute ? '/admin/login' : '/login');
      return;
    }

    if (isAuthenticated && isHospitalAdmin && isHospitalRoute && !isHospitalStatusRoute) {
      const hospitalId = user.hospitalId;
      if (!hospitalId) return;

      import('../utils/api').then(({ default: apiClient }) => {
        apiClient.get(`/v1/hospitals/applications/${hospitalId}`)
          .then(res => {
            const status = res.data?.data?.status;
            if (status && status !== 'approved') {
              router.replace('/hospital/status');
            }
          })
          .catch((err) => console.warn('Hospital status check failed:', err.message));
      });
    }
  }, [authLoading, isAuthenticated, user, isProtected, isHomePage, isHospitalAdmin, isHospitalRoute, isHospitalStatusRoute, router]);

  if (authLoading && isProtected) return null;
  if (authLoading && isHomePage) return null;

  // Route-level boundary: a page crash keeps the shell (navigation) usable.
  const page = (
    <ErrorBoundary boundary="route" route={router.pathname}>
      <Component {...pageProps} />
    </ErrorBoundary>
  );

  if (isAuthPage || isHospitalDashboardRoute) return page;

  return <Layout>{page}</Layout>;
}

// ── Root app ──────────────────────────────────────────────────────────────────
function MyApp({ Component, pageProps, router, locale: initialLocale = "en" }) {
  // One client per browser session (not module scope, so server renders never share one).
  const [queryClient] = useState(makeQueryClient);
  useEffect(() => startMonitoring(), []);
  // Patient portal language (Phase 8.11); switching re-renders in place, no reload.
  const [locale, setLocale] = useState(initialLocale);
  const changeLocale = (next) => {
    rememberLocale(next);
    setLocale(next);
    document.documentElement.lang = next;
  };

  return (
    <ErrorBoundary boundary="app" route={router.pathname}>
      <Head>
        <title>{process.env.NEXT_PUBLIC_APP_NAME || "MediVault"}</title>
        <meta name="description" content="Consent-based health records for patients, clinicians and hospitals" />
        <link rel="icon" href="/logo.png" />
      </Head>

      <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]} timeZone="Asia/Kolkata">
      <LocaleSetter.Provider value={changeLocale}>
      <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <AppShell
          Component={Component}
          pageProps={pageProps}
          router={router}
        />
        <AuthPrompts />
        <BreakGlassBanner />
        <OnlineBanner />

        <Toaster
          position="top-right"
          toastOptions={{
            duration: 4000,
            style: {
              background: "white",
              color: "#374151",
              boxShadow: "0 10px 25px -5px rgba(0,0,0,0.1)",
              border: "1px solid #E5E7EB",
              borderRadius: "12px",
              padding: "16px",
            },
            success: { iconTheme: { primary: "#10B981", secondary: "white" } },
            error:   { iconTheme: { primary: "#EF4444", secondary: "white" } },
          }}
        />
      </AuthProvider>
      </QueryClientProvider>
      </LocaleSetter.Provider>
      </NextIntlClientProvider>
    </ErrorBoundary>
  );
}

// Every page is rendered per request so it carries that request's CSP nonce (a page
// prerendered at build time would have none and its scripts would be blocked).
// The language preference is read here too, so the server renders the chosen language.
MyApp.getInitialProps = async (appContext) => {
  const props = await App.getInitialProps(appContext);
  const cookie = appContext.ctx.req ? appContext.ctx.req.headers.cookie : typeof document !== "undefined" ? document.cookie : "";
  return { ...props, locale: localeFromCookie(cookie) };
};

export default MyApp;
