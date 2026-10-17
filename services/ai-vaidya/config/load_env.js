// AI-Vaidya — load_env.js | MediVault Platform
// ===============================================
// Loads services/ai-vaidya/.env for the service and its CLI scripts (ingestion, eval).
// In containers the variables come from the environment; an absent file is fine.

const path = require('path');
try {
  const envPath = path.resolve(__dirname, '../.env');
  require('dotenv').config({ path: envPath });
} catch (_) {
  // dotenv absent or file missing — fall back to whatever is already in process.env.
}
