import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/router';
import apiClient from '../utils/api';

// Auth state comes only from the server session (GET /api/v1/auth/me). The
// session cookie is HttpOnly; nothing auth-related is kept in web storage.
const AuthContext = createContext(null);

const PLATFORM_ROLES = ['platform_admin', 'super_admin'];

/** Where each role lands after sign-in. */
export function homeFor(role) {
  if (role === 'patient') return '/patient/dashboard';
  if (role === 'doctor') return '/doctor/dashboard';
  if (PLATFORM_ROLES.includes(role)) return '/admin/dashboard';
  return '/hospital/dashboard';
}

// One-time cleanup of everything the JWT era left in the browser (F-FE-2).
function purgeLegacyStorage() {
  for (const store of [globalThis.localStorage, globalThis.sessionStorage]) {
    if (!store) continue;
    try {
      const doomed = [];
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (key && (key.startsWith('mv_') || key === 'token' || key === 'hospital_registration_pending')) doomed.push(key);
      }
      doomed.forEach((k) => store.removeItem(k));
    } catch (err) {
      console.warn('Could not clear legacy browser storage:', err.message);
    }
  }
}

const unwrap = (res) => res.data?.data ?? res.data;

export const AuthProvider = ({ children }) => {
  const router = useRouter();
  const [me, setMe] = useState(null);
  const [loading, setLoading] = useState(true);
  // The last account that was signed in here: lets an expired session be
  // renewed in place for the same person (AuthPrompts) after `me` is gone.
  const [lastUser, setLastUser] = useState(null);

  const refresh = useCallback(async ({ background = false } = {}) => {
    try {
      const res = await apiClient.get('/v1/auth/me', background ? { headers: { 'X-Activity': 'background' } } : undefined);
      const data = unwrap(res);
      setMe(data);
      if (data?.user && data.session?.stage === 'ACTIVE') {
        const u = data.user;
        setLastUser({ userId: u.userId, role: u.role, identifier: u.email || u.mobile || u.userId });
      }
      return data;
    } catch (err) {
      if (err.response?.status === 401) {
        setMe(null);
        return null;
      }
      throw err;
    }
  }, []);

  useEffect(() => {
    purgeLegacyStorage();
    refresh()
      .catch((err) => console.warn('Session check failed:', err.message))
      .finally(() => setLoading(false));
  }, [refresh]);

  // ── sign-in steps (each returns { next, ... } from the API) ────────────────
  const afterStep = useCallback(
    async (data) => {
      if (data?.next === 'DONE') await refresh();
      return data;
    },
    [refresh],
  );

  const login = useCallback(
    async (identifier, secret) => afterStep(unwrap(await apiClient.post('/v1/auth/login', { identifier, secret }))),
    [afterStep],
  );
  const verifyLoginOtp = useCallback(
    async (otpHandle, code) => afterStep(unwrap(await apiClient.post('/v1/auth/login/otp', { otpHandle, code }))),
    [afterStep],
  );
  const verifyMfa = useCallback(
    async (factor) => afterStep(unwrap(await apiClient.post('/v1/auth/login/mfa', factor))),
    [afterStep],
  );
  const enrollTotp = useCallback(async () => unwrap(await apiClient.post('/v1/auth/mfa/totp/enroll', {})), []);
  const confirmTotp = useCallback(
    async (code) => afterStep(unwrap(await apiClient.post('/v1/auth/mfa/totp/confirm', { code }))),
    [afterStep],
  );

  // Signing out removes this session's drafts and queued writes from the device (they are
  // encrypted under a key the server forgets at logout). Unsynced writes are never dropped
  // silently: the sign-out pauses and the offline banner asks first (`force` = confirmed).
  const logout = useCallback(async ({ force = false } = {}) => {
    const offline = await import('../lib/offline/queue');
    const pending = await offline.pendingCount().catch((err) => {
      console.warn('Could not count unsynced changes:', err.message);
      return 0;
    });
    if (pending > 0 && !force) {
      window.dispatchEvent(new CustomEvent('mv:logout-blocked', { detail: { pending } }));
      return { blocked: true, pending };
    }
    try {
      await apiClient.post('/v1/auth/logout', {});
    } catch (err) {
      console.warn('Server logout failed:', err.message);
    }
    const { wipeOfflineData } = await import('../lib/offline/vault');
    await wipeOfflineData().catch((err) => console.warn('Could not clear device drafts:', err.message));
    setMe(null);
    setLastUser(null);
    router.push('/login');
    return { blocked: false };
  }, [router]);

  // ── registration (patients only) ───────────────────────────────────────────
  const initiateRegistration = useCallback(
    async (contactMethod, contactValue) => unwrap(await apiClient.post('/v1/auth/register/initiate', { contactMethod, contactValue })),
    [],
  );
  const verifyRegistration = useCallback(
    async (otpHandle, code) => unwrap(await apiClient.post('/v1/auth/register/verify', { otpHandle, code })),
    [],
  );
  const completeRegistration = useCallback(
    async (ticket, pin, firstName, lastName) =>
      afterStep(unwrap(await apiClient.post('/v1/auth/register/complete', { ticket, pin, firstName, ...(lastName ? { lastName } : {}) }))),
    [afterStep],
  );

  // ── PIN reset (patients) / password reset (staff) ──────────────────────────
  const pinReset = useMemo(
    () => ({
      initiate: async (identifier) => unwrap(await apiClient.post('/v1/auth/pin-reset/initiate', { identifier })),
      verify: async (otpHandle, code) => unwrap(await apiClient.post('/v1/auth/pin-reset/verify', { otpHandle, code })),
      complete: async (body) => unwrap(await apiClient.post('/v1/auth/pin-reset/complete', body)),
    }),
    [],
  );
  const passwordReset = useMemo(
    () => ({
      initiate: async (identifier) => unwrap(await apiClient.post('/v1/auth/password-reset/initiate', { identifier })),
      verify: async (otpHandle, code) => unwrap(await apiClient.post('/v1/auth/password-reset/verify', { otpHandle, code })),
      complete: async (body) => unwrap(await apiClient.post('/v1/auth/password-reset/complete', body)),
    }),
    [],
  );

  // ── in-session actions ─────────────────────────────────────────────────────
  const stepUp = useCallback(async (secret, factor = {}) => {
    const data = unwrap(await apiClient.post('/v1/auth/step-up', { secret, ...factor }));
    await refresh();
    return data;
  }, [refresh]);
  const unlock = useCallback(async (secret) => {
    const data = unwrap(await apiClient.post('/v1/auth/unlock', { secret }));
    await refresh();
    return data;
  }, [refresh]);
  const setSessionPin = useCallback(async (pin) => {
    const data = unwrap(await apiClient.post('/v1/auth/session-pin', { pin }));
    await refresh();
    return data;
  }, [refresh]);
  const switchHospital = useCallback(async (hospitalId) => {
    const data = unwrap(await apiClient.post('/v1/auth/active-hospital', { hospitalId }));
    await refresh();
    return data;
  }, [refresh]);

  // Shape kept compatible with pages written against the old context:
  // user.userType is the coarse legacy role; ids come from the session.
  const user = useMemo(() => {
    if (!me?.user || me.session?.stage !== 'ACTIVE') return null;
    return {
      ...me.user,
      hospitalId: me.session.activeHospitalId,
      hospitals: me.hospitals,
    };
  }, [me]);

  const value = {
    user,
    me,
    lastUser,
    loading,
    isAuthenticated: !!user,
    refresh,
    login,
    verifyLoginOtp,
    verifyMfa,
    enrollTotp,
    confirmTotp,
    logout,
    initiateRegistration,
    verifyRegistration,
    completeRegistration,
    pinReset,
    passwordReset,
    stepUp,
    unlock,
    setSessionPin,
    switchHospital,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
};

export default AuthContext;
