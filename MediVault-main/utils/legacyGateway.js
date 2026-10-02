// Read-only access to documents stored on the public IPFS gateway before the
// encrypted PostgreSQL file store (Phase 6). Holds no credential and cannot upload.
const GATEWAY = 'https://gateway.pinata.cloud';

export const UPLOADS_UNAVAILABLE_MESSAGE =
  'Document upload is being upgraded and is temporarily unavailable.';

const legacyGateway = {
  getIPFSUrl(hash) {
    return `${GATEWAY}/ipfs/${hash}`;
  },

  async fetchFromIPFS(hash) {
    const response = await fetch(`${GATEWAY}/ipfs/${hash}`, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
    return response.json();
  },
};

export default legacyGateway;
