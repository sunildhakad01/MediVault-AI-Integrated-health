const path = require('path');

const BACKEND_URL = process.env.BACKEND_URL || 'http://localhost:3002';

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Linting runs once at the repo root (`npm run lint`, CI) with the
  // eslint-suppressions.json ratchet; the build must not re-lint without it.
  eslint: { ignoreDuringBuilds: true },
  // Remove static export so server-side features (dynamic routes) work in Docker
  // output: "export",
  trailingSlash: true,

  // Proxy /api/* requests to the Express backend — runs before pages/api/
  // resolution. EXCEPTION: /api/ai-vaidya/* is served by Next.js itself
  // (pages/api/ai-vaidya/*); the Express backend has no AI-Vaidya endpoints,
  // so it must NOT be proxied or every assistant query would 404. The negative
  // lookahead keeps everything else (auth, patient, doctor, …) proxied.
  async rewrites() {
    return {
      beforeFiles: [
        { source: '/api/:path((?!ai-vaidya/).*)', destination: `${BACKEND_URL}/api/:path` },
      ],
    };
  },
  // Standalone server for the prod image; trace from the monorepo root (hoisted node_modules).
  output: 'standalone',
  outputFileTracingRoot: path.join(__dirname, '..'),
  // Node built-ins have no browser equivalent; stub them in client bundles.
  webpack: (config, { isServer }) => {
    if (!isServer) {
      config.resolve.fallback = {
        ...config.resolve.fallback,
        fs: false, net: false, tls: false, crypto: false, stream: false,
        http: false, https: false, zlib: false, path: false, os: false,
      };
    }
    return config;
  },
};

module.exports = nextConfig;
