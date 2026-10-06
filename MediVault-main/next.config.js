const path = require('path');

const BACKEND_URL = process.env.BACKEND_URL || 'http://localhost:3002';

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Shared clinical logic is TypeScript source in a workspace package (packages/clinical-core).
  transpilePackages: ['@medivault/clinical-core'],
  // Linting runs once at the repo root (`npm run lint`, CI) with the
  // eslint-suppressions.json ratchet; the build must not re-lint without it.
  eslint: { ignoreDuringBuilds: true },
  // Remove static export so server-side features (dynamic routes) work in Docker
  // output: "export",
  trailingSlash: true,
  // A local production build next to the dev container (which bind-mounts this folder and
  // uses .next) goes elsewhere: NEXT_DIST_DIR=.next-build. CI and images use the default.
  distDir: process.env.NEXT_DIST_DIR || '.next',
  // Bundle analysis only (NEXT_SOURCEMAPS=1); never in deployed builds.
  productionBrowserSourceMaps: process.env.NEXT_SOURCEMAPS === '1',
  poweredByHeader: false,

  // Static security headers (brief §6 Phase 8.12). The CSP is per request (middleware.ts).
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          // Popups allowed for the payment SDK and print windows.
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin-allow-popups' },
          // Camera and microphone for teleconsults only on this origin; nothing else.
          { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=(), payment=(self "https://api.razorpay.com"), usb=(), interest-cohort=()' },
          // Browsers ignore HSTS over plain http, so this is inert in local dev.
          { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
        ],
      },
    ];
  },

  // Proxy /api/* requests to the Express backend — runs before pages/api/
  // resolution. EXCEPTION: /api/ai-vaidya/* is served by Next.js itself
  // (pages/api/ai-vaidya/*); the Express backend has no AI-Vaidya endpoints,
  // so it must NOT be proxied or every assistant query would 404. The negative
  // lookahead keeps everything else (auth, patient, doctor, …) proxied.
  async rewrites() {
    return {
      beforeFiles: [
        { source: '/api/:path((?!ai-vaidya/).*)', destination: `${BACKEND_URL}/api/:path` },
        // Liveness ping for the online/offline banner (brief §6 Phase 8.7).
        { source: '/health/live', destination: `${BACKEND_URL}/health/live` },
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
