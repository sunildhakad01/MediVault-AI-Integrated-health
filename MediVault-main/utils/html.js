// HTML escaping for the few places that build markup as a string (print windows).
// A print window opened with window.open("") shares this origin, so any unescaped
// user-entered text in it runs as script with the viewer's session (N-38).
const HTML_ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Escapes text for use in HTML element content or a quoted attribute. */
export const escapeHtml = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => HTML_ESC[c]);

/**
 * ` nonce="…"` for a <style> in a print window: it inherits the page's CSP, which admits a style
 * element only with the page nonce (lib/csp.ts). Empty where there is none (development).
 */
export const styleNonce = () =>
  typeof window !== "undefined" && window.__nonce__ ? ` nonce="${escapeHtml(window.__nonce__)}"` : "";
