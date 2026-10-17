// @ts-check
// AI-Vaidya — keys.js | MediVault Platform
// =========================================
// A new Ed25519 key pair for the API → AI service tokens (brief §3.3).
//   npm run ai:keys -w services/ai-vaidya            prints both (copy them into your secrets)
//   npm run ai:keys -w services/ai-vaidya -- --write sets AI_SERVICE_SIGNING_KEY in backend/.env
//                                                    and AI_SERVICE_VERIFY_KEY in services/ai-vaidya/.env
//                                                    (prints only the public key)
// The private seed belongs to the API alone; the service needs only the public key.

const fs = require('node:fs');
const path = require('node:path');
const { generateKeyPairSync } = require('node:crypto');

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' });
const spki = publicKey.export({ format: 'der', type: 'spki' });
const seed = Buffer.from(pkcs8.subarray(pkcs8.length - 32)).toString('base64');
const pub = Buffer.from(spki.subarray(spki.length - 32)).toString('base64');

/** Sets NAME=value in an env file (replacing an existing line), creating the file if needed. */
/** @param {string} file @param {string} name @param {string} value */
function setVar(file, name, value) {
  /* eslint-disable security/detect-non-literal-fs-filename -- the two fixed .env paths below */
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : [];
  const kept = lines.filter((l) => !l.startsWith(`${name}=`));
  while (kept.length && kept[kept.length - 1] === '') kept.pop();
  fs.writeFileSync(file, `${[...kept, `${name}=${value}`].join('\n')}\n`, { mode: 0o600 });
  /* eslint-enable security/detect-non-literal-fs-filename */
}

if (process.argv.includes('--write')) {
  const root = path.resolve(__dirname, '../../..');
  setVar(path.join(root, 'backend/.env'), 'AI_SERVICE_SIGNING_KEY', seed);
  setVar(path.join(root, 'services/ai-vaidya/.env'), 'AI_SERVICE_VERIFY_KEY', pub);
  console.log(`Written. AI_SERVICE_VERIFY_KEY=${pub}`);
} else {
  console.log(`AI_SERVICE_SIGNING_KEY=${seed}   # API only (secret)`);
  console.log(`AI_SERVICE_VERIFY_KEY=${pub}   # AI service`);
}
