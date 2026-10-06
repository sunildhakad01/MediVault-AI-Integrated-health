// Where the browser reaches the API directly (the teleconsult socket). The CSP's connect-src
// is built from the same value, so the two can never disagree.
export const API_ORIGIN: string = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';
