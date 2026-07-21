// AI-Vaidya — load_env.js | MediVault Platform
// ===============================================
// Loads .env.local for standalone CLI scripts (ingestion, eval).
// The Next.js server injects env automatically; plain `node` runs do not, so
// require this at the top of any CLI entry point that needs AIVAIDYA_* / API keys.

const path = require('path');
try {
  // Project root is three levels up from ai_vaidya/config/.
  const envPath = path.resolve(__dirname, '../../.env.local');
  require('dotenv').config({ path: envPath });
} catch (_) {
  // dotenv absent or file missing — fall back to whatever is already in process.env.
}
