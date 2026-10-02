// Backend source is CommonJS. vi.mock cannot intercept require() calls made
// inside CommonJS modules, so tests register stand-ins directly in Node's
// require cache before loading the code under test.
const path = require('node:path');

const backendRoot = path.resolve(__dirname, '..', '..');

/** mockModule('src/config/prisma', fake) — path relative to backend/. */
const mockModule = (relPath, exports) => {
  const resolved = require.resolve(path.join(backendRoot, relPath));
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  return exports;
};

/** Loads a backend module through the same CommonJS cache the mocks live in. */
const load = (relPath) => require(path.join(backendRoot, relPath));

module.exports = { mockModule, load, backendRoot };
