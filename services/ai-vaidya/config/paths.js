// @ts-check
// AI-Vaidya — paths.js | MediVault Platform
// ==========================================
// Where the local knowledge store lives: VECTOR_DB_PATH if set, else services/ai-vaidya/
// vector_store — resolved from this file, so it no longer depends on the working directory.

const path = require('path');

const VECTOR_DB_DIR = process.env.VECTOR_DB_PATH
  ? path.resolve(process.env.VECTOR_DB_PATH)
  : path.resolve(__dirname, '../vector_store');

module.exports = { VECTOR_DB_DIR };
