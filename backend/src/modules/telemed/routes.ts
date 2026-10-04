// /api/v1/telemed — ICE servers for a teleconsult (brief Phase 7.3). TURN credentials are
// time-limited and derived per user (coturn "REST API" scheme: username = <expiry>:<userId>,
// credential = base64(HMAC-SHA1(TURN_SECRET, username))), so nothing long-lived reaches
// the browser and coturn verifies them without a database.
import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { guardedRouter } from '../../platform/http/policy.ts';
import { route } from '../../platform/http/route.ts';

export const telemedRouter = guardedRouter('backend/src/modules/telemed/routes.ts');

const IceServer = z.object({
  urls: z.array(z.string()),
  username: z.string().optional(),
  credential: z.string().optional(),
});

route(telemedRouter, {
  method: 'GET',
  path: '/ice-servers',
  summary: 'STUN/TURN servers with short-lived TURN credentials for this user',
  action: 'account.self',
  resource: 'self',
  response: z.object({ iceServers: z.array(IceServer), expiresAt: z.string().nullable() }),
  handler: async ({ actor }) => {
    const urls = (process.env.TURN_URLS ?? '')
      .split(',')
      .map((u) => u.trim())
      .filter(Boolean);
    const secret = process.env.TURN_SECRET;
    if (!urls.length || !secret) return { iceServers: [], expiresAt: null };
    const ttl = Number(process.env.TURN_TTL_SECONDS) || 3_600;
    const expiry = Math.floor(Date.now() / 1000) + ttl;
    const username = `${expiry}:${actor?.userId}`;
    const credential = createHmac('sha1', secret).update(username).digest('base64');
    const stun = urls.filter((u) => u.startsWith('stun:'));
    const turn = urls.filter((u) => u.startsWith('turn:') || u.startsWith('turns:'));
    return {
      iceServers: [
        ...(stun.length ? [{ urls: stun }] : []),
        ...(turn.length ? [{ urls: turn, username, credential }] : []),
      ],
      expiresAt: new Date(expiry * 1000).toISOString(),
    };
  },
});
