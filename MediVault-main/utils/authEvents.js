// Bridges the API client and the auth UI. When a request needs the user to
// sign in again, unlock the workstation or confirm their identity (step-up),
// the client asks here; the mounted modal answers. Concurrent requests share
// one pending prompt (single-flight) instead of opening several or navigating
// away and losing the page state (F-FE-6).

const pending = new Map(); // kind -> Promise<boolean>
let handler = null; // (kind, detail) => Promise<boolean>

export const authEvents = {
  /** Registered by <AuthPrompts/>; returns an unregister function. */
  setHandler(fn) {
    handler = fn;
    return () => {
      if (handler === fn) handler = null;
    };
  },

  /** Resolves true when the user completed the prompt, false when they dismissed it. */
  request(kind, detail) {
    if (!handler) return Promise.resolve(false);
    if (!pending.has(kind)) {
      const p = Promise.resolve(handler(kind, detail))
        .catch(() => false)
        .finally(() => pending.delete(kind));
      pending.set(kind, p);
    }
    return pending.get(kind);
  },
};
