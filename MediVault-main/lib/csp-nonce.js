// The page's CSP nonce for code that creates <style> elements (the toast library reads
// window.__nonce__; print windows use utils/html styleNonce). Read from Next's own scripts: the
// nonce property survives the browser's hiding of the attribute. A module of its own, imported
// first in _app: the toast library writes its keyframes while it is being imported, and imports
// run before any statement in the importing file.
if (typeof window !== "undefined" && !window.__nonce__) {
  window.__nonce__ = document.querySelector("script[nonce]")?.nonce || undefined;
}
